use super::*;
use std::sync::Arc;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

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

struct Traffic {
    limits: Mutex<Limits>,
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
    _request: OwnedSemaphorePermit,
    _enrichment: Option<OwnedSemaphorePermit>,
}

pub(super) async fn reserve(
    scope: &str,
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
                requests: Arc::new(Semaphore::new(8)),
                enrichment: Arc::new(Semaphore::new(4)),
            })
        })
        .clone();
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
    if let Ok(limits) = traffic.limits.lock() {
        let retry_at = limits
            .secondary_until
            .max(*limits.primary_until.get(&resource).unwrap_or(&0));
        if retry_at > now() {
            return Err(ProviderFailure {
                message: "GitHub rate limited this account. Waiting to retry.".into(),
                offline: false,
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

    #[tokio::test]
    async fn primary_is_resource_scoped_and_secondary_is_account_wide() {
        let scope = "traffic-test-first";
        let now = now();
        let graphql = reserve(scope, Resource::Graphql, false).await.unwrap();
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
        let other = reserve("traffic-test-other", Resource::Graphql, false).await.unwrap();
        other.record(&reply, throttle.as_ref());
        assert!(reserve(scope, Resource::Graphql, false).await.is_err());
        let rest = reserve(scope, Resource::Core, false).await.unwrap();
        let reply = JsonReply {
            status: StatusCode::TOO_MANY_REQUESTS,
            headers: HeaderMap::new(),
            body: Ok(json!({"message": "You have exceeded a secondary rate limit."})),
        };
        rest.record(&reply, reply.throttled(now).as_ref());
        assert!(reserve(scope, Resource::Core, false).await.is_err());
        assert!(reserve(scope, Resource::Search, false).await.is_err());
        assert!(reserve("traffic-test-other", Resource::Core, false)
            .await
            .is_ok());
        clear_pauses(|candidate| candidate == scope);
        assert!(reserve(scope, Resource::Graphql, false).await.is_ok());
        assert!(reserve(scope, Resource::Search, false).await.is_ok());
        assert!(reserve("traffic-test-other", Resource::Graphql, false).await.is_err());
    }
}
