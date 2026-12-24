use super::*;
use std::sync::Arc;
use tokio::{
    sync::{OwnedSemaphorePermit, Semaphore},
    time::Instant,
};

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub(super) enum Resource {
    Core,
    Graphql,
    Search,
}

impl Resource {
    pub(super) fn for_url(url: &Url) -> Self {
        match url.path().trim_matches('/').split('/').next_back() {
            Some("graphql") => Self::Graphql,
            _ if url.path().starts_with("/search/") => Self::Search,
            _ => Self::Core,
        }
    }
}

#[derive(Default)]
struct Limits {
    secondary_until: i64,
    primary_until: HashMap<Resource, i64>,
    budgets: HashMap<Resource, RateLimit>,
}

const QUERY_WINDOW: Duration = Duration::from_secs(60);
/// GitHub allows an account about 60 s of GraphQL time a minute, measured roughly by response
/// time, and refuses everything for a while once it is spent. The inbox stops short of that,
/// so what the user opens or submits still goes out.
const INBOX_QUERY_TIME: Duration = Duration::from_secs(45);

/// GraphQL time this account used in the last minute, and what its open requests may use.
#[derive(Default)]
struct QueryTime {
    spent: Vec<(Instant, Duration)>,
    expected: Duration,
}

impl QueryTime {
    /// Counts the request in, or returns when to ask again.
    fn admit(&mut self, inbox: bool, estimate: Duration) -> Result<(), Instant> {
        let now = Instant::now();
        self.spent.retain(|(ended, _)| now.duration_since(*ended) < QUERY_WINDOW);
        let used = self.expected + self.spent.iter().map(|(_, took)| *took).sum::<Duration>();
        if inbox && !used.is_zero() && used + estimate > INBOX_QUERY_TIME {
            // Open requests may also finish sooner than expected.
            let expires = self.spent.iter().map(|(ended, _)| *ended + QUERY_WINDOW).min();
            let soon = now + Duration::from_secs(1);
            return Err(if self.expected.is_zero() { expires.unwrap_or(soon) } else { soon });
        }
        self.expected += estimate;
        Ok(())
    }
}

/// The longest a request is likely to take, so slow replies cannot overrun the budget.
/// GitHub ends any query at about 10 s, which is the ceiling for loading rows.
fn query_estimate(operation: &str) -> Duration {
    Duration::from_secs(match operation {
        "github.inbox.rows" => 10,
        "github.inbox.probe" => 7,
        _ => 1,
    })
}

/// Holds a request's expected query time, and records the real time when it ends.
struct QueryTimer {
    traffic: Arc<Traffic>,
    started: Instant,
    estimate: Duration,
}

impl Drop for QueryTimer {
    fn drop(&mut self) {
        let mut time = self.traffic.query_time.lock().unwrap_or_else(|error| error.into_inner());
        time.expected = time.expected.saturating_sub(self.estimate);
        time.spent.push((Instant::now(), self.started.elapsed()));
    }
}

struct Traffic {
    limits: Mutex<Limits>,
    /// Kept apart from `limits`: a user's retry clears those pauses, but not the time GitHub counted.
    query_time: Mutex<QueryTime>,
    requests: Arc<Semaphore>,
    enrichment: Arc<Semaphore>,
}

static ACCOUNTS: LazyLock<Mutex<HashMap<String, Arc<Traffic>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub(super) fn retain_scopes(keep: &impl Fn(&str) -> bool) {
    if let Ok(mut accounts) = ACCOUNTS.lock() {
        accounts.retain(|scope, _| keep(scope));
    }
}

/// Forgets local rate-limit pauses for the requested scopes.
pub(super) fn clear_pauses(matches: impl Fn(&str) -> bool) {
    let accounts = ACCOUNTS.lock().unwrap_or_else(|error| error.into_inner());
    for (_, traffic) in accounts.iter().filter(|(scope, _)| matches(scope)) {
        if let Ok(mut limits) = traffic.limits.lock() {
            *limits = Limits::default();
        }
    }
}

pub(super) struct RequestSlot {
    traffic: Arc<Traffic>,
    resource: Resource,
    _timer: Option<QueryTimer>,
    _request: OwnedSemaphorePermit,
    _enrichment: Option<OwnedSemaphorePermit>,
}

pub(super) async fn reserve(
    scope: &str,
    operation: &str,
    resource: Resource,
    background: bool,
) -> Result<RequestSlot, ProviderFailure> {
    let traffic = ACCOUNTS
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .entry(scope.into())
        .or_insert_with(|| {
            Arc::new(Traffic {
                limits: Mutex::default(),
                query_time: Mutex::default(),
                requests: Arc::new(Semaphore::new(8)),
                enrichment: Arc::new(Semaphore::new(4)),
            })
        })
        .clone();
    let inbox = operation.starts_with("github.inbox.");
    let estimate = query_estimate(operation);
    // The wait comes before the permits, so a held-back inbox never blocks other requests.
    let mut timer = None;
    while resource == Resource::Graphql && timer.is_none() {
        let admitted = traffic
            .query_time
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .admit(inbox, estimate);
        match admitted {
            Ok(()) => timer = Some(QueryTimer { traffic: traffic.clone(), started: Instant::now(), estimate }),
            Err(retry) => tokio::time::sleep_until(retry).await,
        }
    }
    // Only enrichment needs both permits. It can never occupy every API slot.
    let enrichment = if background {
        Some(
            traffic
                .enrichment
                .clone()
                .acquire_owned()
                .await
                .expect("semaphore remains open"),
        )
    } else {
        None
    };
    let request = traffic
        .requests
        .clone()
        .acquire_owned()
        .await
        .expect("semaphore remains open");
    if let Some(timer) = &mut timer {
        timer.started = Instant::now();
    }
    if let Ok(limits) = traffic.limits.lock() {
        let retry_at = limits
            .secondary_until
            .max(*limits.primary_until.get(&resource).unwrap_or(&0));
        if retry_at > now() {
            return Err(ProviderFailure {
                message: "GitHub rate limited this account. Waiting to retry.".into(),
                offline: false,
                temporary: false,
                retry_at: Some(retry_at),
                rate_limit: (resource == Resource::Graphql)
                    .then(|| limits.budgets.get(&resource).copied())
                    .flatten(),
            });
        }
    }
    Ok(RequestSlot {
        traffic,
        resource,
        _timer: timer,
        _request: request,
        _enrichment: enrichment,
    })
}

impl RequestSlot {
    pub(super) fn record(
        &self,
        reply: &JsonReply,
        throttle: Option<&ProviderFailure>,
    ) -> Option<u64> {
        let resource = match reply.header("x-ratelimit-resource") {
            Some("graphql") => Resource::Graphql,
            Some("search") => Resource::Search,
            Some("core") => Resource::Core,
            _ => self.resource,
        };
        let graphql_budget = reply
            .body
            .as_ref()
            .ok()
            .filter(|_| resource == Resource::Graphql)
            .and_then(|body| page_rate(&body["data"]));
        let budget = graphql_budget.or_else(|| {
            Some(RateLimit {
                limit: reply.header("x-ratelimit-limit")?.parse().ok()?,
                remaining: reply.header("x-ratelimit-remaining")?.parse().ok()?,
                reset_at: reply.header("x-ratelimit-reset")?.parse().ok()?,
                cost: 0,
            })
        });
        if let Ok(mut limits) = self.traffic.limits.lock() {
            if let Some(budget) = budget {
                limits
                    .budgets
                    .entry(resource)
                    .and_modify(|old| {
                        if budget.reset_at > old.reset_at
                            || budget.reset_at == old.reset_at && budget.remaining < old.remaining
                        {
                            *old = budget;
                        }
                    })
                    .or_insert(budget);
                if budget.remaining == 0 && budget.reset_at > now() {
                    let until = limits.primary_until.entry(resource).or_default();
                    *until = (*until).max(budget.reset_at);
                }
            }
            if let Some(retry_at) = throttle.and_then(|error| error.retry_at) {
                // A depleted primary budget is resource-specific. A Retry-After or
                // explicit secondary limit can also apply to every resource.
                let primary = budget.is_some_and(|budget| budget.remaining == 0)
                    || reply.header("x-ratelimit-remaining") == Some("0")
                    || reply.errors().any(|error| error["type"] == "RATE_LIMITED")
                        && !reply.is_secondary();
                if primary {
                    let until = limits.primary_until.entry(resource).or_default();
                    *until = (*until).max(retry_at);
                }
                if !primary || reply.is_secondary() {
                    limits.secondary_until = limits.secondary_until.max(retry_at);
                }
            }
        }
        graphql_budget.map(|budget| budget.cost)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every inbox trigger at once, for ten minutes, never reaches GitHub's limit, and what
    /// the user opens meanwhile never waits.
    #[tokio::test(start_paused = true)]
    async fn inbox_load_stays_inside_the_query_time_github_allows() {
        let scope = "traffic-test-query-time";
        let spent = Arc::new(Mutex::new(Vec::<(Instant, Duration)>::new()));
        let begin = Instant::now();
        let end = begin + Duration::from_secs(600);
        let run = |operation: &'static str, took: u64, pause: u64| {
            let spent = spent.clone();
            tokio::spawn(async move {
                let mut longest_wait = Duration::ZERO;
                while Instant::now() < end {
                    let asked = Instant::now();
                    let slot = reserve(scope, operation, Resource::Graphql, operation.starts_with("github.inbox.")).await.unwrap();
                    longest_wait = longest_wait.max(asked.elapsed());
                    tokio::time::sleep(Duration::from_millis(took)).await;
                    drop(slot);
                    spent.lock().unwrap().push((Instant::now(), Duration::from_millis(took)));
                    tokio::time::sleep(Duration::from_secs(pause)).await;
                }
                longest_wait
            })
        };
        let inbox: Vec<_> = (0..6)
            .map(|_| run("github.inbox.rows", 9_000, 0))
            .chain((0..5).map(|_| run("github.inbox.requested", 1_000, 0)))
            .collect();
        let opened = run("github.detail", 900, 10);
        assert!(opened.await.unwrap() < Duration::from_millis(1));
        for task in inbox {
            task.await.unwrap();
        }
        let spent = spent.lock().unwrap();
        for (at, _) in spent.iter() {
            let window: Duration = spent
                .iter()
                .filter(|(ended, _)| ended <= at && at.duration_since(*ended) < QUERY_WINDOW)
                .map(|(_, took)| *took)
                .sum();
            assert!(window <= Duration::from_secs(60), "{window:?} in one minute");
        }
        let total: Duration = spent.iter().map(|(_, took)| *took).sum();
        assert!(total > Duration::from_secs(250), "the inbox still makes progress: {total:?}");
    }

    #[tokio::test]
    async fn primary_is_resource_scoped_and_secondary_is_account_wide() {
        let scope = "traffic-test-first";
        let now = now();
        let graphql = reserve(scope, "github.test", Resource::Graphql, false).await.unwrap();
        let reply = JsonReply {
            status: StatusCode::FORBIDDEN,
            headers: [
                ("x-ratelimit-limit", "5000"),
                ("x-ratelimit-remaining", "0"),
                ("x-ratelimit-reset", &(now + 120).to_string()),
            ]
            .into_iter()
            .map(|(name, value)| {
                (
                    name.parse::<header::HeaderName>().unwrap(),
                    value.parse().unwrap(),
                )
            })
            .collect(),
            body: Ok(json!({"message": "API rate limit exceeded"})),
        };
        let throttle = reply.throttled(now);
        graphql.record(&reply, throttle.as_ref());
        let other = reserve("traffic-test-other", "github.test", Resource::Graphql, false).await.unwrap();
        other.record(&reply, throttle.as_ref());
        assert!(reserve(scope, "github.test", Resource::Graphql, false).await.is_err());
        let rest = reserve(scope, "github.test", Resource::Core, false).await.unwrap();
        let reply = JsonReply {
            status: StatusCode::TOO_MANY_REQUESTS,
            headers: HeaderMap::new(),
            body: Ok(json!({"message": "You have exceeded a secondary rate limit."})),
        };
        rest.record(&reply, reply.throttled(now).as_ref());
        assert!(reserve(scope, "github.test", Resource::Core, false).await.is_err());
        assert!(reserve(scope, "github.test", Resource::Search, false).await.is_err());
        assert!(reserve("traffic-test-other", "github.test", Resource::Core, false)
            .await
            .is_ok());
        clear_pauses(|candidate| candidate == scope);
        assert!(reserve(scope, "github.test", Resource::Graphql, false).await.is_ok());
        assert!(reserve(scope, "github.test", Resource::Search, false).await.is_ok());
        assert!(reserve("traffic-test-other", "github.test", Resource::Graphql, false).await.is_err());
    }
}
