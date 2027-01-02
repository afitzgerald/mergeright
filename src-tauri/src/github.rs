use std::{
    borrow::Cow,
    collections::{HashMap, HashSet},
    sync::{
        atomic::{AtomicBool, Ordering},
        LazyLock, Mutex,
    },
    time::Duration,
};

use chrono::DateTime;
use futures_util::{stream, StreamExt, TryStreamExt};
use reqwest::{
    header::{self, HeaderMap, HeaderValue},
    Client, Method, RequestBuilder, Response, StatusCode,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use url::Url;

use crate::{
    model::{now, Account, Assignee, ChangedFile, ChangedPaths, InboxOmissions, Label, Mergeability, PullRequest},
    provider_diagnostics,
    ttl_cache::{self, TtlCache},
};

macro_rules! query {
    ($name:literal) => {
        include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/src/provider_queries/", $name, ".graphql"))
    };
}

mod conversation;
mod diagnostics;
mod merge;
mod traffic;
pub(crate) use diagnostics::{check_diagnostics, rerun_verified_job};
pub(crate) use merge::{merge_later_action, merge_later_options, merge_preview, poll_merge, prepare_merge, queue_detail};

static HTTP: LazyLock<Result<Client, String>> = LazyLock::new(|| {
    let builder = Client::builder()
        .user_agent("MergeRight")
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(35))
        // The default 90 s equals the poll interval, so each cycle would open new connections.
        .pool_idle_timeout(Duration::from_secs(180))
        .retry(reqwest::retry::never())
        .redirect(reqwest::redirect::Policy::none());
    #[cfg(target_os = "android")]
    let builder = builder.tls_certs_only(android_roots()?);
    builder
        .build()
        .map_err(|_| "Could not initialize the HTTP client".to_owned())
});

/// reqwest's default verifier on Android must first be initialised from Java, which nothing in
/// a Tauri app does, and without that every request panics. So the client trusts the device's
/// system CA store, read from disk. Android 14 and later update it through the Conscrypt APEX.
/// User-installed CAs are left out, as Android leaves them out for apps by default. A system CA
/// the user turned off in Settings is still trusted: Android keeps that list from apps, so only
/// a Java verifier (rustls-platform-verifier with its Kotlin side) could honour it.
#[cfg(target_os = "android")]
fn android_roots() -> Result<Vec<reqwest::Certificate>, String> {
    let roots: Vec<_> = ["/apex/com.android.conscrypt/cacerts", "/system/etc/security/cacerts"]
        .into_iter()
        .find_map(|directory| std::fs::read_dir(directory).ok())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| std::fs::read(entry.path()).ok())
        .filter_map(|pem| reqwest::Certificate::from_pem(&pem).ok())
        .collect();
    if roots.is_empty() {
        return Err("Could not read this device's trusted certificates, so HTTPS is unavailable.".into());
    }
    Ok(roots)
}

pub(crate) fn client() -> Result<&'static Client, String> {
    HTTP.as_ref().map_err(Clone::clone)
}

pub(crate) fn authorization(value: &str) -> Result<HeaderValue, String> {
    let mut header = HeaderValue::from_str(value).map_err(|_| "Invalid token".to_owned())?;
    header.set_sensitive(true);
    Ok(header)
}

pub(crate) const DOWNLOAD_LIMIT_ERROR: &str = "The response exceeds the download limit";

pub(crate) async fn response_bytes(
    response: &mut Response,
    limit: usize,
) -> Result<Vec<u8>, String> {
    if response
        .content_length()
        .is_some_and(|length| length > limit as u64)
    {
        return Err(DOWNLOAD_LIMIT_ERROR.into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Could not read the provider response")?
    {
        if bytes.len().saturating_add(chunk.len()) > limit {
            return Err(DOWNLOAD_LIMIT_ERROR.into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub(crate) async fn response_json(
    mut response: Response,
    operation: &'static str,
    attempt: u8,
) -> Result<Value, String> {
    let bytes = response_bytes(&mut response, 32 * 1024 * 1024).await?;
    if bytes.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(&bytes).map_err(|error| {
        provider_diagnostics::invalid_json(operation, attempt, &response, bytes.len(), &error);
        "The provider sent an invalid JSON response".into()
    })
}

pub(crate) fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

pub(crate) fn nodes(connection: &Value) -> &[Value] {
    connection["nodes"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
}

fn count(value: &Value) -> u32 {
    value
        .as_u64()
        .and_then(|number| number.try_into().ok())
        .unwrap_or_default()
}

pub(crate) fn time(value: &Value) -> i64 {
    DateTime::parse_from_rfc3339(text(value))
        .map(|date| date.timestamp())
        .unwrap_or_default()
}

fn flag(value: &Value) -> bool {
    value.as_bool().unwrap_or(false)
}

#[derive(Debug)]
pub(crate) struct ProviderFailure {
    pub message: String,
    pub offline: bool,
    /// GitHub was slow or failing, so the same request can work next time.
    pub temporary: bool,
    pub retry_at: Option<i64>,
    pub rate_limit: Option<RateLimit>,
}

impl From<String> for ProviderFailure {
    fn from(message: String) -> Self {
        Self {
            message,
            offline: false,
            temporary: false,
            retry_at: None,
            rate_limit: None,
        }
    }
}

// Optional inbox data can be missing, but a throttle must reach the account scheduler.
fn optional_inbox_data<T>(
    result: Result<T, ProviderFailure>,
) -> Result<Option<T>, ProviderFailure> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.retry_at.is_some() => Err(error),
        Err(_) => Ok(None),
    }
}

/// Names a 200 reply that carries nothing: no body, or GraphQL `"data": null` with no errors.
fn empty_shape(body: &Result<Value, String>) -> Option<&'static str> {
    match body {
        Ok(Value::Null) => Some("empty_body"),
        Ok(body) if body.get("data").is_some_and(Value::is_null) && body.get("errors").is_none() => {
            Some("null_data")
        }
        _ => None,
    }
}

struct JsonReply {
    status: StatusCode,
    headers: HeaderMap,
    body: Result<Value, String>,
}

impl JsonReply {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.get(name)?.to_str().ok()
    }

    fn errors(&self) -> impl Iterator<Item = &Value> {
        self.body
            .as_ref()
            .ok()
            .and_then(|body| body["errors"].as_array())
            .into_iter()
            .flatten()
    }

    fn retry_after(&self) -> Option<i64> {
        self.header("retry-after")
            .and_then(|value| value.parse().ok())
            .filter(|seconds| *seconds >= 0)
    }

    fn read_retry_delay(&self) -> Option<Duration> {
        let json = self
            .header("content-type")
            .is_some_and(|value| value.contains("json"));
        let incomplete = match &self.body {
            Err(error) => error != DOWNLOAD_LIMIT_ERROR && json,
            Ok(_) => empty_shape(&self.body).is_some(),
        };
        let temporary_query_error = self.errors().any(|error| {
            text(&error["message"])
                .to_ascii_lowercase()
                .contains("something went wrong while executing your query")
        });
        (matches!(
            self.status,
            StatusCode::BAD_GATEWAY | StatusCode::SERVICE_UNAVAILABLE | StatusCode::GATEWAY_TIMEOUT
        ) || self.status == StatusCode::OK && (incomplete || temporary_query_error))
            .then_some(Duration::from_secs(1))
    }

    fn is_secondary(&self) -> bool {
        let secondary_message = |message: &Value| {
            text(message)
                .to_ascii_lowercase()
                .contains("secondary rate limit")
        };
        self.retry_after().is_some()
            || self.errors().any(|error| secondary_message(&error["message"]))
            || self
                .body
                .as_ref()
                .is_ok_and(|body| secondary_message(&body["message"]))
    }

    fn throttled(&self, epoch: i64) -> Option<ProviderFailure> {
        let graphql_error = self.status == StatusCode::OK && self.errors().next().is_some();
        if !graphql_error && !matches!(self.status, StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS) {
            return None;
        }
        let retry_after = self.retry_after();
        let remaining = self.header("x-ratelimit-remaining");
        let rate_limited = self.errors().any(|error| error["type"] == "RATE_LIMITED");
        let secondary = self.is_secondary();
        let primary = remaining == Some("0") || remaining.is_none() && rate_limited && !secondary;
        if !(primary || secondary || rate_limited || self.status == StatusCode::TOO_MANY_REQUESTS) {
            return None;
        }

        let reset_at = self
            .header("x-ratelimit-reset")
            .and_then(|value| value.parse::<i64>().ok())
            .filter(|reset| primary && *reset >= epoch);
        let retry_at = retry_after
            .map(|seconds| epoch.saturating_add(seconds.max(1)))
            .into_iter()
            .chain(reset_at)
            .max()
            .unwrap_or_else(|| epoch.saturating_add(60));
        let rate_limit = if primary {
            self.header("x-ratelimit-limit")
                .and_then(|value| value.parse::<u64>().ok())
                .map(|limit| RateLimit {
                    limit,
                    remaining: 0,
                    cost: 0,
                    reset_at: reset_at.unwrap_or(retry_at),
                })
        } else {
            None
        };
        Some(ProviderFailure {
            message: "GitHub rate limited the request. Waiting to retry.".into(),
            retry_at: Some(retry_at),
            offline: false,
            temporary: false,
            rate_limit,
        })
    }

    /// GitHub failed or ran out of time, rather than refusing the request.
    fn temporary_failure(&self) -> bool {
        self.status.is_server_error() || self.graphql_resource_limited() || self.read_retry_delay().is_some()
    }

    fn checked(self, token: &str) -> Result<Value, ProviderFailure> {
        let temporary = self.temporary_failure();
        self.checked_body(token).map_err(|error| ProviderFailure { temporary, ..error })
    }

    fn checked_body(self, token: &str) -> Result<Value, ProviderFailure> {
        if self.status == StatusCode::UNAUTHORIZED {
            return Err(
                "GitHub rejected the credentials. Reconnect the account in Settings."
                    .to_owned()
                    .into(),
            );
        }
        let has_errors = self.errors().next().is_some();
        // A gateway error page (502/504 HTML) is not JSON; report the status, not the parse error.
        let body = match self.body {
            Err(_) if !self.status.is_success() => Value::Null,
            body => body?,
        };
        if !self.status.is_success() || has_errors {
            return Err(provider_error(self.status, &body, token).into());
        }
        Ok(body)
    }

    fn graphql_data(self, token: &str) -> Result<Value, ProviderFailure> {
        let temporary = self.temporary_failure();
        let mut body = self.checked(token)?;
        let data = body["data"].take();
        if data.is_null() {
            return Err(ProviderFailure {
                temporary,
                .."GitHub did not return the requested data".to_owned().into()
            });
        }
        Ok(data)
    }

    fn graphql_resource_limited(&self) -> bool {
        let is_resource_error = |error: &Value| {
            error["type"] == "RESOURCE_LIMITS_EXCEEDED"
                || text(&error["message"])
                    .trim_end_matches('.')
                    .eq_ignore_ascii_case("Resource limits for this query exceeded")
        };
        let mut errors = self.errors();
        self.status == StatusCode::OK
            && errors.next().is_some_and(is_resource_error)
            && errors.all(is_resource_error)
    }
}

async fn send_scoped(
    scope: &str,
    operation: &'static str,
    request: RequestBuilder,
    attempt: u8,
    background: bool,
) -> Result<(Response, traffic::RequestSlot, std::time::Instant), ProviderFailure> {
    let (client, request) = request.build_split();
    let request = request.map_err(|_| "Could not build the GitHub request".to_owned())?;
    let slot = traffic::reserve(scope, operation, traffic::Resource::for_url(request.url()), background)
        .await
        .inspect_err(|error| provider_diagnostics::github_blocked(operation, error.retry_at))?;
    let started = std::time::Instant::now();
    let response = match client.execute(request).await {
        Ok(response) => response,
        Err(error) => {
            provider_diagnostics::github_traffic(operation, attempt, 0, started.elapsed(), None, false);
            return Err(ProviderFailure {
                message: "Could not connect to GitHub".into(),
                offline: error.is_connect(),
                temporary: true,
                retry_at: None,
                rate_limit: None,
            });
        }
    };
    Ok((response, slot, started))
}

async fn json_reply(
    scope: &str,
    operation: &'static str,
    request: RequestBuilder,
    attempt: u8,
) -> Result<JsonReply, ProviderFailure> {
    let background = operation.starts_with("github.inbox.")
        || matches!(operation, "github.branch_rules" | "github.review_resolution" | "github.dependabot_alerts");
    let (response, slot, started) = send_scoped(scope, operation, request, attempt, background).await?;
    let status = response.status();
    let headers = response.headers().clone();
    let url = response.url().clone();
    let body = response_json(response, operation, attempt).await;
    if status == StatusCode::OK {
        if let Some(shape) = empty_shape(&body) {
            provider_diagnostics::unusable_reply(operation, attempt, &url, status, &headers, shape);
        }
    }
    let reply = JsonReply {
        status,
        headers,
        body,
    };
    if reply.graphql_resource_limited() {
        provider_diagnostics::unusable_reply(operation, attempt, &url, status, &reply.headers, "resource_limited");
    }
    // The scheduler uses whole seconds. Round up so a relative delay cannot end early.
    let throttle = reply.throttled(rounded_epoch());
    let cost = slot.record(&reply, throttle.as_ref());
    provider_diagnostics::github_traffic(operation, attempt, status.as_u16(), started.elapsed(), cost, throttle.is_some());
    if let Some(error) = throttle {
        return Err(error);
    }
    Ok(reply)
}

fn rounded_epoch() -> i64 {
    let received = chrono::Utc::now();
    received.timestamp() + i64::from(received.timestamp_subsec_nanos() != 0)
}

async fn json_request(
    scope: &str,
    operation: &'static str,
    request: RequestBuilder,
    read: bool,
) -> Result<JsonReply, ProviderFailure> {
    let retry = read.then(|| request.try_clone()).flatten();
    let reply = json_reply(scope, operation, request, 1).await?;
    if let Some((retry, delay)) = retry.zip(reply.read_retry_delay()) {
        tokio::time::sleep(delay).await;
        return json_reply(scope, operation, retry, 2).await;
    }
    Ok(reply)
}

fn provider_error(status: reqwest::StatusCode, response: &Value, token: &str) -> String {
    let mut seen = HashSet::new();
    let errors = response["errors"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|error| error["message"].as_str())
        .filter(|message| seen.insert(*message))
        .take(3)
        .collect::<Vec<_>>();
    let message = if errors.is_empty() {
        text(&response["message"]).to_owned()
    } else {
        errors.join(". ")
    };
    let message: String = message
        .replace(token, "[redacted]")
        .chars()
        .take(600)
        .collect();
    if message.is_empty() {
        format!("GitHub returned HTTP {status}")
    } else {
        message
    }
}

#[derive(Clone)]
struct GitHub<'a> {
    rest: Url,
    graphql: Url,
    token: &'a str,
    authorization: HeaderValue,
    /// Groups this client's cache entries so they can be dropped together: the account's,
    /// or the token's before an account exists.
    scope: String,
}

pub(crate) fn github_dot_com(host: &str) -> Result<String, String> {
    match crate::engine::account_host(host)?.as_str() {
        "https://github.com" | "https://api.github.com" => Ok("https://github.com".into()),
        _ => Err("MergeRight supports accounts on GitHub.com only.".into()),
    }
}

pub(crate) fn is_supported_host(host: &str) -> bool {
    github_dot_com(host).is_ok()
}

impl<'a> GitHub<'a> {
    fn build(host: &str, token: &'a str, scope: Option<String>) -> Result<Self, String> {
        github_dot_com(host)?;
        if token.trim().is_empty() {
            return Err("A GitHub token is required".into());
        }
        let rest = Url::parse("https://api.github.com/").unwrap();
        let graphql = rest.join("graphql").unwrap();
        Ok(Self {
            scope: scope.unwrap_or_else(|| ttl_cache::scope(&format!("{rest}\n{token}"))),
            rest,
            graphql,
            token,
            authorization: authorization(&format!("Bearer {token}"))?,
        })
    }

    fn new(host: &str, token: &'a str) -> Result<Self, String> {
        Self::build(host, token, None)
    }

    fn for_account(account: &Account, token: &'a str) -> Result<Self, String> {
        Self::build(&account.host, token, Some(ttl_cache::scope(&account.id)))
    }

    fn endpoint(&self, segments: &[&str]) -> Result<Url, String> {
        if segments
            .iter()
            .any(|segment| matches!(*segment, "" | "." | ".."))
        {
            return Err("Invalid GitHub resource path".into());
        }
        let mut url = self.rest.clone();
        url.path_segments_mut()
            .map_err(|_| "Invalid GitHub API address")?
            .pop_if_empty()
            .extend(segments);
        Ok(url)
    }

    fn request(&self, method: Method, url: Url) -> Result<reqwest::RequestBuilder, String> {
        self.request_with_accept(method, url, "application/vnd.github+json")
    }

    fn request_with_accept(
        &self,
        method: Method,
        url: Url,
        accept: &'static str,
    ) -> Result<reqwest::RequestBuilder, String> {
        if url.origin() != self.rest.origin()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err("GitHub returned an API link on another host".into());
        }
        let versioned = url != self.graphql
            && !url.path_segments().is_some_and(|mut segments| segments.any(|part| part == "merge-async"));
        let request = client()?
            .request(method, url)
            .header(header::AUTHORIZATION, self.authorization.clone())
            .header(header::ACCEPT, accept);
        Ok(if versioned { request.header("X-GitHub-Api-Version", "2022-11-28") } else { request })
    }

    async fn graphql(&self, query: &str, variables: Value) -> Result<Value, String> {
        self.graphql_request("github.graphql", query, variables)
            .await
            .map_err(|error| error.message)
    }

    async fn graphql_request(
        &self,
        operation: &'static str,
        query: &str,
        variables: Value,
    ) -> Result<Value, ProviderFailure> {
        let retry = query.split_whitespace().next() == Some("query");
        self.graphql_reply(operation, query, variables, retry)
            .await?
            .graphql_data(self.token)
    }

    async fn graphql_reply(
        &self,
        operation: &'static str,
        query: &str,
        variables: Value,
        retry: bool,
    ) -> Result<JsonReply, ProviderFailure> {
        let request = self
            .request(Method::POST, self.graphql.clone())?
            .json(&json!({"query": query, "variables": variables}));
        json_request(&self.scope, operation, request, retry).await
    }

    async fn rest(
        &self,
        method: Method,
        url: Url,
        payload: Option<Value>,
    ) -> Result<Value, String> {
        let read = method == Method::GET;
        let mut request = self.request(method, url)?;
        if let Some(payload) = payload {
            request = request.json(&payload);
        }
        let operation = if read { "github.rest.read" } else { "github.rest.write" };
        json_request(&self.scope, operation, request, read)
            .await
            .and_then(|reply| reply.checked(self.token))
            .map_err(|error| error.message)
    }

    async fn get(&self, segments: &[&str]) -> Result<Value, String> {
        self.rest(Method::GET, self.endpoint(segments)?, None).await
    }

    /// GET with the cached ETag. A 304 comes back as the cached 200 reply.
    async fn conditional_get(
        &self,
        operation: &'static str,
        url: Url,
    ) -> Result<JsonReply, ProviderFailure> {
        let key = format!("{}:{url}", self.scope);
        let cached = CONDITIONAL.lock().ok().and_then(|cache| cache.get(&key).cloned());
        let mut request = self.request(Method::GET, url)?;
        if let Some(etag) = cached.as_ref().and_then(|page| HeaderValue::from_str(&page.etag).ok()) {
            request = request.header(header::IF_NONE_MATCH, etag);
        }
        let reply = json_request(&self.scope, operation, request, true).await?;
        if reply.status == StatusCode::NOT_MODIFIED {
            if let Some(page) = cached {
                let mut headers = HeaderMap::new();
                if let Some(link) = page.link.as_deref().and_then(|link| HeaderValue::from_str(link).ok()) {
                    headers.insert(header::LINK, link);
                }
                return Ok(JsonReply { status: StatusCode::OK, headers, body: Ok(page.body) });
            }
        }
        if let (true, Some(etag), Ok(body)) = (reply.status == StatusCode::OK, reply.header("etag"), &reply.body) {
            let page = CachedPage {
                etag: etag.to_owned(),
                link: reply.header("link").map(str::to_owned),
                body: body.clone(),
            };
            if let Ok(mut cache) = CONDITIONAL.lock() {
                if cache.len() >= CONDITIONAL_CAP && !cache.contains_key(&key) {
                    // Make room by dropping an arbitrary quarter; the rest stay conditional.
                    let evicted: Vec<_> = cache.keys().take(CONDITIONAL_CAP / 4).cloned().collect();
                    for old in evicted {
                        cache.remove(&old);
                    }
                }
                if cache.get(&key) != Some(&page) {
                    cache.insert(key, page);
                    CONDITIONAL_CHANGED.store(true, Ordering::Release);
                }
            }
        }
        Ok(reply)
    }

    /// `Paging::Cached` is for lists that rarely change: each page is revalidated with its ETag.
    async fn pages(
        &self,
        paging: Paging,
        operation: &'static str,
        mut url: Url,
        max_pages: usize,
        max_rows: usize,
    ) -> Result<Vec<Value>, ProviderFailure> {
        let mut rows = Vec::new();
        let mut visited = HashSet::new();
        url.query_pairs_mut().append_pair("per_page", "100");
        for _ in 0..max_pages {
            if !visited.insert(url.clone()) {
                return Err("GitHub repeated a pagination link".to_owned().into());
            }
            let reply = if paging == Paging::Cached {
                self.conditional_get(operation, url.clone()).await?
            } else {
                json_request(&self.scope, operation, self.request(Method::GET, url.clone())?, true).await?
            };
            let next_url = reply.header("link").and_then(|link| next_page(link, &url));
            let mut page = reply.checked(self.token)?;
            rows.append(
                page.as_array_mut()
                    .ok_or_else(|| "GitHub returned an invalid list".to_owned())?,
            );
            if rows.len() >= max_rows {
                rows.truncate(max_rows);
                break;
            }
            let Some(next_url) = next_url else {
                break;
            };
            url = next_url;
        }
        Ok(rows)
    }

    async fn applied_labels(
        &self,
        owner: &str,
        repo: &str,
        number: &str,
    ) -> Result<Vec<RestLabel>, ProviderFailure> {
        // Per PR and changed by every toggle, so not worth an entry in the ETag cache.
        let url = self.endpoint(&["repos", owner, repo, "issues", number, "labels"])?;
        let labels = self.pages(Paging::Fresh, "github.applied_labels", url, usize::MAX, usize::MAX).await?;
        serde_json::from_value(Value::Array(labels))
            .map_err(|_| "GitHub returned invalid labels".to_owned().into())
    }

    /// A repository's labels, revalidated with their ETag.
    async fn labels(
        &self,
        operation: &'static str,
        url: Url,
    ) -> Result<Vec<RestLabel>, ProviderFailure> {
        let labels = self.pages(Paging::Cached, operation, url, usize::MAX, usize::MAX).await?;
        serde_json::from_value(Value::Array(labels))
            .map_err(|_| "GitHub returned invalid labels".to_owned().into())
    }

    async fn set_assignee(
        &self,
        pr: &PullRequest,
        owner: &str,
        repo: &str,
        number: &str,
        login: &str,
        assigned: bool,
        known_name: Option<&str>,
    ) -> Result<Vec<Assignee>, String> {
        let method = if assigned { Method::POST } else { Method::DELETE };
        let url = self.endpoint(&["repos", owner, repo, "issues", number, "assignees"])?;
        let response = self
            .rest(method, url, Some(json!({ "assignees": [login] })))
            .await?;
        let items = response["assignees"]
            .as_array()
            .ok_or("GitHub did not return the updated assignees.")?;
        let assignees: Vec<Assignee> = items
            .iter()
            .filter_map(|item| {
                let handle = item["login"].as_str().filter(|handle| !handle.is_empty())?;
                let name = item["name"]
                    .as_str()
                    .filter(|name| !name.is_empty())
                    .or_else(|| {
                        pr.assignees()
                            .iter()
                            .find(|existing| existing.login.eq_ignore_ascii_case(handle))
                            .map(|existing| existing.name.as_str())
                            .filter(|name| !name.is_empty())
                    })
                    .or_else(|| known_name.filter(|_| handle.eq_ignore_ascii_case(login)))
                    .unwrap_or_default();
                Some(Assignee {
                    login: handle.to_owned(),
                    name: name.to_owned(),
                    avatar_url: text(&item["avatar_url"]).to_owned(),
                })
            })
            .collect();
        let present = assignees
            .iter()
            .any(|assignee| assignee.login.eq_ignore_ascii_case(login));
        if assigned && !present {
            return Err(format!(
                "Could not assign @{login}. They may lack repository access, or the 10-assignee limit was reached."
            ));
        }
        if !assigned && present {
            return Err(format!("Could not unassign @{login}."));
        }
        Ok(assignees)
    }

    async fn label_choices(
        &self,
        owner: &str,
        repo: &str,
        number: &str,
    ) -> Result<Vec<LabelChoice>, String> {
        let (available, applied) = tokio::try_join!(
            self.labels(
                "github.repository_labels",
                self.endpoint(&["repos", owner, repo, "labels"])?
            ),
            self.applied_labels(owner, repo, number)
        )
        .map_err(|error| error.message)?;
        Ok(merge_label_choices(available, applied))
    }

    /// Returns the labels applied after the write, or None when the PR has more than the
    /// mutation returns.
    async fn set_label(
        &self,
        pr_id: &str,
        label_id: &str,
        applied: bool,
    ) -> Result<Option<Vec<RestLabel>>, String> {
        let (mutation, field) = if applied {
            (query!("addLabel"), "addLabelsToLabelable")
        } else {
            (query!("removeLabel"), "removeLabelsFromLabelable")
        };
        let data = self
            .graphql(mutation, json!({ "pr": pr_id, "label": label_id }))
            .await?;
        let labels = &data[field]["labelable"]["labels"];
        let nodes = nodes(labels);
        if !labels.is_object() || has_more_nodes(labels, nodes.len()) {
            return Ok(None);
        }
        Ok(Some(
            nodes
                .iter()
                .map(|label| RestLabel {
                    id: text(&label["id"]).to_owned(),
                    name: text(&label["name"]).to_owned(),
                    color: text(&label["color"]).to_owned(),
                    archived_at: None,
                })
                .collect(),
        ))
    }

    /// Applies or removes a label in one round trip: the mutation returns the applied labels,
    /// and the repository's labels (usually a 304) load at the same time.
    async fn toggle_label(
        &self,
        pr_id: &str,
        label_id: &str,
        applied: bool,
        (owner, repo, number): (&str, &str, &str),
    ) -> Result<Vec<LabelChoice>, String> {
        let available = self.endpoint(&["repos", owner, repo, "labels"])?;
        let (written, available) = tokio::join!(
            self.set_label(pr_id, label_id, applied),
            self.labels("github.repository_labels", available)
        );
        let applied = match written? {
            Some(applied) => applied,
            None => self
                .applied_labels(owner, repo, number)
                .await
                .map_err(|error| error.message)?,
        };
        Ok(merge_label_choices(available.map_err(|error| error.message)?, applied))
    }

    async fn create_and_apply_label(
        &self,
        pr_id: &str,
        owner: &str,
        repo: &str,
        number: &str,
        name: &str,
    ) -> Result<Vec<LabelChoice>, String> {
        let write = async {
            let payload = json!({ "name": name, "color": "ededed" });
            let label = self
                .rest(
                    Method::POST,
                    self.endpoint(&["repos", owner, repo, "labels"])?,
                    Some(payload),
                )
                .await?;
            let label: RestLabel =
                serde_json::from_value(label).map_err(|_| "GitHub returned an invalid label")?;
            self.set_label(pr_id, &label.id, true).await.map(|_| ())
        }
        .await;
        // A lost response can leave either write committed. Re-read both lists before reporting failure.
        let verified = self.label_choices(owner, repo, number).await;
        verified_label_creation(name, write, verified)
    }
}

#[derive(Deserialize)]
struct RestLabel {
    #[serde(rename = "node_id")]
    id: String,
    name: String,
    color: String,
    archived_at: Option<String>,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
struct LabelChoice {
    id: String,
    name: String,
    color: String,
    applied: bool,
}

fn merge_label_choices(available: Vec<RestLabel>, applied: Vec<RestLabel>) -> Vec<LabelChoice> {
    let mut seen = HashSet::new();
    applied
        .into_iter()
        .map(|label| (label, true))
        .chain(
            available
                .into_iter()
                .filter(|label| label.archived_at.is_none())
                .map(|label| (label, false)),
        )
        .filter_map(|(label, applied)| {
            if label.id.is_empty() || !seen.insert(label.id.clone()) {
                return None;
            }
            Some(LabelChoice {
                id: label.id,
                name: label.name,
                color: label.color,
                applied,
            })
        })
        .collect()
}

fn verified_label_creation(
    name: &str,
    write: Result<(), String>,
    verified: Result<Vec<LabelChoice>, String>,
) -> Result<Vec<LabelChoice>, String> {
    let Err(error) = write else { return verified };
    if let Ok(choices) = verified {
        let normalized = name.to_lowercase();
        if let Some(label) = choices
            .iter()
            .find(|label| label.name.to_lowercase() == normalized)
        {
            if label.applied {
                return Ok(choices);
            }
            return Err(format!(
                "“{}” exists in the repository. Select it to retry applying it. {error}",
                label.name
            ));
        }
    }
    Err(error)
}

fn next_page(header: &str, base: &Url) -> Option<Url> {
    for item in header.split(',') {
        let Some((link, params)) = item.trim().split_once(';') else {
            continue;
        };
        if !params
            .split(';')
            .any(|param| param.trim() == "rel=\"next\"")
        {
            continue;
        }
        let url = base
            .join(link.trim().strip_prefix('<')?.strip_suffix('>')?)
            .ok()?;
        if url.origin() == base.origin() && url.username().is_empty() && url.password().is_none() {
            return Some(url);
        }
    }
    None
}

pub struct Profile {
    pub login: String,
    pub display_name: String,
    pub avatar_url: String,
}

fn missing_classic_scopes(header: Option<&str>) -> Vec<&'static str> {
    let Some(header) = header.map(str::trim).filter(|value| !value.is_empty()) else {
        return Vec::new();
    };
    let granted: HashSet<_> = header
        .split(',')
        .map(|scope| scope.trim().to_ascii_lowercase())
        .collect();
    let mut missing = Vec::new();
    if !granted.contains("repo") {
        missing.push("repo");
    }
    if !["read:org", "write:org", "admin:org"]
        .iter()
        .any(|scope| granted.contains(*scope))
    {
        missing.push("read:org");
    }
    missing
}

fn check_account_reply(reply: JsonReply, token: &str) -> Result<Value, String> {
    let unauthorized = reply.status == StatusCode::UNAUTHORIZED;
    let missing = missing_classic_scopes(reply.header("x-oauth-scopes"));
    let result = reply.checked(token).map_err(|error| {
        if unauthorized && error.retry_at.is_none() {
            "GitHub rejected the token. Check the token and try again.".into()
        } else {
            error.message
        }
    })?;
    if !missing.is_empty() {
        let noun = if missing.len() == 1 {
            "scope"
        } else {
            "scopes"
        };
        return Err(format!(
            "The token is missing the {} {noun}.",
            missing.join(", ")
        ));
    }
    Ok(result)
}

pub async fn account(host: &str, token: &str) -> Result<Profile, String> {
    let github = GitHub::new(host, token)?;
    let request = github.request(Method::GET, github.endpoint(&["user"])?)?;
    let reply = json_request(&github.scope, "github.account", request, true)
        .await
        .map_err(|error| error.message)?;
    let result = check_account_reply(reply, token)?;
    let login = result["login"]
        .as_str()
        .filter(|login| !login.is_empty())
        .map(str::to_owned)
        .ok_or("GitHub did not return an account login")?;
    Ok(Profile {
        login,
        display_name: text(&result["name"]).to_owned(),
        avatar_url: text(&result["avatar_url"]).to_owned(),
    })
}

pub(crate) const FILE_CAP: usize = 300;

const REQUESTED: &str = "is:open is:pr review-requested:@me archived:false";
const AUTHORED: &str = "is:open is:pr author:@me archived:false";
const ASSIGNED: &str = "is:open is:pr assignee:@me -author:@me archived:false";
const INVOLVED: &str = "is:open is:pr involves:@me -author:@me archived:false";

pub struct Inbox {
    pub pull_requests: Vec<PullRequest>,
    pub merged_nodes: HashSet<String>,
    pub avatar_url: Option<String>,
    pub omissions: InboxOmissions,
    pub page_failure: Option<ProviderFailure>,
    pub rate_limit: Option<RateLimit>,
    /// A poll's probe matched the last full refresh: keep this account's stored rows.
    pub unchanged: bool,
}

impl Inbox {
    pub(crate) fn unchanged(rate_limit: Option<RateLimit>) -> Self {
        Self {
            pull_requests: Vec::new(),
            merged_nodes: HashSet::new(),
            avatar_url: None,
            omissions: InboxOmissions::default(),
            page_failure: None,
            rate_limit,
            unchanged: true,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RateLimit {
    pub limit: u64,
    pub remaining: u64,
    pub cost: u64,
    pub reset_at: i64,
}

impl RateLimit {
    pub fn is_exhausted(self, now: i64) -> bool {
        self.remaining == 0 && self.reset_at > now
    }

    pub fn is_low(self, now: i64) -> bool {
        self.reset_at > now && u128::from(self.remaining) * 100 < u128::from(self.limit) * 15
    }

    fn allows_inbox_page(self, cost: u64, now: i64) -> bool {
        let projected = Self {
            remaining: self.remaining.saturating_sub(cost.max(1)),
            ..self
        };
        self.limit > 0 && self.reset_at > now && !projected.is_low(now)
    }
}

fn omitted(pages: &[Value]) -> u64 {
    let Some(last) = pages.last() else { return 0 };
    let search = &last["search"];
    if !flag(&search["pageInfo"]["hasNextPage"]) {
        return 0;
    }
    // Count null slots. A moving search can return the same PR on successive pages.
    // Each search has its own total, so only deduplicate IDs within that search.
    let mut ids = HashSet::new();
    let received = pages
        .iter()
        .flat_map(|page| nodes(&page["search"]))
        .filter(|node| node["id"].as_str().is_none_or(|id| ids.insert(id)))
        .count();
    search["issueCount"]
        .as_u64()
        .unwrap_or_default()
        .saturating_sub(received as u64)
}

fn page_rate(slice: &Value) -> Option<RateLimit> {
    let rate = &slice["rateLimit"];
    Some(RateLimit {
        limit: rate["limit"].as_u64()?,
        remaining: rate["remaining"].as_u64()?,
        cost: rate["cost"].as_u64()?,
        reset_at: time(&rate["resetAt"]),
    })
}

fn rate_budget(rates: impl IntoIterator<Item = RateLimit>) -> Option<RateLimit> {
    rates
        .into_iter()
        .max_by_key(|budget| (budget.reset_at, std::cmp::Reverse(budget.remaining)))
}

#[derive(Clone, Copy)]
pub(crate) enum InboxRefresh {
    Foreground,
    Background,
}

/// How much of the inbox a refresh loads again. Every refresh runs the searches.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) enum InboxLoad {
    /// Every row.
    Full,
    /// Rows that a light probe finds changed.
    Changed,
    /// Only these pull requests, by node id, and rows that are new or expired.
    Only(HashSet<String>),
}

async fn paginate_requested<F, Fut>(
    pages: &mut Vec<Value>,
    budget: &mut Option<RateLimit>,
    refresh: InboxRefresh,
    mut fetch: F,
    mut accept_rows: impl FnMut(Vec<PullRequest>),
) -> Result<(), ProviderFailure>
where
    F: FnMut(String) -> Fut,
    Fut: std::future::Future<Output = Result<(Value, Vec<PullRequest>), ProviderFailure>>,
{
    let extra_requests = match refresh {
        InboxRefresh::Foreground => 3,
        InboxRefresh::Background => 1,
    };
    let mut seen = HashSet::new();
    for _ in 0..extra_requests {
        let last = pages
            .last()
            .expect("the first review-requested page was fetched");
        let info = &last["search"]["pageInfo"];
        if !flag(&info["hasNextPage"]) {
            break;
        }
        let Some(cursor) = info["endCursor"]
            .as_str()
            .filter(|cursor| !cursor.trim().is_empty())
        else {
            break;
        };
        if !seen.insert(cursor.to_owned()) {
            break;
        }
        // Estimate the next request at the last review page's cost. Other searches
        // share this account's budget and may have reported a lower balance.
        let Some((available, page)) = budget.zip(page_rate(last)) else {
            break;
        };
        if !available.allows_inbox_page(page.cost, crate::model::now()) {
            break;
        }
        let (next, rows) = fetch(cursor.to_owned()).await.map_err(|mut failure| {
            failure.message = format!("Could not load more review requests. {}", failure.message);
            failure
        })?;
        *budget = rate_budget(budget.iter().copied().chain(page_rate(&next)));
        pages.push(next);
        accept_rows(rows);
    }
    Ok(())
}

fn qualifier(pattern: &str) -> Option<String> {
    let (owner, repo) = pattern.trim().split_once('/')?;
    let valid = |part: &str| {
        !part.is_empty()
            && part
                .bytes()
                .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, b'-' | b'_' | b'.'))
    };
    if !valid(owner) {
        return None;
    }
    if repo == "*" {
        return Some(format!("user:{owner}"));
    }
    valid(repo).then(|| format!("repo:{owner}/{repo}"))
}

#[derive(Default, Clone)]
struct Rules {
    approvals: u64,
    resolve_threads: bool,
    teams: Vec<(u64, u64)>,
    viewer_can_bypass: Option<bool>,
}

impl Rules {
    fn approvals_required(&self) -> bool {
        self.approvals > 0 || !self.teams.is_empty()
    }
}

fn bypass_permission(rule: &Value) -> Option<bool> {
    match rule["current_user_can_bypass"].as_str() {
        Some("always" | "pull_requests_only" | "exempt") => Some(true),
        Some("never") => Some(false),
        _ => None,
    }
}

fn mergeability(node: &Value) -> Option<Mergeability> {
    match node["mergeStateStatus"].as_str() {
        Some("BEHIND") => Some(Mergeability::Behind),
        Some("BLOCKED") => Some(Mergeability::Blocked),
        Some("CLEAN" | "UNSTABLE" | "HAS_HOOKS") => Some(Mergeability::Clear),
        Some("DIRTY" | "DRAFT") => None,
        _ => Some(Mergeability::Computing),
    }
}

// Every cache below is keyed by the account's scope first (see `GitHub::scope`), so removing
// the account drops all of it.
type RuleKey = (String, String, String, String);
// Rules and teams fall back to their previous answer when a refresh fails.
static RULES: LazyLock<TtlCache<RuleKey, Option<Rules>>> = LazyLock::new(TtlCache::keeping_expired);
static BYPASS: LazyLock<TtlCache<RuleKey, bool>> = LazyLock::new(TtlCache::new);
static TEAMS: LazyLock<TtlCache<String, Value>> = LazyLock::new(TtlCache::keeping_expired);

/// Each inbox search's terms, total and row ids, from the last completed refresh.
type Baseline = Vec<(String, u64, Vec<String>)>;
static BASELINES: LazyLock<TtlCache<String, Baseline>> = LazyLock::new(TtlCache::new);
/// Loaded inbox rows, keyed by account scope and node id. A poll reuses the rows its probe
/// finds unchanged.
static ROWS: LazyLock<TtlCache<(String, String), Value>> = LazyLock::new(TtlCache::new);
/// Fields the probe does not compare (thread resolution, per-check progress) can go stale
/// for at most this long.
const ROW_TTL: Duration = Duration::from_secs(600);
/// Rows one request loads. GitHub cuts a query off after about 10 s: 15 rows take 4 to 5 s,
/// 25 have taken 9.5 s and 50 time out. It also limits an account to about 60 s of query
/// time a minute.
const ROWS_PER_REQUEST: usize = 15;
const ROW_REQUESTS: usize = 4;
/// Measured GraphQL cost of one `inboxRows` request.
const ROWS_COST: u64 = 1;

fn row_ids(search: &Value) -> impl Iterator<Item = &str> {
    nodes(search).iter().filter_map(|node| node["id"].as_str()).filter(|id| !id.is_empty())
}

fn search_baseline(term: &str, data: &Value) -> (String, u64, Vec<String>) {
    let search = &data["search"];
    let mut ids: Vec<String> = row_ids(search).map(str::to_owned).collect();
    ids.sort();
    (term.to_owned(), search["issueCount"].as_u64().unwrap_or(u64::MAX), ids)
}

/// Whether a probe finds everything it can see on this row as it was when the row loaded.
fn row_unchanged(row: &Value, probe: &Value) -> bool {
    let rollup = |node: &Value| node["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["state"].clone();
    ["id", "updatedAt", "headRefOid", "mergeable", "mergeStateStatus", "reviewDecision", "isDraft", "state"]
        .into_iter()
        .all(|field| row[field] == probe[field])
        && rollup(row) == rollup(probe)
}

type RepoKey = (String, String, String);
static ALERTS: LazyLock<TtlCache<RepoKey, Vec<Value>>> = LazyLock::new(TtlCache::new);
// A finished Actions job's log never changes; the day bounds memory, not correctness.
type JobKey = (String, String, String, String);
static LOG_REPORTS: LazyLock<TtlCache<JobKey, Value>> = LazyLock::new(TtlCache::new);

/// REST lists that rarely change (branch rules, rulesets, labels, teams), revalidated with
/// their ETag. GitHub answers an unchanged list with 304, which does not count against the
/// rate limit. The engine saves the entries so they survive a restart.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub(crate) struct CachedPage {
    etag: String,
    link: Option<String>,
    body: Value,
}
pub(crate) type ConditionalPages = HashMap<String, CachedPage>;
#[derive(Clone, Copy, PartialEq)]
enum Paging {
    Fresh,
    Cached,
}
static CONDITIONAL: LazyLock<Mutex<ConditionalPages>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static CONDITIONAL_CHANGED: AtomicBool = AtomicBool::new(false);
// Full, it drops an arbitrary quarter; an LRU only matters with far more repositories.
const CONDITIONAL_CAP: usize = 512;

/// Loads saved entries without replacing newer ones fetched since launch. Only these
/// accounts' entries come back: a removed account's can survive in a file written before the
/// removal reached disk.
pub(crate) fn restore_conditional(saved: ConditionalPages, account_ids: &[String]) {
    let scopes: HashSet<String> = account_ids.iter().map(|id| ttl_cache::scope(id)).collect();
    let current = |key: &String| key.split_once(':').is_some_and(|(scope, _)| scopes.contains(scope));
    let saved_len = saved.len();
    let kept: Vec<_> = saved.into_iter().filter(|(key, _)| current(key)).take(CONDITIONAL_CAP).collect();
    if kept.len() != saved_len {
        // Rewrite the file at the next sync so the skipped entries leave the disk too.
        CONDITIONAL_CHANGED.store(true, Ordering::Release);
    }
    if let Ok(mut cache) = CONDITIONAL.lock() {
        for (key, page) in kept {
            cache.entry(key).or_insert(page);
        }
    }
}

/// The user asked to retry: forget local pauses for one account or the whole inbox.
pub(crate) fn clear_rate_limit_pauses(account_id: Option<&str>) {
    let scope = account_id.map(ttl_cache::scope);
    traffic::clear_pauses(|candidate| scope.as_deref().is_none_or(|scope| candidate == scope));
}

/// Drops everything cached for this account, whichever token wrote it, so a removed account
/// leaves no repository data behind. The next sync writes the file without it.
pub(crate) fn forget_account(account_id: &str) {
    let scope = ttl_cache::scope(account_id);
    retain_scopes(|candidate| candidate != scope);
    if let Ok(mut forgotten) = FORGOTTEN.lock() {
        forgotten.insert(scope);
    }
}

/// Runs after each sync, before the cache file is written. Requests still in flight when an
/// account was removed (a sync, a detail, a merge preview) can cache for it again at any later
/// point, so removed scopes are kept for the life of the process. A re-added account gets a
/// new id, so its scope is never one of them.
pub(crate) fn purge_forgotten() {
    let Some(forgotten) = FORGOTTEN.lock().ok().map(|set| set.clone()) else {
        return;
    };
    if !forgotten.is_empty() {
        retain_scopes(|scope| !forgotten.contains(scope));
    }
}

static FORGOTTEN: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(|| Mutex::new(HashSet::new()));

fn retain_scopes(keep: impl Fn(&str) -> bool) {
    traffic::retain_scopes(&keep);
    RULES.retain(|key| keep(&key.0));
    BYPASS.retain(|key| keep(&key.0));
    TEAMS.retain(|key| keep(key));
    BASELINES.retain(|key| keep(key));
    ROWS.retain(|key| keep(&key.0));
    ALERTS.retain(|key| keep(&key.0));
    LOG_REPORTS.retain(|key| keep(&key.0));
    if let Ok(mut cache) = CONDITIONAL.lock() {
        let before = cache.len();
        cache.retain(|key, _| key.split_once(':').is_some_and(|(scope, _)| keep(scope)));
        if cache.len() != before {
            CONDITIONAL_CHANGED.store(true, Ordering::Release);
        }
    }
}

/// A save of `conditional_changes` failed: the next sync tries again.
pub(crate) fn conditional_unsaved() {
    CONDITIONAL_CHANGED.store(true, Ordering::Release);
}

/// The entries to save, or None when nothing changed since the last call.
pub(crate) fn conditional_changes() -> Option<ConditionalPages> {
    if !CONDITIONAL_CHANGED.swap(false, Ordering::AcqRel) {
        return None;
    }
    CONDITIONAL.lock().ok().map(|cache| cache.clone())
}


fn security_alert(alert: &Value, pr: &PullRequest) -> Option<Value> {
    if alert["dependabotUpdate"]["pullRequest"]["number"] != pr.number {
        return None;
    }
    let vuln = &alert["securityVulnerability"];
    let severity = vuln["severity"].as_str()?.to_ascii_lowercase();
    if !matches!(severity.as_str(), "low" | "moderate" | "high" | "critical") {
        return None;
    }
    let package = vuln["package"]["name"].as_str()?;
    let number = alert["number"].as_u64()?;
    let mut url = Url::parse(&pr.url).ok()?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    url.path_segments_mut()
        .ok()?
        .pop_if_empty()
        .pop()
        .pop()
        .extend(["security", "dependabot", &number.to_string()]);
    url.set_query(None);
    url.set_fragment(None);
    Some(json!({ "severity": severity, "package": package, "url": url.as_str() }))
}

impl GitHub<'_> {
    /// The repository's open Dependabot alerts, unfiltered. Every Dependabot PR in a repository
    /// reads the same list, so it is kept for a few minutes per token and repository.
    async fn security_alerts(&self, owner: &str, repo: &str) -> Result<Vec<Value>, ProviderFailure> {
        let key = (self.scope.clone(), owner.to_ascii_lowercase(), repo.to_ascii_lowercase());
        if let Some(alerts) = ALERTS.fresh(&key) {
            return Ok(alerts);
        }
        let mut alerts = Vec::new();
        let mut seen = HashSet::new();
        let mut after = None;
        for _ in 0..10 {
            let response = self
                .graphql_request(
                    "github.dependabot_alerts",
                    query!("dependabotAlerts"),
                    json!({
                        "owner": owner, "name": repo, "after": after
                    }),
                )
                .await?;
            let list = &response["repository"]["vulnerabilityAlerts"];
            alerts.extend(nodes(list).iter().cloned());
            if list["pageInfo"]["hasNextPage"] == false {
                ALERTS.put(key, alerts.clone(), Duration::from_secs(300));
                return Ok(alerts);
            }
            let cursor = required(&list["pageInfo"], "endCursor")?;
            if !seen.insert(cursor.to_owned()) {
                return Err("GitHub repeated a Dependabot alerts page.".to_owned().into());
            }
            after = Some(cursor.to_owned());
        }
        Err("GitHub returned too many Dependabot alerts to verify this pull request.".to_owned().into())
    }

    /// One page of a search: row ids only, which GitHub answers in about a second.
    /// `load_rows` fills the rows in.
    async fn inbox_page(
        &self,
        operation: &'static str,
        term: String,
        after: Option<String>,
    ) -> Result<Value, ProviderFailure> {
        let data = self
            .graphql_request(operation, query!("inboxSearch"), json!({ "query": term, "after": after }))
            .await?;
        if !data["search"]["nodes"].is_array()
            || !data["search"]["issueCount"].is_u64()
            || !data["search"]["pageInfo"]["hasNextPage"].is_boolean()
        {
            return Err("GitHub returned an incomplete inbox page."
                .to_owned()
                .into());
        }
        Ok(data)
    }

    /// Replaces the ids in these search pages with full rows. The searches overlap, so each
    /// pull request loads once, and `load` says which come from the last refresh. Returns how many rows it loaded and the latest budget.
    async fn load_rows(
        &self,
        document: &str,
        pages: &mut [&mut Value],
        load: &InboxLoad,
    ) -> Result<(usize, Option<RateLimit>), ProviderFailure> {
        let mut seen = HashSet::new();
        let ids: Vec<String> = pages
            .iter()
            .flat_map(|page| row_ids(&page["search"]))
            .filter(|id| seen.insert(*id))
            .map(str::to_owned)
            .collect();
        let mut rows: HashMap<String, Value> = HashMap::new();
        if *load != InboxLoad::Full {
            rows.extend(ids.iter().filter_map(|id| {
                Some((id.clone(), ROWS.fresh(&(self.scope.clone(), id.clone()))?))
            }));
        }
        let mut probe_budget = None;
        if *load == InboxLoad::Changed {
            let known: Vec<String> = ids.iter().filter(|id| rows.contains_key(*id)).cloned().collect();
            let (probes, budget) = self.rows_by_id("github.inbox.probe", query!("inboxProbe"), known).await?;
            rows.retain(|id, row| probes.get(id).is_some_and(|probe| row_unchanged(row, probe)));
            probe_budget = budget;
        }
        let missing: Vec<String> = ids.into_iter().filter(|id| !rows.contains_key(id)).collect();
        let loaded = missing.len();
        let (fresh, budget) = self.rows_by_id("github.inbox.rows", document, missing).await?;
        for (id, row) in &fresh {
            ROWS.put((self.scope.clone(), id.clone()), row.clone(), ROW_TTL);
        }
        rows.extend(fresh);
        for page in pages {
            for node in page["search"]["nodes"].as_array_mut().into_iter().flatten() {
                // A row GitHub no longer returns keeps only its id, which the inbox leaves out.
                if let Some(row) = node["id"].as_str().and_then(|id| rows.get(id)) {
                    *node = row.clone();
                }
            }
        }
        Ok((loaded, rate_budget([probe_budget, budget].into_iter().flatten())))
    }

    async fn rows_by_id(
        &self,
        operation: &'static str,
        document: &str,
        ids: Vec<String>,
    ) -> Result<(HashMap<String, Value>, Option<RateLimit>), ProviderFailure> {
        let replies: Vec<Vec<Value>> = stream::iter(ids.chunks(ROWS_PER_REQUEST).map(<[String]>::to_vec))
            .map(|ids| self.row_replies(operation, document, ids))
            .buffer_unordered(ROW_REQUESTS)
            .try_collect()
            .await?;
        let budget = rate_budget(replies.iter().flatten().filter_map(page_rate));
        let rows = replies
            .into_iter()
            .flatten()
            .flat_map(|mut reply| match reply["nodes"].take() {
                Value::Array(rows) => rows,
                _ => Vec::new(),
            })
            .filter_map(|row| Some((row["id"].as_str()?.to_owned(), row)))
            .collect();
        Ok((rows, budget))
    }

    /// A timeout or a resource error means the query was too heavy, so the retry splits it.
    /// A timed-out request splits once: each attempt can take 10 s.
    async fn row_replies(
        &self,
        operation: &'static str,
        document: &str,
        ids: Vec<String>,
    ) -> Result<Vec<Value>, ProviderFailure> {
        let mut replies = Vec::new();
        let mut queue = vec![(ids, 1)];
        while let Some((ids, attempt)) = queue.pop() {
            let request = self
                .request(Method::POST, self.graphql.clone())?
                .json(&json!({ "query": document, "variables": { "ids": ids } }));
            let reply = json_reply(&self.scope, operation, request, attempt).await?;
            let limited = reply.graphql_resource_limited() && ids.len() > 1;
            let delay = reply.read_retry_delay().filter(|_| !limited && attempt == 1);
            if !limited && delay.is_none() {
                let data = reply.graphql_data(self.token)?;
                if !data["nodes"].is_array() {
                    return Err("GitHub returned an incomplete inbox page.".to_owned().into());
                }
                replies.push(data);
                continue;
            }
            tokio::time::sleep(delay.unwrap_or_default()).await;
            queue.extend(ids.chunks(ids.len().div_ceil(2)).rev().map(|half| (half.to_vec(), 2)));
        }
        Ok(replies)
    }

    /// The last teams answer for this account, fresh or not.
    fn known_viewer_teams(&self) -> Option<Value> {
        TEAMS.last(&self.scope)
    }

    async fn viewer_teams(&self, account: &Account) -> Result<Value, ProviderFailure> {
        if let Some(teams) = TEAMS.fresh(&self.scope) {
            return Ok(teams);
        }
        let result = self
            .graphql_request(
                "github.inbox.viewer_teams",
                query!("teams"),
                json!({ "login": account.login }),
            )
            .await;
        let (teams, ttl) = match optional_inbox_data(result)? {
            Some(teams) => (teams, 3_600),
            None => (TEAMS.last(&self.scope).unwrap_or_default(), 120),
        };
        TEAMS.put(self.scope.clone(), teams.clone(), Duration::from_secs(ttl));
        Ok(teams)
    }

    // Some GitHub plans and Enterprise hosts do not expose rulesets. Rate limiting
    // is an unknown answer, so it cannot remove a bypass confirmation.
    async fn rule_resource(
        &self,
        operation: &'static str,
        segments: &[&str],
    ) -> Result<Option<Value>, ProviderFailure> {
        let result = async {
            let reply = self.conditional_get(operation, self.endpoint(segments)?).await?;
            if matches!(reply.status, StatusCode::NOT_FOUND | StatusCode::FORBIDDEN) {
                return Ok(Value::Null);
            }
            reply.checked(self.token)
        }
        .await;
        optional_inbox_data(result)
    }

    async fn ruleset_bypass(
        &self,
        owner: &str,
        repo: &str,
        id: u64,
    ) -> Result<Option<bool>, ProviderFailure> {
        let id = id.to_string();
        let key = (
            self.scope.clone(),
            owner.to_ascii_lowercase(),
            repo.to_ascii_lowercase(),
            id.clone(),
        );
        if let Some(allowed) = BYPASS.fresh(&key) {
            return Ok(Some(allowed));
        }
        let Some(rule) = self
            .rule_resource(
                "github.ruleset_bypass",
                &["repos", owner, repo, "rulesets", &id],
            )
            .await?
        else {
            return Ok(None);
        };
        let Some(allowed) = bypass_permission(&rule) else {
            return Ok(None);
        };
        BYPASS.put(key, allowed, Duration::from_secs(3600));
        Ok(Some(allowed))
    }

    async fn branch_rules(
        &self,
        owner: &str,
        repo: &str,
        branch: &str,
    ) -> Result<Option<Rules>, ProviderFailure> {
        let key = (
            self.scope.clone(),
            owner.to_owned(),
            repo.to_owned(),
            branch.to_owned(),
        );
        if let Some(rules) = RULES.fresh(&key) {
            return Ok(rules);
        }
        let mut path = vec!["repos", owner, repo, "rules", "branches"];
        path.extend(branch.split('/'));
        let value = self.rule_resource("github.branch_rules", &path).await?;
        let mut rules = value
            .as_ref()
            .and_then(|value| {
                if value.is_null() {
                    Some(&[][..])
                } else {
                    value.as_array().map(Vec::as_slice)
                }
            })
            .map(|values| {
                let mut rules = Rules::default();
                for item in values.iter().filter(|item| item["type"] == "pull_request") {
                    let params = &item["parameters"];
                    rules.approvals = rules.approvals.max(
                        params["required_approving_review_count"]
                            .as_u64()
                            .unwrap_or_default(),
                    );
                    rules.resolve_threads |= flag(&params["required_review_thread_resolution"]);
                    for reviewer in params["required_reviewers"]
                        .as_array()
                        .into_iter()
                        .flatten()
                    {
                        let whole_repo =
                            reviewer["file_patterns"].as_array().is_none_or(|patterns| {
                                patterns.is_empty()
                                    || patterns
                                        .iter()
                                        .any(|pattern| matches!(text(pattern), "*" | "**" | "**/*"))
                            });
                        if reviewer["reviewer"]["type"] != "Team" || !whole_repo {
                            continue;
                        }
                        if let (Some(team), Some(minimum)) = (
                            reviewer["reviewer"]["id"].as_u64(),
                            reviewer["minimum_approvals"].as_u64(),
                        ) {
                            rules.teams.push((team, minimum));
                        }
                    }
                }
                rules
            });
        let ttl;
        if let Some(rules) = &mut rules {
            let ids: std::collections::BTreeSet<_> = value
                .as_ref()
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter(|rule| {
                    !matches!(
                        rule["type"].as_str(),
                        Some("deletion" | "creation" | "non_fast_forward")
                    )
                })
                .filter_map(|rule| rule["ruleset_id"].as_u64())
                .collect();
            rules.viewer_can_bypass = Some(!ids.is_empty());
            for id in ids {
                match self.ruleset_bypass(owner, repo, id).await? {
                    Some(true) => {}
                    Some(false) => {
                        rules.viewer_can_bypass = Some(false);
                        break;
                    }
                    None => rules.viewer_can_bypass = None,
                }
            }
            // An unreadable ruleset stays unreadable, so ask again less often than after a failure.
            ttl = if rules.viewer_can_bypass.is_none() { 1800 } else { 3600 };
        } else {
            ttl = 300;
            rules = RULES.last(&key).flatten();
        }
        RULES.put(key, rules.clone(), Duration::from_secs(ttl));
        Ok(rules)
    }
}

pub(crate) async fn fetch_inbox(
    account: &Account,
    token: &str,
    following: &[String],
    refresh: InboxRefresh,
    load: &InboxLoad,
) -> Result<Inbox, ProviderFailure> {
    let github = GitHub::for_account(account, token)?;
    let follow_terms = following
        .iter()
        .filter_map(|pattern| qualifier(pattern))
        .take(30)
        .collect::<Vec<_>>();
    let follow_query = format!(
        "is:open is:pr archived:false -involves:@me sort:updated-desc {}",
        follow_terms.join(" ")
    );
    let fields = github.pull_fields().await?;
    let document = query!("inboxRows").replace("# membership", &fields.membership());
    let fetch = |operation, term: String| github.inbox_page(operation, term, None);
    // The team search needs only the viewer's organizations, which rarely change. With any
    // cached copy it runs alongside the other searches; the teams refresh in the same join
    // keeps that copy current for the next sync.
    let team_query = |teams: &Value| {
        let org_terms = nodes(&teams["viewer"]["organizations"])
            .iter()
            .filter_map(|org| org["login"].as_str())
            .map(|org| format!("org:{org}"))
            .collect::<Vec<_>>();
        (!org_terms.is_empty()).then(|| format!("is:open is:pr draft:false archived:false -author:@me -reviewed-by:@me -review:approved sort:updated-desc {}", org_terms.join(" ")))
    };
    let terms = |team: Option<String>| {
        [REQUESTED, AUTHORED, ASSIGNED, INVOLVED]
            .map(str::to_owned)
            .into_iter()
            .chain((!follow_terms.is_empty()).then(|| follow_query.clone()))
            .chain(team)
            .collect::<Vec<_>>()
    };
    // Rows that a failed refresh leaves behind must not be kept by a later poll.
    let baseline = BASELINES.fresh(&github.scope).filter(|_| *load != InboxLoad::Full);
    if let InboxLoad::Only(ids) = load {
        // Dropped rather than skipped, so they also reload later if this refresh fails.
        ROWS.retain(|(scope, id)| *scope != github.scope || !ids.contains(id));
    }
    BASELINES.remove(&github.scope);
    let early_query = github.known_viewer_teams().map(|teams| team_query(&teams));
    let team_search = |query: Option<String>| async {
        match query {
            Some(query) => Ok(optional_inbox_data(fetch("github.inbox.team_search", query).await)?
                .unwrap_or_default()),
            None => Ok(Value::Null),
        }
    };
    let (mut requested, mut authored, mut assigned, mut involved, mut followed, teams, early_slice) = tokio::try_join!(
        fetch("github.inbox.requested", REQUESTED.to_owned()),
        fetch("github.inbox.authored", AUTHORED.to_owned()),
        fetch("github.inbox.assigned", ASSIGNED.to_owned()),
        fetch("github.inbox.involved", INVOLVED.to_owned()),
        async {
            if follow_terms.is_empty() {
                Ok(Value::Null)
            } else {
                fetch("github.inbox.followed", follow_query.clone()).await
            }
        },
        github.viewer_teams(account),
        team_search(early_query.clone().flatten()),
    )?;
    let orgs = nodes(&teams["viewer"]["organizations"]);
    // The cached organizations were current: keep the early answer. Otherwise (none cached,
    // or the viewer joined or left an organization) search the fresh list now.
    let fresh_query = team_query(&teams);
    let mut team_slice = if early_query.as_ref() == Some(&fresh_query) {
        early_slice
    } else {
        team_search(fresh_query.clone()).await?
    };
    let team_members: HashMap<u64, HashSet<String>> = orgs
        .iter()
        .flat_map(|org| nodes(&org["teams"]))
        .filter_map(|team| {
            let id = team["databaseId"].as_u64()?;
            let connection = &team["members"];
            let listed = nodes(connection);
            if has_more_nodes(connection, listed.len()) || listed.iter().any(|member| !member["login"].is_string()) {
                return None;
            }
            let members = listed
                .iter()
                .filter_map(|member| member["login"].as_str())
                .map(str::to_ascii_lowercase)
                .collect();
            Some((id, members))
        })
        .collect();
    let searches = [&requested, &authored, &assigned, &involved]
        .into_iter()
        .chain((!follow_terms.is_empty()).then_some(&followed))
        .chain(fresh_query.is_some().then_some(&team_slice));
    let current: Baseline = terms(fresh_query.clone())
        .iter()
        .zip(searches)
        .map(|(term, data)| search_baseline(term, data))
        .collect();
    let search_budget = rate_budget(
        [&requested, &authored, &assigned, &involved, &followed, &team_slice]
            .into_iter()
            .filter_map(page_rate),
    );
    let (loaded, rows_budget) = github
        .load_rows(
            &document,
            &mut [&mut requested, &mut authored, &mut assigned, &mut involved, &mut followed, &mut team_slice],
            load,
        )
        .await?;
    let mut budget = rate_budget([search_budget, rows_budget].into_iter().flatten());
    // Later review pages are not part of the baseline, so an inbox with more loads them.
    if loaded == 0 && baseline.as_ref() == Some(&current) && !flag(&requested["search"]["pageInfo"]["hasNextPage"]) {
        BASELINES.put(github.scope.clone(), current, ROW_TTL);
        return Ok(Inbox::unchanged(budget));
    }
    add_rows_cost(&mut requested);
    let viewer = requested["viewer"]["login"]
        .as_str()
        .unwrap_or(&account.login)
        .to_owned();
    let mut review_ids: HashSet<String> = nodes(&requested["search"])
        .iter()
        .filter_map(|node| node["id"].as_str())
        .map(str::to_owned)
        .collect();
    let mut requested = vec![requested];
    let candidates = inbox_candidates([
        (&requested[0], true, false, false),
        (&authored, false, false, false),
        (&assigned, false, false, false),
        (&involved, false, false, false),
        (&followed, false, true, false),
        (&team_slice, false, false, true),
    ]);
    let initial = load_inbox_rows(&github, account, &viewer, &team_members, candidates).await?;
    let (mut result, other): (Vec<_>, Vec<_>) = initial
        .into_iter()
        .partition(|pr| review_ids.contains(&pr.node_id));

    // Finish each page before requesting the next one. A throttle stops all provider
    // requests while completed rows remain available for this refresh.
    let fetch_page = |cursor| load_review_page(&github, &document, account, &viewer, &team_members, cursor, load);
    let page_failure =
        paginate_requested(&mut requested, &mut budget, refresh, fetch_page, |rows| {
            for pr in rows {
                if review_ids.insert(pr.node_id.clone()) {
                    result.push(pr);
                }
            }
        })
        .await
        .err();
    result.extend(
        other
            .into_iter()
            .filter(|pr| !review_ids.contains(&pr.node_id)),
    );
    if page_failure.is_none() {
        let kept: HashSet<&str> = requested
            .iter()
            .chain([&authored, &assigned, &involved, &followed, &team_slice])
            .flat_map(|page| row_ids(&page["search"]))
            .collect();
        ROWS.retain(|(scope, id)| *scope != github.scope || kept.contains(id.as_str()));
        BASELINES.put(github.scope.clone(), current, ROW_TTL);
    }
    let avatar_url = requested[0]["viewer"]["login"]
        .as_str()
        .filter(|login| login.eq_ignore_ascii_case(&account.login))
        .and_then(|_| requested[0]["viewer"]["avatarUrl"].as_str())
        .filter(|url| !url.is_empty())
        .map(str::to_owned);
    Ok(Inbox {
        pull_requests: result,
        merged_nodes: requested
            .iter()
            .chain([&authored, &assigned, &involved, &followed, &team_slice])
            .flat_map(|slice| nodes(&slice["search"]))
            .filter(|node| node["state"] == "MERGED")
            .filter_map(|node| node["id"].as_str())
            .filter(|id| !id.is_empty())
            .map(str::to_owned)
            .collect(),
        avatar_url,
        omissions: InboxOmissions {
            review: omitted(&requested),
            authored: omitted(&[authored]),
            team_search_limited: flag(&team_slice["search"]["pageInfo"]["hasNextPage"])
                || has_more_nodes(&teams["viewer"]["organizations"], orgs.len())
                || orgs.iter().any(|org| {
                    has_more_nodes(&org["teams"], nodes(&org["teams"]).len())
                        || nodes(&org["teams"]).iter().any(|team| {
                            has_more_nodes(&team["members"], nodes(&team["members"]).len())
                        })
                }),
        },
        rate_limit: budget,
        page_failure,
        unchanged: false,
    })
}

/// The next review page is budgeted at this page's cost, which includes loading its rows.
fn add_rows_cost(page: &mut Value) {
    if let Some(cost) = page["rateLimit"]["cost"].as_u64() {
        let requests = nodes(&page["search"]).len().div_ceil(ROWS_PER_REQUEST) as u64;
        page["rateLimit"]["cost"] = json!(cost + requests * ROWS_COST);
    }
}

async fn load_review_page(
    github: &GitHub<'_>,
    document: &str,
    account: &Account,
    viewer: &str,
    team_members: &HashMap<u64, HashSet<String>>,
    cursor: String,
    load: &InboxLoad,
) -> Result<(Value, Vec<PullRequest>), ProviderFailure> {
    let mut page = github
        .inbox_page(
            "github.inbox.requested_next_page",
            REQUESTED.to_owned(),
            Some(cursor),
        )
        .await?;
    github.load_rows(document, &mut [&mut page], load).await?;
    add_rows_cost(&mut page);
    let candidates = inbox_candidates([(&page, true, false, false)]);
    let rows = load_inbox_rows(github, account, viewer, team_members, candidates).await?;
    Ok((page, rows))
}

async fn load_inbox_rows(
    github: &GitHub<'_>,
    account: &Account,
    viewer: &str,
    team_members: &HashMap<u64, HashSet<String>>,
    candidates: Vec<(&Value, bool, bool, bool)>,
) -> Result<Vec<PullRequest>, ProviderFailure> {
    let branch_key = |node: &'_ Value| {
        [
            text(&node["repository"]["owner"]["login"]).to_owned(),
            text(&node["repository"]["name"]).to_owned(),
            node["stack"]["baseRefName"]
                .as_str()
                .unwrap_or_else(|| text(&node["baseRefName"]))
                .to_owned(),
        ]
    };
    let mut seen_branches = HashSet::new();
    let branches = candidates
        .iter()
        .filter(|(node, _, followed, _)| {
            text(&node["author"]["login"]).eq_ignore_ascii_case(viewer)
                || (!*followed && !flag(&node["isDraft"]))
        })
        .map(|(node, _, _, _)| branch_key(node))
        .filter(|key| seen_branches.insert(key.clone()))
        .collect::<Vec<_>>();
    let rules = stream::iter(branches)
        .map(|key| async move {
            let [owner, repo, branch] = &key;
            github
                .branch_rules(owner, repo, branch)
                .await
                .map(|rule| (key, rule))
        })
        .buffer_unordered(6)
        .try_collect::<HashMap<_, _>>()
        .await?;
    let mut result = Vec::with_capacity(candidates.len());
    for (node, requested, followed, team_only) in candidates {
        let complete = github.complete_review_timing(node).await?;
        let node = complete.as_ref();
        let matched_rule = rules.get(&branch_key(node)).and_then(Option::as_ref);
        let mut pr = map_pull_request(
            node,
            account,
            viewer,
            requested,
            followed,
            matched_rule,
            team_members,
        );
        // The inbox never assumes the unseen prefix is resolved. Only fetch that prefix
        // for the rows where a zero could change the author's next action.
        if pr.mine && pr.changes_addressed && pr.unresolved_threads == 0 && pr.unresolved_count_is_partial {
            if let Some(unresolved) = optional_inbox_data(
                github.complete_thread_resolution(&pr, &node["reviewThreads"], 1, false).await,
            )?.flatten() {
                pr.unresolved_threads = unresolved;
                pr.unresolved_count_is_partial = false;
                pr.awaiting_rereview = unresolved == 0 && rereview_requested(node, &pr.requested_logins);
            }
        }
        // The org-wide search also keeps PRs that nobody has been asked to review.
        if team_only && !pr.requested && !crate::triage::unclaimed(&pr) {
            continue;
        }
        if has_more_nodes(&node["labels"], pr.labels.len()) {
            let (owner, repo) = repository(&pr)?;
            let number = pr.number.to_string();
            let labels = github.applied_labels(owner, repo, &number).await?;
            pr.labels = labels
                .into_iter()
                .map(|label| Label {
                    name: label.name,
                    color: label.color,
                })
                .collect();
        }
        result.push(pr);
    }
    Ok(result)
}

fn inbox_candidates<'a>(
    slices: impl IntoIterator<Item = (&'a Value, bool, bool, bool)>,
) -> Vec<(&'a Value, bool, bool, bool)> {
    let mut seen = HashSet::new();
    let mut candidates = Vec::new();
    for (slice, requested, followed, team_only) in slices {
        for node in nodes(&slice["search"]) {
            let id = text(&node["id"]);
            if node["state"] == "OPEN" && !id.is_empty() && seen.insert(id) {
                candidates.push((node, requested, followed, team_only));
            }
        }
    }
    candidates
}

fn has_more_nodes(connection: &Value, loaded: usize) -> bool {
    connection["pageInfo"]["hasNextPage"] == true
        || connection["pageInfo"]["hasPreviousPage"] == true
        || connection["totalCount"].as_u64().is_some_and(|total| total > loaded as u64)
}

fn thread_needs_resolution(thread: &Value, author: &str) -> bool {
    if thread["isResolved"] == true {
        return false;
    }
    let opener = text(&thread["comments"]["nodes"][0]["author"]["login"]);
    opener.is_empty() || author.is_empty() || !opener.eq_ignore_ascii_case(author)
}

impl GitHub<'_> {
    async fn complete_thread_resolution(
        &self,
        pr: &PullRequest,
        first: &Value,
        max_extra_pages: usize,
        include_author_threads: bool,
    ) -> Result<Option<u32>, ProviderFailure> {
        let Some(total) = first["totalCount"].as_u64() else { return Ok(None) };
        let mut page = first.clone();
        let mut cursors = HashSet::new();
        let mut threads = HashSet::new();
        let mut unresolved = 0;
        for page_number in 0..=max_extra_pages {
            if page["totalCount"] != total {
                return Ok(None);
            }
            for thread in nodes(&page) {
                let (Some(id), Some(resolved)) = (thread["id"].as_str(), thread["isResolved"].as_bool()) else {
                    return Ok(None);
                };
                if !threads.insert(id.to_owned()) {
                    return Ok(None);
                }
                unresolved += u32::from(!resolved
                    && (include_author_threads || thread_needs_resolution(thread, &pr.author)));
            }
            if page["pageInfo"]["hasPreviousPage"] == false {
                return Ok((threads.len() as u64 == total).then_some(unresolved));
            }
            if page_number == max_extra_pages {
                break;
            }
            let Some(cursor) = page["pageInfo"]["startCursor"].as_str().filter(|cursor| !cursor.is_empty()) else {
                break;
            };
            if !cursors.insert(cursor.to_owned()) {
                break;
            }
            let response = self.graphql_request("github.review_resolution", query!("reviewResolutionPage"),
                json!({"id":pr.node_id,"before":cursor})).await?;
            let node = &response["node"];
            verify_revision(&node["headRefOid"], &node["baseRefName"], pr)?;
            page = node["reviewThreads"].clone();
        }
        Ok(None)
    }

    async fn complete_review_timing<'a>(
        &self,
        pr: &'a Value,
    ) -> Result<Cow<'a, Value>, ProviderFailure> {
        let mut complete = Cow::Borrowed(pr);
        let mut requests = &pr["reviewRequests"];
        let mut response;
        let mut visited = HashSet::new();
        while requests["pageInfo"]["hasNextPage"] == true {
            let cursor = review_page_cursor(requests, "endCursor", &mut visited)?;
            response = self
                .graphql_request(
                    "github.review_requests_page",
                    query!("reviewRequestsPage"),
                    json!({"id":pr["id"], "cursor":cursor}),
                )
                .await?;
            requests = &response["node"]["reviewRequests"];
            let more = requests["nodes"]
                .as_array()
                .filter(|_| requests["pageInfo"]["hasNextPage"].is_boolean())
                .ok_or_else(|| "GitHub returned an incomplete reviewer page.".to_owned())?;
            complete.to_mut()["reviewRequests"]["nodes"]
                .as_array_mut()
                .ok_or_else(|| "GitHub did not return the current reviewers.".to_owned())?
                .extend_from_slice(more);
        }

        let mut timing = &pr["reviewTiming"];
        if timing["pageInfo"]["hasPreviousPage"] != true {
            return Ok(complete);
        }
        let mut missing: HashSet<String> = nodes(&complete["reviewRequests"])
            .iter()
            .filter_map(|r| r["requestedReviewer"]["id"].as_str().map(str::to_owned))
            .collect();
        let mut older = Vec::new();
        visited.clear();
        while !missing.is_empty() {
            // Pages arrive newest first. A ready event sets the same lower bound for every clock.
            for event in nodes(timing).iter().rev() {
                let ready = event["__typename"] == "ReadyForReviewEvent";
                let needed = missing.remove(text(&event["requestedReviewer"]["id"]));
                if (ready || needed) && !visited.is_empty() {
                    older.push(event.clone());
                }
                if ready {
                    missing.clear();
                    break;
                }
            }
            if missing.is_empty() || timing["pageInfo"]["hasPreviousPage"] != true {
                break;
            }
            let cursor = review_page_cursor(timing, "startCursor", &mut visited)?;
            response = self
                .graphql_request(
                    "github.review_timing_page",
                    query!("reviewTimingPage"),
                    json!({"id":pr["id"], "cursor":cursor}),
                )
                .await?;
            timing = &response["node"]["reviewTiming"];
            if !timing["nodes"].is_array() || !timing["pageInfo"]["hasPreviousPage"].is_boolean() {
                return Err("GitHub returned an incomplete review timeline."
                    .to_owned()
                    .into());
            }
        }
        if !older.is_empty() {
            older.reverse();
            older.extend_from_slice(nodes(&pr["reviewTiming"]));
            complete.to_mut()["reviewTiming"]["nodes"] = Value::Array(older);
        }
        Ok(complete)
    }
}

fn review_page_cursor<'a>(
    page: &'a Value,
    field: &str,
    visited: &mut HashSet<String>,
) -> Result<&'a str, ProviderFailure> {
    page["pageInfo"][field]
        .as_str()
        .filter(|cursor| !cursor.is_empty() && visited.insert((*cursor).to_owned()))
        .ok_or_else(|| "GitHub did not advance the review page.".to_owned().into())
}

// A re-request restarts that reviewer's clock. For several outstanding requests,
// the oldest current request is the one that has waited longest.
fn review_request_time(
    node: &Value,
    viewer: &str,
    direct: bool,
    via_team: bool,
    teams: &HashMap<u64, HashSet<String>>,
) -> i64 {
    let events = nodes(&node["reviewTiming"]);
    let ready = events
        .iter()
        .rev()
        .find(|event| event["__typename"] == "ReadyForReviewEvent")
        .map_or(0, |event| time(&event["createdAt"]));
    let oldest = nodes(&node["reviewRequests"])
        .iter()
        .filter_map(|request| {
            let reviewer = &request["requestedReviewer"];
            if direct && !text(&reviewer["login"]).eq_ignore_ascii_case(viewer) {
                return None;
            }
            if !direct
                && via_team
                && !reviewer["databaseId"]
                    .as_u64()
                    .is_some_and(|id| teams.contains_key(&id))
            {
                return None;
            }
            let id = reviewer["id"].as_str()?;
            let date = events
                .iter()
                .rev()
                .find(|event| event["requestedReviewer"]["id"].as_str() == Some(id))
                .map_or_else(|| time(&node["createdAt"]), |event| time(&event["createdAt"]));
            Some(date)
        })
        .min();
    oldest
        .unwrap_or_else(|| time(&node["createdAt"]))
        .max(ready)
}

fn map_pull_request(
    node: &Value,
    account: &Account,
    viewer: &str,
    via_request: bool,
    followed: bool,
    rules: Option<&Rules>,
    team_members: &HashMap<u64, HashSet<String>>,
) -> PullRequest {
    let author = text(&node["author"]["login"]);
    let mine = author.eq_ignore_ascii_case(viewer);
    let review = &node["viewerLatestReview"];
    let verdict = |state| matches!(state, "APPROVED" | "CHANGES_REQUESTED");
    let reviews = nodes(&node["reviews"]);
    let gave_verdict = verdict(text(&review["state"]))
        || reviews.iter().any(|review| {
            text(&review["author"]["login"]).eq_ignore_ascii_case(viewer)
                && verdict(text(&review["state"]))
        });
    let last_viewer_review = reviews
        .iter()
        .filter(|review| text(&review["author"]["login"]).eq_ignore_ascii_case(viewer))
        .max_by_key(|review| time(&review["submittedAt"]));
    let current_viewer_state = review["state"]
        .as_str()
        .or_else(|| last_viewer_review.and_then(|review| review["state"].as_str()));
    let directly_requested = nodes(&node["reviewRequests"])
        .iter()
        .any(|request| text(&request["requestedReviewer"]["login"]).eq_ignore_ascii_case(viewer));
    let standing = standing_reviews(reviews);
    let approved: HashSet<_> = standing
        .iter()
        .filter(|(_, (_, state))| *state == "APPROVED")
        .map(|(login, _)| login.clone())
        .collect();
    let owed_by_team = !mine
        && !flag(&node["isDraft"])
        && !gave_verdict
        && !has_more_nodes(&node["reviews"], reviews.len())
        && rules.is_some_and(|rule| {
            rule.teams.iter().any(|(team, minimum)| {
                team_members.get(team).is_some_and(|members| {
                    (approved.intersection(members).count() as u64) < *minimum
                })
            })
        });
    let requested = directly_requested || (via_request && !gave_verdict) || owed_by_team;
    let commit = &nodes(&node["commits"]).last().unwrap_or(&Value::Null)["commit"];
    let head_at = time(&commit["committedDate"]);
    let updated = time(&node["updatedAt"]).max(head_at);
    let last_activity_at = reviews
        .iter()
        .map(|review| time(&review["submittedAt"]))
        .fold(updated, i64::max);
    let requested_logins: Vec<String> = nodes(&node["reviewRequests"])
        .iter()
        .filter_map(|request| request["requestedReviewer"]["login"].as_str())
        .map(str::to_owned)
        .collect();
    let approver_names = reviews
        .iter()
        .filter(|review| review["state"] == "APPROVED")
        .filter_map(|review| {
            let author = &review["author"];
            author["name"]
                .as_str()
                .filter(|name| !name.is_empty())
                .or_else(|| author["login"].as_str())
        })
        .map(str::to_owned)
        .collect();
    let assignees: Vec<Assignee> = nodes(&node["assignees"])
        .iter()
        .filter_map(|assignee| {
            let login = assignee["login"].as_str().filter(|login| !login.is_empty())?;
            Some(Assignee {
                login: login.to_owned(),
                name: text(&assignee["name"]).to_owned(),
                avatar_url: text(&assignee["avatarUrl"]).to_owned(),
            })
        })
        .collect();
    let involved_logins = assignees
        .iter()
        .map(|assignee| assignee.login.as_str())
        .chain(nodes(&node["reviewRequests"]).iter().filter_map(|request| {
            let reviewer = &request["requestedReviewer"];
            reviewer["login"]
                .as_str()
                .or_else(|| reviewer["slug"].as_str())
        }))
        .map(str::to_owned)
        .collect();
    let stale_reviewers = if mine {
        stale_reviewer_logins(
            reviews,
            nodes(&node["reviewRequests"]),
            viewer,
            time(&commit["committedDate"]),
        )
    } else {
        vec![]
    };
    let threads = nodes(&node["reviewThreads"]);
    let unresolved = threads
        .iter()
        .filter(|thread| thread.is_object() && thread_needs_resolution(thread, author))
        .count() as u32;
    let mut askers: Vec<_> = standing
        .iter()
        .filter(|(_, (_, state))| *state == "CHANGES_REQUESTED")
        .collect();
    askers.sort_unstable_by_key(|(login, (date, _))| (*date, login.as_str()));
    let mut dates = askers
        .iter()
        .map(|(_, (date, _))| *date)
        .filter(|date| *date > 0)
        .peekable();
    let changes_addressed = node["reviewDecision"] == "CHANGES_REQUESTED"
        && dates.peek().is_some()
        && dates.all(|date| head_at > date);
    let unresolved_count_is_partial = !node["reviewThreads"]["totalCount"].is_u64()
        || has_more_nodes(&node["reviewThreads"], threads.iter().filter(|thread| thread["isResolved"].is_boolean()).count());
    let awaiting_rereview = unresolved == 0
        && !unresolved_count_is_partial
        && changes_addressed
        && rereview_requested(node, &requested_logins);
    let rollup = &commit["statusCheckRollup"];
    let checks = collect_checks(rollup, &account.host);
    let owner = text(&node["repository"]["owner"]["login"]);
    let node_id = text(&node["id"]);
    PullRequest {
        id: format!("{}#{}", account.id, node_id),
        account_id: account.id.clone(),
        node_id: node_id.to_owned(),
        native_stack: merge::native_stack(node),
        in_merge_queue: flag(&node["isInMergeQueue"]),
        merge_queue_enabled: flag(&node["isMergeQueueEnabled"]),
        number: count(&node["number"]),
        title: text(&node["title"]).to_owned(),
        url: text(&node["url"]).to_owned(),
        owner: owner.to_owned(),
        repo: text(&node["repository"]["nameWithOwner"]).to_owned(),
        author: author.to_owned(),
        author_display_name: text(&node["author"]["name"]).to_owned(),
        author_avatar_url: text(&node["author"]["avatarUrl"]).to_owned(),
        body: text(&node["body"]).to_owned(),
        updated_sha: text(&node["headRefOid"]).to_owned(),
        base_ref: text(&node["baseRefName"]).to_owned(),
        head_ref: text(&node["headRefName"]).to_owned(),
        checks: checks.rollup.to_owned(),
        checks_unfinished: checks.unfinished,
        check_runs: checks.runs,
        check_count: checks.count,
        review_decision: text(&node["reviewDecision"]).to_ascii_lowercase(),
        has_approved_review: !approved.is_empty(),
        additions: count(&node["additions"]),
        deletions: count(&node["deletions"]),
        changed_files: count(&node["changedFiles"]),
        unresolved_threads: unresolved,
        unresolved_count_is_partial,
        updated,
        last_activity_at: Some(last_activity_at),
        created: time(&node["createdAt"]),
        review_requested_at: review_request_time(
            node,
            viewer,
            directly_requested,
            via_request || owed_by_team,
            team_members,
        ),
        reviewer_count: count(&node["reviewRequests"]["totalCount"]),
        review_count: count(&node["reviews"]["totalCount"]),
        review_pending: current_viewer_state == Some("PENDING"),
        viewer_review_state: last_viewer_review
            .and_then(|review| review["state"].as_str())
            .or(current_viewer_state)
            .unwrap_or_default()
            .to_ascii_lowercase(),
        viewer_reviewed_at: last_viewer_review
            .map(|review| time(&review["submittedAt"]))
            .filter(|date| *date > 0),
        head_committed_at: (head_at > 0).then_some(head_at),
        bot_reviewed_at: bot_reviewed_at(&reviews, rollup),
        has_decisive_review: reviews.iter().any(|review| verdict(text(&review["state"]))),
        has_human_review: Some(reviews.iter().any(|review| {
            let author = &review["author"];
            !bot_actor(author) && !text(&author["login"]).eq_ignore_ascii_case(viewer)
        })),
        changes_addressed,
        awaiting_rereview,
        rereviewer: askers.last().map(|(login, _)| login.to_string()),
        awaiting_reviewer: askers.last().map(|(login, _)| (*login).clone()),
        draft: flag(&node["isDraft"]),
        conflicted: node["mergeable"] == "CONFLICTING",
        requested,
        rerequested: requested && (gave_verdict || current_viewer_state == Some("DISMISSED")),
        mine,
        watched: !mine && !followed && !requested,
        assignees: Some(assignees),
        involved_logins,
        requested_logins,
        approver_names,
        followed,
        bot: bot_actor(&node["author"]),
        mergeable: node["mergeable"] == "MERGEABLE",
        state: text(&node["state"]).to_ascii_lowercase(),
        can_update: flag(&node["viewerCanUpdate"]),
        last_reviewed_sha: if review["state"] == "PENDING" {
            reviews
                .iter()
                .rev()
                .find(|review| {
                    review["state"] != "PENDING"
                        && text(&review["author"]["login"]).eq_ignore_ascii_case(viewer)
                })
                .map_or("", |review| text(&review["commit"]["oid"]))
        } else {
            text(&review["commit"]["oid"])
        }
        .to_owned(),
        stale_reviewers,
        viewer_can_bypass: rules.and_then(|rules| rules.viewer_can_bypass),
        mergeability: mergeability(node),
        approvals_required: rules.map(Rules::approvals_required),
        requires_resolving_threads: rules.map(|rules| rules.resolve_threads),
        comment_count: count(&node["comments"]["totalCount"]),
        labels: nodes(&node["labels"])
            .iter()
            .filter(|label| label.is_object())
            .map(|label| Label {
                name: text(&label["name"]).to_owned(),
                color: text(&label["color"]).to_owned(),
            })
            .collect(),
        ..Default::default()
    }
}

fn rereview_requested(node: &Value, requested: &[String]) -> bool {
    let reviews = nodes(&node["reviews"]);
    !has_more_nodes(&node["reviews"], reviews.len())
        && standing_reviews(reviews).iter()
            .filter(|(_, (_, state))| *state == "CHANGES_REQUESTED")
            .all(|(login, _)| requested.iter().any(|name| name.eq_ignore_ascii_case(login)))
}

/// The latest time a review bot looked at the PR. A bot that re-reviews a push and finds
/// nothing new posts no review, only a finished check run on the head commit from its app.
fn bot_reviewed_at(reviews: &[Value], rollup: &Value) -> Option<i64> {
    let bots: HashSet<&str> = reviews
        .iter()
        .map(|review| &review["author"])
        .filter(|author| bot_actor(author))
        .map(|author| text(&author["login"]).trim_end_matches("[bot]"))
        .collect();
    let reviewed = reviews
        .iter()
        .filter(|review| bot_actor(&review["author"]))
        .map(|review| time(&review["submittedAt"]));
    let checked = nodes(&rollup["contexts"])
        .iter()
        .filter(|check| bots.contains(text(&check["checkSuite"]["app"]["slug"])))
        .map(|check| time(&check["completedAt"]));
    reviewed.chain(checked).filter(|date| *date > 0).max()
}

fn bot_actor(author: &Value) -> bool {
    let login = text(&author["login"]);
    author["__typename"] == "Bot" || login.ends_with("[bot]") || login.ends_with("-bot")
}

fn standing_reviews(reviews: &[Value]) -> HashMap<String, (i64, &str)> {
    let mut latest = HashMap::new();
    for review in reviews {
        let author = &review["author"];
        let login = text(&author["login"]);
        let state = text(&review["state"]);
        if login.is_empty()
            || bot_actor(author)
            || !matches!(state, "APPROVED" | "DISMISSED" | "CHANGES_REQUESTED")
        {
            continue;
        }
        let submitted = time(&review["submittedAt"]);
        let entry = latest
            .entry(login.to_ascii_lowercase())
            .or_insert((submitted, state));
        if submitted >= entry.0 {
            *entry = (submitted, state);
        }
    }
    latest
}

fn stale_reviewer_logins(
    reviews: &[Value],
    requests: &[Value],
    viewer: &str,
    last_push: i64,
) -> Vec<String> {
    let mut latest = standing_reviews(reviews);
    latest.remove(&viewer.to_ascii_lowercase());
    let requested = requests
        .iter()
        .filter_map(|request| request["requestedReviewer"]["login"].as_str())
        .map(str::to_ascii_lowercase)
        .collect::<HashSet<_>>();
    let mut stale = latest
        .into_iter()
        .filter_map(|(login, (submitted, state))| {
            (!requested.contains(&login)
                && (state == "DISMISSED"
                    || (state == "CHANGES_REQUESTED" && submitted > 0 && last_push > submitted)))
                .then_some(login)
        })
        .collect::<Vec<_>>();
    stale.sort_unstable();
    stale
}

fn repository(pr: &PullRequest) -> Result<(&str, &str), String> {
    pr.repo
        .split_once('/')
        .filter(|(owner, name)| *owner == pr.owner && !name.is_empty() && !name.contains('/'))
        .ok_or_else(|| "The pull request repository is missing".into())
}

fn actor(node: &Value) -> Value {
    json!({ "id": node["id"], "login": node["login"].as_str().or_else(|| node["slug"].as_str()),
        "name": node["name"].as_str().or_else(|| node["teamName"].as_str()), "avatarUrl": node["avatarUrl"].as_str().or_else(|| node["avatar_url"].as_str()),
        "isTeam": node["slug"].is_string() })
}

fn activity(node: &Value) -> Value {
    json!({ "id": node["id"], "body": node["bodyText"], "author": node["author"]["login"],
        "authorAvatar": node["author"]["avatarUrl"], "authorName": node["author"]["name"], "authorIsBot": node["author"]["__typename"] == "Bot",
        "createdAt": node["createdAt"].as_str().or_else(|| node["submittedAt"].as_str()),
        "url": node["url"], "diffHunk": node["diffHunk"], "state": text(&node["state"]).to_ascii_lowercase(), "reviewId": node["pullRequestReview"]["id"] })
}

fn file(node: &Value) -> Value {
    let binary = node["patch"].is_null()
        && node["status"] != "renamed"
        && count(&node["additions"]) == 0
        && count(&node["deletions"]) == 0;
    json!({ "path": node["filename"], "previousPath": node["previous_filename"], "status": node["status"],
        "additions": node["additions"], "deletions": node["deletions"], "patch": node["patch"], "sha": node["sha"],
        "binary": binary })
}

impl GitHub<'_> {
    async fn raw_read(
        &self,
        operation: &'static str,
        request: RequestBuilder,
        background: bool,
    ) -> Result<(Response, traffic::RequestSlot), String> {
        let (response, slot, started) = send_scoped(&self.scope, operation, request, 1, background)
            .await.map_err(|error| error.message)?;
        let status = response.status();
        let headers = response.headers().clone();
        let response = if matches!(status, StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS) {
            let reply = JsonReply { status, headers, body: response_json(response, operation, 1).await };
            let throttle = reply.throttled(rounded_epoch());
            slot.record(&reply, throttle.as_ref());
            provider_diagnostics::github_traffic(operation, 1, status.as_u16(), started.elapsed(), None, throttle.is_some());
            return Err(throttle.map(|error| error.message).unwrap_or_else(|| format!("GitHub returned HTTP {status}")));
        } else {
            response
        };
        slot.record(&JsonReply { status, headers, body: Ok(Value::Null) }, None);
        provider_diagnostics::github_traffic(operation, 1, status.as_u16(), started.elapsed(), None, false);
        Ok((response, slot))
    }

    async fn file_bytes(
        &self,
        owner: &str,
        repo: &str,
        path: &str,
        reference: &str,
    ) -> Result<(Vec<u8>, String), String> {
        if reference.is_empty() {
            return Err("File revision is unavailable".into());
        }
        let mut segments = vec!["repos", owner, repo, "contents"];
        segments.extend(path.split('/'));
        let mut url = self.endpoint(&segments)?;
        url.query_pairs_mut().append_pair("ref", reference);
        let request = self.request_with_accept(Method::GET, url, "application/vnd.github.raw+json")?;
        let (mut response, _slot) = self.raw_read("github.file_contents", request, false).await?;
        if !response.status().is_success() {
            return Err("GitHub did not return the file".into());
        }
        let content_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_owned();
        let bytes =
            response_bytes(&mut response, crate::rebuilt_patch::FILE_CONTENTS_LIMIT).await?;
        Ok((bytes, content_type))
    }
}

pub type RevisionContents = Result<Option<Vec<u8>>, String>;

pub async fn file_revisions(
    account: &Account,
    token: &str,
    pr: &PullRequest,
    revisions: crate::rebuilt_patch::FileRevisions<'_>,
) -> Result<(RevisionContents, RevisionContents), String> {
    let github = GitHub::for_account(account, token)?;
    let (owner, repo) = repository(pr)?;
    async fn load(
        github: &GitHub<'_>,
        owner: &str,
        repo: &str,
        revision: Option<crate::rebuilt_patch::FileRevision<'_>>,
    ) -> Result<Option<Vec<u8>>, String> {
        match revision {
            Some(revision) => github
                .file_bytes(owner, repo, revision.path, revision.reference)
                .await
                .map(|(bytes, _)| Some(bytes)),
            None => Ok(None),
        }
    }
    Ok(tokio::join!(
        load(&github, owner, repo, revisions.before),
        load(&github, owner, repo, revisions.after)
    ))
}

fn action_ids(details: &str, host: &str) -> (Option<String>, Option<String>, bool) {
    let parsed = Url::parse(details).ok();
    let expected = Url::parse(host)
        .or_else(|_| Url::parse(&format!("https://{host}")))
        .ok();
    let Some(url) = parsed.filter(|url| {
        expected.as_ref().is_some_and(|host| {
            url.origin() == host.origin()
                || (host.host_str() == Some("api.github.com")
                    && url.origin().ascii_serialization() == "https://github.com")
        })
    }) else {
        return (None, None, false);
    };
    let segments = url
        .path_segments()
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
    let numeric = |value: &str| value.parse::<u64>().ok().map(|number| number.to_string());
    if let Some(action) = segments
        .windows(5)
        .find(|value| value[0] == "actions" && value[1] == "runs" && value[3] == "job")
    {
        return (numeric(action[4]), numeric(action[2]), true);
    }
    let id = url
        .query_pairs()
        .find(|(key, _)| key == "check_run_id")
        .and_then(|(_, value)| numeric(&value))
        .or_else(|| {
            segments
                .windows(2)
                .find(|values| values[0] == "runs")
                .and_then(|values| numeric(values[1]))
        });
    (id, None, false)
}

#[derive(Debug, Default)]
pub struct Checks {
    pub state: Option<String>,
    pub head_matches: bool,
    pub runs: Vec<Value>,
    pub count: Option<u32>,
    pub rollup: &'static str,
    pub unfinished: bool,
}

fn collect_checks(rollup: &Value, host: &str) -> Checks {
    let (runs, decoded) = check_rows(rollup, host);
    let contexts = &rollup["contexts"];
    let count = contexts["totalCount"]
        .as_u64()
        .and_then(|value| u32::try_from(value).ok())
        .map(|total| total.saturating_sub((decoded - runs.len()) as u32))
        .map(|total| if has_more_nodes(contexts, decoded) {
            total.max(runs.len() as u32 + 1)
        } else {
            total
        });
    let mut aggregate = match text(&rollup["state"]) {
        "SUCCESS" => "success",
        "PENDING" | "EXPECTED" => "pending",
        "FAILURE" | "ERROR" => "failure",
        _ => "none",
    };
    // GitHub's rollup state still counts superseded runs. With every current row in hand,
    // judge from those rows instead.
    let complete = count == Some(runs.len() as u32);
    if complete && decoded > runs.len() && !runs.is_empty() {
        let states = || runs.iter().map(|row| text(&row["state"]));
        aggregate = if states().any(|state| crate::triage::is_red(state)
            || matches!(state, "cancelled" | "timed_out" | "action_required" | "startup_failure" | "stale")) {
            "failure"
        } else if states().any(crate::triage::is_pending) {
            "pending"
        } else {
            "success"
        };
    }
    Checks {
        rollup: crate::triage::summarize_checks(aggregate, &runs, count == Some(runs.len() as u32)),
        unfinished: crate::triage::is_pending(aggregate)
            || runs.iter().any(|row| crate::triage::is_pending(text(&row["state"]))),
        count,
        runs,
        ..Checks::default()
    }
}

fn check_rows(rollup: &Value, host: &str) -> (Vec<Value>, usize) {
    let mut checks = Vec::<Value>::new();
    let mut seen_ids = HashSet::new();
    let mut decoded = 0;
    for check in nodes(&rollup["contexts"]) {
        let name = check["name"]
            .as_str()
            .or_else(|| check["context"].as_str())
            .unwrap_or_default();
        if name.is_empty() {
            continue;
        }
        decoded += 1;
        let kind = if check["name"].is_string() { "checkRun" } else { "statusContext" };
        if let Some(id) = check["id"].as_str() {
            if !seen_ids.insert((kind, id)) {
                continue;
            }
        }
        let workflow = &check["checkSuite"]["workflowRun"]["workflow"]["name"];
        let url = check["detailsUrl"]
            .as_str()
            .or_else(|| check["targetUrl"].as_str())
            .unwrap_or_default();
        let (external_id, run_id, actions_job) = if check["name"].is_string() {
            action_ids(url, host)
        } else {
            (None, None, false)
        };
        let started = check["startedAt"]
            .as_str()
            .or_else(|| check["createdAt"].as_str());
        let completed = check["completedAt"]
            .as_str()
            .or_else(|| check["createdAt"].as_str());
        let status = match check["conclusion"]
            .as_str()
            .or_else(|| check["state"].as_str())
            .or_else(|| check["status"].as_str())
        {
            Some("FAILURE" | "ERROR" | "STARTUP_FAILURE") => "failure".to_owned(),
            Some("EXPECTED") => "pending".to_owned(),
            Some("COMPLETED") => "neutral".to_owned(),
            Some(state) => state.to_ascii_lowercase(),
            None => "pending".to_owned(),
        };
        let producer = check["checkSuite"]["app"]["slug"].as_str().or_else(|| check["creator"]["login"].as_str());
        checks.push(json!({ "id": check["id"].as_str().map(str::to_owned).unwrap_or_else(|| format!("{kind}:{decoded}:{name}")),
            "name": name, "state": status, "url": url, "workflow": workflow, "startedAt": started,
            "completedAt": completed, "externalId": external_id, "jobId": external_id.as_ref().filter(|_| actions_job),
            "runId": run_id, "actionsJob": actions_job, "kind": kind, "producer": producer,
            "databaseId": check["databaseId"], "required": check["isRequired"],
            "workflowRun": check["checkSuite"]["workflowRun"]["databaseId"],
            "event": check["checkSuite"]["workflowRun"]["event"] }));
    }
    // A rerun of a workflow on the same head (a concurrency cancel, a re-trigger) supersedes the
    // older run. GitHub's Checks view shows only the latest run of each workflow, so drop the rest.
    // Two events in the same second can start runs out of order, and the concurrency group may
    // cancel the newer one, so a run with any live row beats a run that was only cancelled.
    let mut latest = HashMap::<(String, String), (bool, u64)>::new();
    for row in &checks {
        if let Some(run) = row["workflowRun"].as_u64() {
            let key = (text(&row["workflow"]).to_owned(), text(&row["event"]).to_owned());
            let candidate = (text(&row["state"]) != "cancelled", run);
            let newest = latest.entry(key).or_insert(candidate);
            *newest = (*newest).max(candidate);
        }
    }
    checks.retain(|row| row["workflowRun"].as_u64().is_none_or(|run| {
        latest[&(text(&row["workflow"]).to_owned(), text(&row["event"]).to_owned())].1 == run
    }));
    (checks, decoded)
}

// A complete page can explain a blocker. Passing rows cannot prove all requirements appeared.
fn required_check_problem(rollup: &Value, host: &str) -> Option<String> {
    let contexts = &rollup["contexts"];
    let (rows, decoded) = check_rows(rollup, host);
    if !contexts["totalCount"].is_u64() || has_more_nodes(contexts, decoded)
        || rows.iter().any(|row| !row["required"].is_boolean())
    {
        return None;
    }
    let required = || rows.iter().filter(|row| row["required"] == true);
    if required().any(|row| matches!(text(&row["state"]),
        "failure" | "timed_out" | "action_required" | "cancelled" | "stale")) {
        Some("failure".into())
    } else if required().any(|row| crate::triage::is_pending(text(&row["state"]))) {
        Some("pending".into())
    } else {
        None
    }
}

fn selected_checks(response: &Value, pr: &PullRequest, host: &str) -> Result<Checks, String> {
    let node = &response["node"];
    let state = match node["state"].as_str() {
        Some("OPEN") => "open",
        Some("CLOSED") => "closed",
        Some("MERGED") => "merged",
        _ => return Err("GitHub did not return the selected pull request’s state.".into()),
    };
    let head = &nodes(&node["commits"]).last().unwrap_or(&Value::Null)["commit"];
    let head_matches = !pr.updated_sha.is_empty() && head["oid"].as_str() == Some(&pr.updated_sha)
        && (pr.base_ref.is_empty() || node["baseRefName"].as_str() == Some(&pr.base_ref));
    let mut checks = if head_matches {
        collect_checks(&head["statusCheckRollup"], host)
    } else {
        Checks::default()
    };
    checks.state = Some(state.into());
    checks.head_matches = head_matches;
    Ok(checks)
}

pub(crate) async fn fetch_checks(
    account: &Account,
    token: &str,
    pr: &PullRequest,
) -> Result<Checks, ProviderFailure> {
    let github = GitHub::for_account(account, token)?;
    github.checks_for(pr, &account.host).await
}

pub(crate) const REVISION_CHANGED: &str =
    "The pull request revision changed. Sync the inbox and try again.";

fn verify_revision(head: &Value, base: &Value, pr: &PullRequest) -> Result<(), String> {
    if head.as_str() == Some(pr.updated_sha.as_str())
        && base.as_str() == Some(pr.base_ref.as_str())
        && !pr.updated_sha.is_empty()
        && !pr.base_ref.is_empty()
    {
        Ok(())
    } else {
        Err(REVISION_CHANGED.into())
    }
}

pub async fn files(account: &Account, token: &str, pr: &PullRequest) -> Result<Vec<Value>, String> {
    let github = GitHub::for_account(account, token)?;
    let (owner, repo) = repository(pr)?;
    let number = pr.number.to_string();
    let pull = github.endpoint(&["repos", owner, repo, "pulls", &number])?;
    let verify = || async {
        let data = github.rest(Method::GET, pull.clone(), None).await?;
        verify_revision(&data["head"]["sha"], &data["base"]["ref"], pr)
    };
    // The REST files route points at the live PR, not a particular head or base. The first
    // check runs alongside the download: a stale row fails as soon as it answers, which
    // cancels the pages still loading. The second catches a push during the download.
    let pages = async {
        github
            .pages(
                Paging::Fresh,
                "github.pull_files",
                github.endpoint(&["repos", owner, repo, "pulls", &number, "files"])?,
                usize::MAX,
                FILE_CAP,
            )
            .await
            .map_err(|error| error.message)
    };
    let files = match tokio::try_join!(verify(), pages) {
        Ok(((), files)) => files,
        // A download error can land before the first check: a moved PR still reports the
        // move, which is what makes the view resync.
        Err(error) => {
            verify().await?;
            return Err(error);
        }
    };
    verify().await?;
    Ok(files.iter().map(file).collect())
}

/// What one batched read says about a pull request's changed paths.
#[derive(Debug, Eq, PartialEq)]
pub enum PathList {
    Known(ChangedPaths),
    /// Renames (GraphQL has no old path) or more files than one page: read `files` instead.
    NeedsFiles,
    /// The row is older than GitHub's revision. The next sync replaces it.
    Moved,
    Unavailable,
}

pub const PATH_BATCH: usize = 25;

/// Changed paths for up to `PATH_BATCH` pull requests, in order, in one request.
pub async fn changed_paths(
    account: &Account,
    token: &str,
    prs: &[PullRequest],
) -> Result<(Option<RateLimit>, Vec<PathList>), ProviderFailure> {
    let ids: Vec<_> = prs.iter().map(|pr| pr.node_id.as_str()).collect();
    let data = GitHub::for_account(account, token)?
        .graphql_request("github.changed_paths", query!("changedPaths"), json!({ "ids": ids }))
        .await?;
    Ok((page_rate(&data), prs.iter().map(|pr| path_list(&data, pr)).collect()))
}

fn path_list(data: &Value, pr: &PullRequest) -> PathList {
    let Some(node) = nodes(data).iter().find(|node| node["id"] == pr.node_id.as_str()) else {
        return PathList::Unavailable;
    };
    if verify_revision(&node["headRefOid"], &node["baseRefName"], pr).is_err() {
        return PathList::Moved;
    }
    let files = nodes(&node["files"]);
    if files.is_empty() && pr.changed_files > 0 {
        return PathList::Unavailable;
    }
    if has_more_nodes(&node["files"], files.len()) || files.iter().any(|file| file["changeType"] == "RENAMED") {
        return PathList::NeedsFiles;
    }
    let files = files.iter().map(|file| (text(&file["path"]).to_owned(), None)).collect();
    PathList::Known(ChangedPaths { files, complete: true })
}

/// Paths from the full file list, which stops at `FILE_CAP`.
pub fn paths_of(files: &[Value], pr: &PullRequest) -> ChangedPaths {
    let paths = files.iter().map(|file| -> ChangedFile {
        (text(&file["path"]).to_owned(), file["previousPath"].as_str().map(str::to_owned))
    });
    ChangedPaths { files: paths.collect(), complete: files.len() >= pr.changed_files as usize }
}

pub async fn detail(account: &Account, token: &str, pr: &PullRequest) -> Result<Value, String> {
    let github = GitHub::for_account(account, token)?;
    let (owner, repo) = repository(pr)?;
    let number = pr.number.to_string();
    let vars = conversation::detail_variables(owner, repo, pr.number, None);
    let dependabot = pr.author.eq_ignore_ascii_case("dependabot[bot]")
        || pr.author.eq_ignore_ascii_case("dependabot");
    let conversation = async {
        let result = github.graphql_request("github.detail", query!("detail"), vars).await.map_err(|error| error.message)?;
        let detail = &result["repository"]["pullRequest"];
        if !detail.is_object() {
            return Err("The pull request is no longer available on GitHub".to_owned());
        }
        // Older on-disk inbox rows do not necessarily contain a known revision.
        if detail["state"] != "MERGED" && !pr.updated_sha.is_empty() && !pr.base_ref.is_empty() {
            verify_revision(&detail["headRefOid"], &detail["baseRefName"], pr)?;
        }
        Ok(result)
    };
    // Alerts load alongside the conversation, and a failed conversation cancels them.
    let alerts = async {
        if dependabot { github.security_alerts(owner, repo).await } else { Ok(Vec::new()) }
    };
    let (result, (alerts, checks)) = tokio::try_join!(
        conversation,
        async { Ok(tokio::join!(alerts, github.checks_for(pr, &account.host))) },
    )?;
    let repository = &result["repository"];
    let detail = &repository["pullRequest"];
    if detail["state"] == "MERGED" {
        return Ok(json!({"state":"merged"}));
    }
    let mut errors = serde_json::Map::new();
    let mut all_labels = None;
    if has_more_nodes(&detail["labels"], nodes(&detail["labels"]).len()) {
        match github.applied_labels(owner, repo, &number).await {
            Ok(applied) => {
                all_labels = Some(applied
                    .into_iter()
                    .map(|label| json!({ "name": label.name, "color": label.color }))
                    .collect())
            }
            Err(error) => {
                errors.insert("labels".into(), json!(error.message));
            }
        }
    }
    let checks = match checks {
        Ok(checks) if checks.head_matches => checks,
        Ok(_) => {
            errors.insert("checks".into(), json!("GitHub returned checks for a different revision."));
            Checks::default()
        }
        Err(error) => {
            errors.insert("checks".into(), json!(error.message));
            Checks::default()
        }
    };
    let merge_methods = merge_methods(repository);
    let alerts = match alerts {
        Ok(alerts) => alerts.iter().filter_map(|alert| security_alert(alert, pr)).collect::<Vec<_>>(),
        Err(error) => {
            errors.insert("securityAlerts".into(), json!(error.message));
            Vec::new()
        }
    };
    let mut response = json!({ "body": detail["bodyText"], "author": detail["author"]["login"], "authorAvatar": detail["author"]["avatarUrl"],
        "state": text(&detail["state"]).to_ascii_lowercase(), "draft": detail["isDraft"], "canUpdate": detail["viewerCanUpdate"],
        "number": pr.number, "additions": pr.additions, "deletions": pr.deletions, "baseRef": pr.base_ref, "headRef": pr.head_ref,
        "mergeable": detail["mergeable"] == "MERGEABLE", "reviewDecision": text(&detail["reviewDecision"]).to_ascii_lowercase(),
        "checks": checks.runs, "checkCount": checks.count, "mergeMethods": merge_methods, "securityAlerts": alerts, "errors": errors });
    if let Some(object) = response.as_object_mut() {
        if checks.head_matches {
            object.insert("checkRollup".into(), json!(checks.rollup));
            object.insert("checksUnfinished".into(), json!(checks.unfinished));
        }
        object.extend(conversation::initial_sections(detail, all_labels));
    }
    Ok(response)
}

fn merge_methods(repository: &Value) -> Vec<&'static str> {
    [
        ("merge", "mergeCommitAllowed"),
        ("squash", "squashMergeAllowed"),
        ("rebase", "rebaseMergeAllowed"),
    ]
    .into_iter()
    .filter_map(|(method, field)| flag(&repository[field]).then_some(method))
    .collect()
}

impl GitHub<'_> {
    async fn checks_for(&self, pr: &PullRequest, host: &str) -> Result<Checks, ProviderFailure> {
        let response = self
            .graphql_request(
                "github.checks",
                query!("checks"),
                json!({ "id": pr.node_id }),
            )
            .await?;
        selected_checks(&response, pr, host).map_err(Into::into)
    }

    async fn merge_preflight(
        &self,
        pr: &PullRequest,
        account: &Account,
    ) -> Result<(PullRequest, Vec<&'static str>), String> {
        let (owner, name) = repository(pr)?;
        let data = self
            .graphql(
                query!("mergePreflight"),
                json!({"owner":owner,"name":name,"number":pr.number,"id":pr.node_id}),
            )
            .await?;
        let repository = &data["repository"];
        let item = &repository["pullRequest"];
        let state = required(item, "state")?.to_ascii_lowercase();
        let mut fresh = pr.clone();
        fresh.state = state;
        let methods = merge_methods(repository);
        if fresh.state == "merged" {
            return Ok((fresh, methods));
        }
        verify_revision(&item["headRefOid"], &item["baseRefName"], pr)?;
        fresh.draft = flag(&item["isDraft"]);
        fresh.conflicted = item["mergeable"] == "CONFLICTING";
        fresh.mergeable = item["mergeable"] == "MERGEABLE";
        fresh.mergeability = mergeability(item);
        fresh.review_decision = text(&item["reviewDecision"]).to_ascii_lowercase();
        if fresh.state != "open" || fresh.draft || fresh.conflicted {
            return Ok((fresh, methods));
        }
        let commit = &nodes(&item["commits"]).last().unwrap_or(&Value::Null)["commit"];
        verify_revision(&commit["oid"], &item["baseRefName"], pr)?;
        let head_rollup = self.complete_merge_checks(pr, commit).await?;
        let checks = collect_checks(&head_rollup, &account.host);
        fresh.checks = checks.rollup.to_owned();
        fresh.check_runs = checks.runs;
        fresh.check_count = checks.count;
        fresh.checks_unfinished = checks.unfinished;
        let test_commit = &item["potentialMergeCommit"];
        let test_rollup = self.complete_merge_checks(pr, test_commit).await?;
        let on_test_commit = test_rollup.is_object();
        let applicable = if on_test_commit { &test_rollup } else { &head_rollup };
        fresh.required_checks = required_check_problem(applicable, &account.host);
        fresh.merge_checks_sha = test_commit["oid"].as_str().filter(|_| on_test_commit).map(str::to_owned);
        fresh.merge_checks_running = on_test_commit && collect_checks(&test_rollup, &account.host).unfinished;
        let threads = &item["reviewThreads"];
        fresh.unresolved_threads = nodes(threads)
            .iter()
            .filter(|thread| thread["isResolved"] == false)
            .count() as u32;
        fresh.unresolved_count_is_partial = !threads["totalCount"].is_u64()
            || has_more_nodes(threads, nodes(threads).iter().filter(|thread| thread["isResolved"].is_boolean()).count());
        if matches!(
            fresh.mergeability,
            Some(Mergeability::Blocked | Mergeability::Behind)
        ) {
            let branch = pr
                .native_stack
                .as_ref()
                .map_or(pr.base_ref.as_str(), |stack| &stack.base_ref);
            let rules = self
                .branch_rules(owner, name, branch)
                .await
                .map_err(|error| error.message)?;
            fresh.viewer_can_bypass = rules.as_ref().and_then(|rules| rules.viewer_can_bypass);
            if let Some(rules) = rules {
                fresh.approvals_required = Some(rules.approvals_required());
                fresh.requires_resolving_threads = Some(rules.resolve_threads);
            }
        }
        if fresh.mergeability != Some(Mergeability::Clear)
            && fresh.requires_resolving_threads == Some(true)
            && fresh.unresolved_count_is_partial
        {
            let count = self.complete_thread_resolution(pr, threads, 10, true).await.map_err(|error| error.message)?;
            fresh.unresolved_threads = count.ok_or("GitHub did not return all review threads. Check the remaining threads before merging.")?;
            fresh.unresolved_count_is_partial = false;
        }
        Ok((fresh, methods))
    }

    async fn complete_merge_checks(&self, pr: &PullRequest, commit: &Value) -> Result<Value, String> {
        let mut rollup = commit["statusCheckRollup"].clone();
        if rollup.is_null() {
            return Ok(rollup);
        }
        let (owner, name) = repository(pr)?;
        let contexts = &mut rollup["contexts"];
        let incomplete = "GitHub did not return all checks for this revision. Retry or review the pull request on GitHub.";
        let total = contexts["totalCount"].as_u64().ok_or(incomplete)?;
        let mut rows = nodes(contexts).to_vec();
        let mut page_info = contexts["pageInfo"].clone();
        let mut cursors = HashSet::new();
        while page_info["hasNextPage"] == true {
            let after = page_info["endCursor"].as_str()
                .filter(|cursor| cursors.len() < 10 && cursors.insert((*cursor).to_owned()))
                .ok_or(incomplete)?;
            let data = self.graphql(query!("mergeChecksPage"), json!({
                "owner": owner, "name": name, "oid": required(commit, "oid")?, "id": pr.node_id, "after": after
            })).await?;
            let page = &data["repository"]["object"]["statusCheckRollup"]["contexts"];
            if page["totalCount"].as_u64() != Some(total) {
                return Err(incomplete.into());
            }
            rows.extend_from_slice(nodes(page));
            page_info = page["pageInfo"].clone();
        }
        let ids: HashSet<_> = rows.iter()
            .filter_map(|row| row["id"].as_str().filter(|_| row["name"].is_string() || row["context"].is_string()))
            .collect();
        if ids.len() as u64 != total || rows.len() as u64 != total {
            return Err(incomplete.into());
        }
        contexts["nodes"] = json!(rows);
        contexts["pageInfo"] = page_info;
        Ok(rollup)
    }
}

fn required<'a>(payload: &'a Value, key: &str) -> Result<&'a str, String> {
    payload[key]
        .as_str()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| format!("Missing {key}"))
}

fn positive_id(payload: &Value, key: &str) -> Result<String, String> {
    payload[key]
        .as_u64()
        .or_else(|| payload[key].as_str()?.parse().ok())
        .filter(|value| *value > 0)
        .map(|value| value.to_string())
        .ok_or_else(|| format!("Missing or invalid {key}"))
}

pub(crate) fn require_change_content(body: &str, has_threads: bool) -> Result<(), String> {
    if body.trim().is_empty() && !has_threads {
        return Err("Add a summary or an inline comment to request changes.".into());
    }
    Ok(())
}

const PENDING_REVIEW_CHANGED: &str = "The pending review changed while checking its comments.";

fn reconciled_pending_thread<'a>(
    review_id: &str,
    before: &HashSet<String>,
    observed: &'a [Value],
    requested: &Value,
) -> Option<&'a str> {
    let mut found = None;
    let mut still_present = 0;
    for thread in observed {
        let id = thread["id"].as_str()?;
        if before.contains(id) {
            still_present += 1;
            continue;
        }
        let comment = nodes(&thread["comments"]).first()?;
        if comment["state"].as_str()? != "PENDING"
            || comment["pullRequestReview"]["id"].as_str()? != review_id
        {
            continue;
        }
        if found.is_some()
            || !conversation::matches_thread_anchor(thread, requested)
            || comment["body"] != requested["body"]
        {
            return None;
        }
        found = Some(id);
    }
    if still_present != before.len() {
        return None;
    }
    found
}

impl GitHub<'_> {
    async fn pending_threads(&self, pr: &PullRequest, id: &str) -> Result<Vec<Value>, String> {
        let mut after = None;
        let mut visited = HashSet::new();
        let mut thread_ids = HashSet::new();
        let mut threads = Vec::new();
        // A bounded read can confirm a write only if it reaches the end of the list.
        for _ in 0..20 {
            let response = self
                .graphql(
                    query!("pendingReviewThreads"),
                    json!({"pullRequestId":pr.node_id, "reviewId":id, "after":after}),
                )
                .await?;
            let pull = &response["pull"];
            verify_revision(&pull["headRefOid"], &pull["baseRefName"], pr)?;
            let review = &response["review"];
            if review["id"] != id
                || review["state"] != "PENDING"
                || review["commit"]["oid"] != pr.updated_sha
            {
                return Err(PENDING_REVIEW_CHANGED.into());
            }
            let connection = &pull["reviewThreads"];
            let page = connection["nodes"]
                .as_array()
                .ok_or("GitHub did not return review threads.")?;
            for thread in page {
                let thread_id = text(&thread["id"]);
                if thread_id.is_empty() || !thread_ids.insert(thread_id.to_owned()) {
                    return Err("GitHub returned an incomplete review thread list.".into());
                }
                threads.push(thread.clone());
            }
            if connection["pageInfo"]["hasNextPage"] == false {
                if connection["totalCount"].as_u64() != Some(threads.len() as u64) {
                    return Err("GitHub returned an incomplete review thread list.".into());
                }
                return Ok(threads);
            }
            let cursor = connection["pageInfo"]["endCursor"]
                .as_str()
                .filter(|cursor| {
                    !cursor.is_empty() && connection["pageInfo"]["hasNextPage"] == true
                })
                .ok_or("GitHub did not return the next review thread page.")?;
            if !visited.insert(cursor.to_owned()) {
                return Err("GitHub repeated a review thread page.".into());
            }
            after = Some(cursor.to_owned());
        }
        Err("GitHub returned too many review threads to verify this write.".into())
    }

    async fn add_pending_threads(
        &self,
        pr: &PullRequest,
        id: &str,
        threads: Vec<Value>,
    ) -> Result<(), String> {
        if threads.is_empty() {
            return Ok(());
        }
        let snapshot = match self.pending_threads(pr, id).await {
            Ok(snapshot) => Some(snapshot),
            Err(error) if matches!(error.as_str(), REVISION_CHANGED | PENDING_REVIEW_CHANGED)
                || threads.iter().any(conversation::is_file_thread) =>
            {
                return Err(error);
            }
            Err(_) => None,
        };
        let mut seen = snapshot.as_ref().map(|snapshot|
                snapshot
                    .iter()
                    .filter_map(|thread| thread["id"].as_str().map(str::to_owned))
                    .collect::<HashSet<_>>());
        let mut reused = HashSet::new();
        for mut thread in threads {
            if conversation::is_file_thread(&thread) {
                let mut matches = snapshot.iter().flatten().filter(|existing| {
                    let comment = nodes(&existing["comments"]).first().unwrap_or(&Value::Null);
                    comment["state"] == "PENDING" && comment["pullRequestReview"]["id"] == id
                        && comment["body"] == thread["body"] && conversation::matches_thread_anchor(existing, &thread)
                });
                if let Some(existing) = matches.next() {
                    let existing_id = required(existing, "id")?;
                    if matches.next().is_none() && reused.insert(existing_id.to_owned()) {
                        continue;
                    }
                }
            }
            thread["reviewId"] = json!(id);
            let result = self
                .graphql(query!("addReviewThread"), thread.clone())
                .await;
            let error = match result {
                Ok(reply) => {
                    if let Some(created) = reply["addPullRequestReviewThread"]["thread"]["id"]
                        .as_str()
                        .filter(|id| !id.is_empty())
                    {
                        if seen
                            .as_mut()
                            .is_none_or(|known| known.insert(created.to_owned()))
                        {
                            continue;
                        }
                    }
                    "GitHub did not confirm the new review thread".to_owned()
                }
                Err(error) => error,
            };
            if let Some(known) = &mut seen {
                if let Ok(observed) = self.pending_threads(pr, id).await {
                    if let Some(created) = reconciled_pending_thread(id, known, &observed, &thread)
                    {
                        known.insert(created.to_owned());
                        continue;
                    }
                }
            }
            return Err(format!("{error}. Check your pending review on GitHub before retrying. It may already contain some comments."));
        }
        Ok(())
    }

    async fn review(
        &self,
        pr: &PullRequest,
        event: &str,
        payload: &Value,
        inline: bool,
    ) -> Result<Value, String> {
        let body = text(&payload["body"]);
        let threads = if inline {
            vec![conversation::review_thread(payload)?]
        } else {
            payload["threads"]
                .as_array()
                .or_else(|| payload["comments"].as_array())
                .into_iter()
                .flatten()
                .map(conversation::review_thread)
                .collect::<Result<Vec<_>, _>>()?
        };
        if event == "REQUEST_CHANGES" {
            require_change_content(body, !threads.is_empty())?;
        }
        if event == "COMMENT" && body.trim().is_empty() && threads.is_empty() {
            return Err("Enter a comment first".into());
        }
        let body = if inline { "" } else { body };
        let result = if threads.iter().any(conversation::is_file_thread) {
            // GitHub's DraftPullRequestReviewThread input has no subjectType. Start a
            // pending review, then add FILE threads through AddPullRequestReviewThread.
            self.start_pending_file_review(pr).await
        } else {
            let mut variables = json!({
                "pullRequestId": pr.node_id, "event": event, "body": body, "threads": threads
            });
            if !pr.updated_sha.is_empty() {
                variables["commitOID"] = json!(pr.updated_sha);
            }
            match self.graphql(query!("addReview"), variables).await {
                Err(error) => Err(error),
                result => return result,
            }
        };
        let id = match result {
            Ok(id) => id,
            Err(error) if error.to_ascii_lowercase().contains("one pending review") => {
                if inline {
                    return Err("Submit the pending review on GitHub before adding a standalone inline comment.".into());
                }
                self.existing_pending_review(pr, !threads.is_empty()).await?
            }
            Err(error) => return Err(error),
        };
        self.add_pending_threads(pr, &id, threads).await?;
        self.submit_pending_review(&id, event, body).await
    }

    async fn start_pending_file_review(&self, pr: &PullRequest) -> Result<String, String> {
        if pr.node_id.is_empty() || pr.updated_sha.is_empty() || pr.base_ref.is_empty() {
            return Err(REVISION_CHANGED.into());
        }
        let result = match self
            .graphql(
                query!("conversationStartPendingReview"),
                json!({"pullRequestId": pr.node_id, "commitOID": pr.updated_sha}),
            )
            .await
        {
            Ok(result) => result,
            Err(error) if error.to_ascii_lowercase().contains("one pending review") => {
                return Err(error);
            }
            Err(error) => {
                return Err(format!(
                    "{error}. Check your pending review on GitHub before retrying."
                ));
            }
        };
        let review = &result["addPullRequestReview"]["pullRequestReview"];
        if review["state"] != "PENDING" {
            return Err("GitHub did not confirm the pending review. Check GitHub before retrying.".into());
        }
        review["id"]
            .as_str()
            .filter(|id| !id.is_empty())
            .map(str::to_owned)
            .ok_or("GitHub did not return the pending review ID. Check GitHub before retrying.".into())
    }

    async fn existing_pending_review(
        &self,
        pr: &PullRequest,
        has_threads: bool,
    ) -> Result<String, String> {
        let pending = self
            .graphql(
                query!("pendingReview"),
                json!({ "pullRequestId": pr.node_id }),
            )
            .await?;
        let viewer = text(&pending["viewer"]["login"]);
        let review = nodes(&pending["node"]["reviews"])
            .iter()
            .find(|review| {
                !viewer.is_empty() && text(&review["author"]["login"]).eq_ignore_ascii_case(viewer)
            })
            .ok_or("GitHub did not return your pending review")?;
        if has_threads && !pr.updated_sha.is_empty() && review["commit"]["oid"] != pr.updated_sha {
            return Err("Your pending review targets a different commit. Finish it on GitHub before posting these comments.".into());
        }
        review["id"]
            .as_str()
            .filter(|id| !id.is_empty())
            .map(str::to_owned)
            .ok_or("GitHub did not return your pending review ID".into())
    }

    async fn submit_pending_review(&self, id: &str, event: &str, body: &str) -> Result<Value, String> {
        let mut variables = json!({ "reviewId": id, "event": event });
        if !body.trim().is_empty() {
            variables["body"] = json!(body);
        }
        match self.graphql(query!("submitPendingReview"), variables).await {
            Ok(submitted) => Ok(submitted),
            Err(error) => {
                let status = self
                    .graphql(
                        "query SubmittedReview($id: ID!) {
                           node(id: $id) { ... on PullRequestReview { id state body } }
                         }",
                        json!({"id":id}),
                    )
                    .await;
                let expected = match event {
                    "APPROVE" => "APPROVED",
                    "REQUEST_CHANGES" => "CHANGES_REQUESTED",
                    _ => "COMMENTED",
                };
                if let Ok(status) = status {
                    let review = &status["node"];
                    if review["id"] == id
                        && review["state"] == expected
                        && (body.trim().is_empty() || review["body"] == body)
                    {
                        return Ok(json!({"submitPullRequestReview":{"pullRequestReview":review}}));
                    }
                }
                Err(format!(
                    "{error}. Check your pending review on GitHub before retrying."
                ))
            }
        }
    }
}

pub async fn request_stale_reviews(
    account: &Account,
    token: &str,
    pr: &PullRequest,
    reviewers: &[String],
) -> Result<(), String> {
    let github = GitHub::for_account(account, token)?;
    let (owner, repo) = repository(pr)?;
    let number = pr.number.to_string();
    let url = github.endpoint(&[
        "repos",
        owner,
        repo,
        "pulls",
        &number,
        "requested_reviewers",
    ])?;
    github
        .rest(Method::POST, url, Some(json!({ "reviewers": reviewers })))
        .await?;
    Ok(())
}

pub async fn action(
    account: &Account,
    token: &str,
    pr: &PullRequest,
    name: &str,
    payload: Value,
) -> Result<Value, String> {
    let github = GitHub::for_account(account, token)?;
    let (owner, repo) = repository(pr)?;
    let number = pr.number.to_string();
    let id = json!({ "pullRequestId": pr.node_id });
    match name {
        "approve" => github.review(pr, "APPROVE", &payload, false).await,
        "requestChanges" => github.review(pr, "REQUEST_CHANGES", &payload, false).await,
        "review" => {
            let event = match text(&payload["event"]).to_ascii_uppercase().as_str() {
                "APPROVE" => "APPROVE", "REQUEST_CHANGES" | "REQUESTCHANGES" => "REQUEST_CHANGES", "COMMENT" | "" => "COMMENT",
                _ => return Err("Unknown review action".into()),
            };
            github.review(pr, event, &payload, false).await
        }
        "inlineComment" => github.review(pr, "COMMENT", &payload, true).await,
        "comment" => github.graphql(query!("addComment"), json!({ "subjectId": pr.node_id, "body": required(&payload, "body")? })).await,
        "reply" => github.graphql(query!("replyToThread"), json!({ "threadId": required(&payload, "threadId")?, "body": required(&payload, "body")? })).await,
        "resolveThread" | "unresolveThread" => {
            let document = if name == "resolveThread" { query!("resolveThread") } else { query!("unresolveThread") };
            github.graphql(document, json!({ "threadId": required(&payload, "threadId")? })).await
        }
        "close" => github.graphql(query!("closePR"), id).await,
        "ready" => github.graphql(query!("markReady"), id).await,
        "draft" => github.graphql(query!("convertToDraft"), id).await,
        "requestReview" => {
            let mut users = payload["users"].as_array().into_iter().flatten()
                .filter_map(Value::as_str).map(str::to_owned).collect::<Vec<_>>();
            let mut legacy_handles = payload["logins"].as_array().or_else(|| payload["reviewers"].as_array()).into_iter().flatten()
                .filter_map(Value::as_str).map(str::to_owned).collect::<Vec<_>>();
            if let Some(login) = payload["login"].as_str() { legacy_handles.push(login.to_owned()); }
            let mut teams = payload["teams"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect::<Vec<_>>();
            if !legacy_handles.is_empty() {
                let endpoint = github.endpoint(&["repos", owner, repo, "teams"])?;
                let repo_teams = github.pages(Paging::Fresh, "github.repository_teams", endpoint, 3, usize::MAX)
                    .await.unwrap_or_default();
                for handle in legacy_handles {
                    if repo_teams.iter().any(|team| text(&team["slug"]).eq_ignore_ascii_case(&handle)) {
                        teams.push(handle);
                    } else {
                        users.push(handle);
                    }
                }
            }
            if users.is_empty() && teams.is_empty() { return Err("Choose at least one reviewer".into()); }
            github.rest(Method::POST, github.endpoint(&["repos", owner, repo, "pulls", &number, "requested_reviewers"])?,
                Some(json!({ "reviewers": users, "team_reviewers": teams }))).await
        }
        "conversationPage" => conversation::load_page(&github, pr, owner, repo, &payload).await,
        "searchReviewers" => conversation::search_reviewers(&github, pr, owner, repo, text(&payload["query"])).await,
        "searchAssignees" => conversation::search_assignees(&github, owner, repo, text(&payload["query"])).await,
        "setAssignee" => {
            let login = required(&payload, "login")?.trim().trim_start_matches('@').trim();
            if login.is_empty() {
                return Err("Choose a user to assign.".into());
            }
            let assigned = payload["assigned"]
                .as_bool()
                .ok_or("Missing assignee state")?;
            let known_name = payload["name"]
                .as_str()
                .map(str::trim)
                .filter(|name| !name.is_empty());
            Ok(json!(
                github
                    .set_assignee(pr, owner, repo, &number, login, assigned, known_name)
                    .await?
            ))
        }
        "searchUsers" => {
            let data = github.graphql(query!("mentionableUsers"),
                json!({"owner": owner, "name": repo, "q": text(&payload["query"])})).await?;
            Ok(json!(nodes(&data["repository"]["users"]).iter()
                .filter(|node| node.is_object()).map(actor).collect::<Vec<_>>()))
        }
        "labelChoices" => Ok(json!(github.label_choices(owner, repo, &number).await?)),
        "createAndApplyLabel" => {
            let label = required(&payload, "name")?.trim();
            let choices = github.create_and_apply_label(&pr.node_id, owner, repo, &number, label).await?;
            Ok(json!(choices))
        }
        "setLabel" => {
            let label = required(&payload, "labelId")?.trim();
            let applied = payload["applied"].as_bool().ok_or("Missing label application state")?;
            Ok(json!(github.toggle_label(&pr.node_id, label, applied, (owner, repo, &number)).await?))
        }
        "labels" => github.rest(Method::PUT, github.endpoint(&["repos", owner, repo, "issues", &number, "labels"])?,
            Some(json!({ "labels": payload["labels"].as_array().ok_or("Missing labels")? }))).await,
        "checkLog" => check_log(&github, owner, repo, &payload).await,
        "fileContents" => {
            let path = required(&payload, "path")?;
            let reference = payload["ref"].as_str().filter(|value| !value.is_empty()).unwrap_or(&pr.updated_sha);
            let (bytes, content_type) = github.file_bytes(owner, repo, path, reference).await?;
            use base64::Engine;
            Ok(json!({ "text": std::str::from_utf8(&bytes).ok(), "base64": base64::engine::general_purpose::STANDARD.encode(&bytes), "contentType": content_type }))
        }
        "reviewChanges" => {
            let reviewed = required(&payload, "reviewed")?;
            let head = required(&payload, "head")?;
            if reviewed != pr.last_reviewed_sha || head != pr.updated_sha || pr.base_ref.is_empty() {
                return Err(REVISION_CHANGED.into());
            }
            let compare = |from: &str, to: &str| {
                let url = github.endpoint(&["repos", owner, repo, "compare", &format!("{from}...{to}")]);
                async {
                    let mut url = url?;
                    // This pages the commits, and the first page carries the full file list GitHub returns.
                    url.query_pairs_mut().append_pair("per_page", "1");
                    github.rest(Method::GET, url, None).await
                }
            };
            let (since, before, now) = tokio::join!(
                compare(reviewed, head),
                compare(&pr.base_ref, reviewed),
                compare(&pr.base_ref, head),
            );
            reviewed_files(&since?, &before?, &now?, reviewed)
        }
        "commitFiles" => {
            let sha = required(&payload, "sha")?;
            let commit = github.get(&["repos", owner, repo, "commits", sha]).await?;
            Ok(json!(commit["files"].as_array().into_iter().flatten().take(FILE_CAP).map(file).collect::<Vec<_>>()))
        }
        "basePaths" => {
            Ok(json!(base_paths(&github, owner, repo, pr).await?))
        }
        _ => Err(format!("Unsupported GitHub action: {name}")),
    }
}

// GitHub caps a comparison's file list at 300 and does not indicate whether it was truncated.
fn compared_files(result: &Value) -> Option<&Vec<Value>> {
    result["files"].as_array().filter(|files| files.len() < 300)
}

/// What the pull request itself does to a file, ignoring where the hunks sit, so that
/// changes merged in from the base branch do not make it look different.
fn own_change(file: &Value) -> (&Value, &Value, String) {
    let change = match file["patch"].as_str() {
        Some(patch) => patch
            .lines()
            .filter(|line| line.starts_with(['+', '-']))
            .collect::<Vec<_>>()
            .join("\n"),
        // Binary and oversized files carry no patch, so fall back to the blob.
        None => text(&file["sha"]).to_owned(),
    };
    (&file["status"], &file["previous_filename"], change)
}

/// The files whose pull request diff differs between the reviewed commit (`before`) and the
/// current head (`now`). `since` is the direct comparison between those two commits, which
/// also carries everything merged in from the base branch.
fn reviewed_files(since: &Value, before: &Value, now: &Value, reviewed: &str) -> Result<Value, String> {
    let (Some(before), Some(now)) = (compared_files(before), compared_files(now)) else {
        return Err("The comparison reached GitHub’s 300-file limit.".into());
    };
    let name = |file: &Value| text(&file["filename"]).to_owned();
    let before: HashMap<String, &Value> = before.iter().map(|file| (name(file), file)).collect();
    let mut changed: HashSet<String> = now
        .iter()
        .filter(|file| before.get(&name(file)).is_none_or(|old| own_change(old) != own_change(file)))
        .map(name)
        .collect();
    let current: HashSet<String> = now.iter().map(name).collect();
    changed.extend(before.keys().filter(|path| !current.contains(*path)).cloned());
    let touched = |file: &&Value| {
        changed.contains(text(&file["filename"])) || changed.contains(text(&file["previous_filename"]))
    };
    let direct = compared_files(since)
        .filter(|_| since["merge_base_commit"]["sha"].as_str() == Some(reviewed));
    // After a rebase, or a merge too large to compare, show each changed file's whole pull
    // request diff. A file the author has since reverted entirely is absent from that diff.
    let files = direct.unwrap_or(now);
    Ok(json!(files.iter().filter(touched).map(file).collect::<Vec<_>>()))
}

pub async fn base_changed_paths(
    account: &Account,
    token: &str,
    pr: &PullRequest,
) -> Result<Vec<String>, String> {
    let github = GitHub::for_account(account, token)?;
    let (owner, repo) = repository(pr)?;
    base_paths(&github, owner, repo, pr).await
}

async fn base_paths(
    github: &GitHub<'_>,
    owner: &str,
    repo: &str,
    pr: &PullRequest,
) -> Result<Vec<String>, String> {
    let compare = format!("{}...{}", pr.updated_sha, pr.base_ref);
    let mut url = github.endpoint(&["repos", owner, repo, "compare", &compare])?;
    // This pages the commits, and the first page carries the full file list GitHub returns.
    url.query_pairs_mut().append_pair("per_page", "1");
    let result = github.rest(Method::GET, url, None).await?;
    Ok(result["files"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|file| {
            [
                file["filename"].as_str(),
                file["previous_filename"].as_str(),
            ]
            .into_iter()
            .flatten()
        })
        .map(str::to_owned)
        .collect())
}

pub async fn failure_excerpts(
    account: &Account,
    token: &str,
    pr: &PullRequest,
    checks: &[Value],
) -> Result<Vec<Value>, String> {
    let github = GitHub::for_account(account, token)?;
    let (owner, repo) = repository(pr)?;
    Ok(check_excerpts(&github, owner, repo, checks).await)
}

const TRIAGED_CHECK_LIMIT: usize = 5;

async fn check_excerpts(
    github: &GitHub<'_>,
    owner: &str,
    repo: &str,
    checks: &[Value],
) -> Vec<Value> {
    let mut pending = stream::FuturesOrdered::new();
    for check in checks.iter().take(TRIAGED_CHECK_LIMIT) {
        pending.push_back(async move {
            // A finished Actions job's log never changes, so its excerpt is read once. Checks
            // without a job read their output, which the app may still edit, so they are not
            // kept.
            let finished = text(&check["completedAt"]);
            let key = positive_id(check, "jobId")
                .ok()
                .filter(|_| !finished.is_empty())
                .map(|job| (github.scope.clone(), format!("{owner}/{repo}"), job, finished.to_owned()));
            if let Some(report) = key.as_ref().and_then(|key| LOG_REPORTS.fresh(key)) {
                return failure_report(check, &report);
            }
            let report = check_log(github, owner, repo, check).await;
            // An unrecognised log can be one GitHub had not finished writing; read it again.
            let keep = report.as_ref().ok().filter(|report| report["category"] != "unknown");
            if let (Some(key), Some(report)) = (key, keep) {
                // Only failure_report's fields are read again; the log tail can be 200 KB.
                let mut kept = report.clone();
                kept.as_object_mut().map(|fields| fields.remove("log"));
                LOG_REPORTS.put(key, kept, Duration::from_secs(86_400));
            }
            let report = report.unwrap_or_else(|error| {
                json!({
                    "category":"unknown", "headline":format!("{} failed — log unavailable", text(&check["name"])),
                    "excerpt":["Could not read the log for this check.", error.as_str()], "stepName":null,
                    "retry":true
                })
            });
            failure_report(check, &report)
        });
    }
    let mut reports: Vec<_> = pending.collect().await;
    reports.extend(checks.iter().skip(TRIAGED_CHECK_LIMIT).map(|check| {
        failure_report(
            check,
            &json!({
                "category":"unknown", "headline":format!("{} failed", text(&check["name"])),
                "excerpt":["Log not analysed — only the first 5 failing checks are triaged.",
                    "Open the check in the browser for the full output."], "stepName":null
            }),
        )
    }));
    sort_failure_reports(&mut reports);
    reports
}

pub(crate) fn failure_report(check: &Value, report: &Value) -> Value {
    json!({
        "checkId": check["id"], "checkName": check["name"], "logUrl": check["url"],
        "category": report["category"], "headline": report["headline"], "excerpt": report["excerpt"],
        "stepName": report["stepName"],
        "retry": report["retry"].as_bool().unwrap_or(false),
    })
}

pub(crate) fn sort_failure_reports(reports: &mut [Value]) {
    let rank = |report: &Value| match text(&report["category"]) {
        "testFailure" | "compileError" | "typeError" | "lintError" => 0,
        "dependency" => 1,
        "timeout" | "infrastructure" => 3,
        _ => 2,
    };
    reports.sort_by(|a, b| {
        rank(a)
            .cmp(&rank(b))
            .then_with(|| text(&a["checkName"]).cmp(text(&b["checkName"])))
    });
}

async fn check_log(
    github: &GitHub<'_>,
    owner: &str,
    repo: &str,
    payload: &Value,
) -> Result<Value, String> {
    let job = positive_id(payload, "jobId").ok();
    let log = if let Some(job) = job {
        let request = github.request(
                Method::GET,
                github.endpoint(&["repos", owner, repo, "actions", "jobs", &job, "logs"])?,
            )?;
        let (mut response, _slot) = github.raw_read("github.actions_log", request, true).await?;
        if response.status().is_redirection() {
            let redirect = response
                .headers()
                .get(header::LOCATION)
                .and_then(|location| location.to_str().ok())
                .and_then(|location| Url::parse(location).ok())
                .filter(|url| {
                    url.scheme() == "https" && url.username().is_empty() && url.password().is_none()
                })
                .ok_or("GitHub returned an invalid log download link")?;
            // GitHub signs the download URL. Sending the API token there would expose it.
            response = client()?
                .get(redirect)
                .send()
                .await
                .map_err(|_| "Could not download the GitHub Actions log")?;
        }
        if !response.status().is_success() {
            return Err(format!(
                "GitHub could not download the job log (HTTP {})",
                response.status()
            ));
        }
        let bytes = response_bytes(&mut response, 32 * 1024 * 1024).await?;
        String::from_utf8_lossy(&bytes).into_owned()
    } else {
        let id = positive_id(payload, "externalId").or_else(|_| positive_id(payload, "checkId"))?;
        let check = github
            .get(&["repos", owner, repo, "check-runs", &id])
            .await?;
        ["title", "summary", "text"]
            .into_iter()
            .map(|key| text(&check["output"][key]))
            .filter(|value| !value.is_empty())
            .collect::<Vec<_>>()
            .join("\n\n")
    };
    // A log can be megabytes, so scan it off the async worker threads.
    let name = text(&payload["name"]).to_owned();
    tokio::task::spawn_blocking(move || crate::check_log::analyze_log(&log, &name))
        .await
        .map_err(|_| "Could not read the GitHub Actions log".to_owned())
}

#[cfg(test)]
mod tests {
    use super::conversation::{review_thread, thread_comments};
    use super::*;
    use std::time::Instant;

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn file_indicators_http_replay() {
        use std::io::{BufRead, BufReader, Write};
        use std::net::{Ipv4Addr, TcpListener};

        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let base = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        listener.set_nonblocking(true).unwrap();
        let server = std::thread::spawn(move || {
            let mut requests = Vec::new();
            let deadline = Instant::now() + Duration::from_secs(8);
            while requests.len() < 6 {
                let mut socket = match listener.accept() {
                    Ok((socket, _)) => socket,
                    Err(error)
                        if error.kind() == std::io::ErrorKind::WouldBlock
                            && Instant::now() < deadline =>
                    {
                        std::thread::sleep(Duration::from_millis(5));
                        continue;
                    }
                    Err(error) => panic!("Could not read fixture request: {error}"),
                };
                // Accepted sockets can inherit nonblocking mode from the listener.
                socket.set_nonblocking(false).unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(4)))
                    .unwrap();
                let mut reader = BufReader::new(&socket);
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                let request = line.trim_end().to_owned();
                loop {
                    line.clear();
                    reader.read_line(&mut line).unwrap();
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                }
                let (status, body) = if request.contains("/compare/") {
                    (
                        200,
                        r#"{"files":[{"filename":"src/current.rs","previous_filename":"src/old.rs"}]}"#,
                    )
                } else if request.contains("/check-runs/2") {
                    (
                        200,
                        r#"{"output":{"text":"src/second.rs:3:1: error: missing token"}}"#,
                    )
                } else if request.contains("/jobs/3/logs") {
                    (403, "Workflow log expired")
                } else {
                    (200, "FAIL src/worker.test.ts\nTests: 1 failed")
                };
                write!(
                    socket,
                    "HTTP/1.1 {status} Fixture\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
                requests.push(request);
            }
            requests.sort();
            requests
        });
        let git = GitHub {
            rest: base.clone(),
            graphql: base.join("graphql").unwrap(),
            token: "fixture",
            authorization: authorization("Bearer fixture").unwrap(),
            // Fixture servers reuse localhost ports; a fresh scope keeps each one's caches apart.
            scope: uuid::Uuid::new_v4().to_string(),
        };
        let pr = PullRequest {
            updated_sha: "branch-head".into(),
            base_ref: "main".into(),
            ..Default::default()
        };
        let candidates = (1..=6)
            .map(|id| {
                if id == 2 {
                    json!({"id":id,"name":"external","externalId":id})
                } else {
                    json!({"id":id,"name":"tests","jobId":id})
                }
            })
            .collect::<Vec<_>>();
        let (paths, reports) = tokio::join!(
            base_paths(&git, "example", "project", &pr),
            check_excerpts(&git, "example", "project", &candidates)
        );
        assert_eq!(paths.unwrap(), ["src/current.rs", "src/old.rs"]);
        assert_eq!(
            reports
                .iter()
                .map(|report| report["checkId"].as_u64().unwrap())
                .collect::<Vec<_>>(),
            [2, 1, 4, 5, 3, 6]
        );
        assert_eq!(
            reports[0]["excerpt"][0],
            "src/second.rs:3:1: error: missing token"
        );
        assert_eq!(reports[0]["category"], "compileError");
        assert_eq!(reports[0]["headline"], "Build error in src/second.rs:3");
        assert_eq!(reports[1]["headline"], "1 test failed · worker");
        assert_eq!(reports[4]["headline"], "tests failed — log unavailable");
        assert_eq!(
            reports[5]["excerpt"][0],
            "Log not analysed — only the first 5 failing checks are triaged."
        );
        assert!(reports.iter().all(|report| report["log"].is_null()));
        assert_eq!(
            server.join().unwrap(),
            [
                "GET /repos/example/project/actions/jobs/1/logs HTTP/1.1",
                "GET /repos/example/project/actions/jobs/3/logs HTTP/1.1",
                "GET /repos/example/project/actions/jobs/4/logs HTTP/1.1",
                "GET /repos/example/project/actions/jobs/5/logs HTTP/1.1",
                "GET /repos/example/project/check-runs/2 HTTP/1.1",
                "GET /repos/example/project/compare/branch-head...main?per_page=1 HTTP/1.1",
            ]
        );
    }

    #[test]
    fn a_batched_path_read_falls_back_for_renames_and_long_lists() {
        let pr = |id: &str, changed_files| PullRequest {
            node_id: id.into(),
            updated_sha: "head".into(),
            base_ref: "main".into(),
            changed_files,
            ..PullRequest::default()
        };
        let node = |id: &str, head: &str, total: u32, files: Value| {
            json!({"id":id,"headRefOid":head,"baseRefName":"main","files":{"totalCount":total,"nodes":files}})
        };
        let added = json!([{"path":"a.sql","changeType":"ADDED"}]);
        let data = json!({"nodes":[
            node("moved", "newer", 1, added.clone()),
            Value::Null,
            node("long", "head", 101, added.clone()),
            node("renamed", "head", 1, json!([{"path":"b.sql","changeType":"RENAMED"}])),
            node("empty", "head", 0, json!([])),
            node("known", "head", 1, added),
        ]});
        assert_eq!(path_list(&data, &pr("moved", 1)), PathList::Moved);
        assert_eq!(path_list(&data, &pr("missing", 1)), PathList::Unavailable);
        assert_eq!(path_list(&data, &pr("long", 101)), PathList::NeedsFiles);
        assert_eq!(path_list(&data, &pr("renamed", 1)), PathList::NeedsFiles);
        assert_eq!(path_list(&data, &pr("empty", 1)), PathList::Unavailable);
        let paths = |file: &str| ChangedPaths { files: vec![(file.into(), None)], complete: true };
        assert_eq!(path_list(&data, &pr("known", 1)), PathList::Known(paths("a.sql")));

        let full = [json!({"path":"b.sql","previousPath":"a.sql"})];
        let listed = paths_of(&full, &pr("renamed", 2));
        assert_eq!(listed.files, [("b.sql".to_owned(), Some("a.sql".to_owned()))]);
        assert!(!listed.complete, "GitHub reports more files than were listed");
    }

    #[test]
    fn throttles_respect_retry_after_and_the_primary_reset() {
        let mut primary = JsonReply {
            status: StatusCode::FORBIDDEN,
            headers: HeaderMap::new(),
            body: Ok(json!({"message":"API rate limit exceeded"})),
        };
        primary
            .headers
            .insert("x-ratelimit-limit", HeaderValue::from_static("5000"));
        primary
            .headers
            .insert("x-ratelimit-remaining", HeaderValue::from_static("0"));
        primary
            .headers
            .insert("x-ratelimit-reset", HeaderValue::from_static("200"));
        let failure = primary.throttled(100).unwrap();
        assert_eq!(failure.retry_at, Some(200));
        assert_eq!(failure.rate_limit.unwrap().remaining, 0);
        assert_eq!(primary.read_retry_delay(), None);

        let mut secondary = JsonReply {
            status: StatusCode::FORBIDDEN,
            headers: HeaderMap::new(),
            body: Ok(json!({"message":"You exceeded a SECONDARY RATE LIMIT"})),
        };
        secondary
            .headers
            .insert("retry-after", HeaderValue::from_static("300"));
        assert_eq!(secondary.read_retry_delay(), None);
        let failure = secondary.throttled(100).unwrap();
        assert_eq!(failure.retry_at, Some(400));
        assert_eq!(failure.rate_limit, None);
        primary
            .headers
            .insert("retry-after", HeaderValue::from_static("300"));
        let failure = primary.throttled(100).unwrap();
        assert_eq!(failure.retry_at, Some(400));
        assert_eq!(failure.rate_limit.unwrap().reset_at, 200);

        primary.status = StatusCode::OK;
        primary.body = Ok(json!({"errors":[{"message":"API rate limit exceeded"}]}));
        primary
            .headers
            .insert("retry-after", HeaderValue::from_static("5"));
        let failure = primary.throttled(100).unwrap();
        assert_eq!(failure.retry_at, Some(200));
        assert_eq!(failure.rate_limit.unwrap().remaining, 0);

        secondary.status = StatusCode::TOO_MANY_REQUESTS;
        secondary
            .headers
            .insert("x-ratelimit-limit", HeaderValue::from_static("5000"));
        let failure = secondary.throttled(100).unwrap();
        assert_eq!(failure.retry_at, Some(400));
        assert_eq!(failure.rate_limit, None);
    }

    #[test]
    fn graphql_secondary_errors_preserve_primary_budget_and_ignore_successful_data() {
        let mut reply = JsonReply {
            status: StatusCode::OK,
            headers: HeaderMap::new(),
            body: Ok(json!({"data":{"partial":true},"errors":[
                {"message":"Something went wrong while executing your query"},
                {"message":"You have exceeded a SECONDARY RATE LIMIT."}
            ]})),
        };
        reply
            .headers
            .insert("x-ratelimit-limit", HeaderValue::from_static("5000"));
        reply
            .headers
            .insert("x-ratelimit-remaining", HeaderValue::from_static("4000"));
        reply
            .headers
            .insert("x-ratelimit-reset", HeaderValue::from_static("900"));
        let failure = reply.throttled(100).unwrap();
        assert_eq!(failure.retry_at, Some(160));
        assert_eq!(failure.rate_limit, None);

        reply.body.as_mut().unwrap()["errors"][1]["type"] = json!("RATE_LIMITED");
        reply.headers.remove("x-ratelimit-remaining");
        assert!(reply.throttled(100).unwrap().rate_limit.is_none());
        reply
            .headers
            .insert("retry-after", HeaderValue::from_static("300"));
        let failure = reply.throttled(100).unwrap();
        assert_eq!(failure.retry_at, Some(400));
        assert_eq!(failure.rate_limit, None);

        reply.body = Ok(json!({"data":{"title":"secondary rate limit"}}));
        assert!(reply.throttled(100).is_none());
    }

    #[test]
    fn classic_scopes_cover_private_repos() {
        assert_eq!(missing_classic_scopes(None), Vec::<&str>::new());
        assert_eq!(missing_classic_scopes(Some(" ")), Vec::<&str>::new());
        assert_eq!(
            missing_classic_scopes(Some("REPO, write:org")),
            Vec::<&str>::new()
        );
        assert_eq!(
            missing_classic_scopes(Some("public_repo,read:org")),
            ["repo"]
        );
        assert_eq!(missing_classic_scopes(Some("repo")), ["read:org"]);
    }

    #[test]
    fn account_verification_401_tells_the_user_to_check_the_token() {
        let unauthorized = || JsonReply {
            status: StatusCode::UNAUTHORIZED,
            headers: HeaderMap::new(),
            body: Ok(json!({"message":"Bad credentials"})),
        };
        assert_eq!(
            check_account_reply(unauthorized(), "fixture-input").unwrap_err(),
            "GitHub rejected the token. Check the token and try again."
        );
        assert_eq!(
            unauthorized().checked("fixture-input").unwrap_err().message,
            "GitHub rejected the credentials. Reconnect the account in Settings."
        );
    }

    fn pending_thread_fixture(id: &str, review: &str) -> Value {
        json!({
            "id":id, "path":"a.rs", "line":4, "diffSide":"LEFT", "startLine":2, "startDiffSide":"LEFT",
            "comments":{"nodes":[{"body":"Same comment","state":"PENDING","pullRequestReview":{"id":review}}]}
        })
    }

    #[test]
    fn pending_thread_readback_needs_one_new_exact_anchor_and_body() {
        let expected = json!({"path":"a.rs","line":4,"side":"LEFT","startLine":2,"startSide":"LEFT","body":"Same comment"});
        let old = pending_thread_fixture("old", "my-review");
        let before = HashSet::from(["old".to_owned()]);
        let mut new = pending_thread_fixture("new", "my-review");
        assert_eq!(
            reconciled_pending_thread("my-review", &before, std::slice::from_ref(&old), &expected),
            None
        );
        assert_eq!(
            reconciled_pending_thread("my-review", &before, std::slice::from_ref(&new), &expected),
            None
        );
        assert_eq!(
            reconciled_pending_thread("my-review", &before, &[old.clone(), new.clone()], &expected),
            Some("new")
        );
        assert_eq!(
            reconciled_pending_thread(
                "my-review",
                &before,
                &[
                    old.clone(),
                    new.clone(),
                    pending_thread_fixture("extra", "my-review")
                ],
                &expected
            ),
            None
        );
        new["diffSide"] = json!("RIGHT");
        assert_eq!(
            reconciled_pending_thread("my-review", &before, &[old.clone(), new.clone()], &expected),
            None
        );
        new["diffSide"] = json!("LEFT");
        new["startLine"] = json!(3);
        assert_eq!(
            reconciled_pending_thread("my-review", &before, &[old.clone(), new.clone()], &expected),
            None
        );
        new["startLine"] = json!(2);
        new["comments"]["nodes"][0]["body"] = json!("Edited");
        assert_eq!(
            reconciled_pending_thread("my-review", &before, &[old.clone(), new], &expected),
            None
        );
        assert_eq!(
            reconciled_pending_thread(
                "my-review",
                &before,
                &[old, pending_thread_fixture("new", "other-review")],
                &expected
            ),
            None
        );
    }

    pub(super) fn replay(
        responses: Vec<(u16, &'static str, String)>,
    ) -> (
        GitHub<'static>,
        std::thread::JoinHandle<Vec<(String, Value)>>,
    ) {
        replay_routed(responses.into_iter().map(|reply| ("", reply)).collect())
    }

    /// `replay` for requests that run concurrently: each request takes the first unused reply
    /// whose key appears in its request line or body. An empty key matches any request.
    pub(super) fn replay_routed(
        responses: Vec<(&'static str, (u16, &'static str, String))>,
    ) -> (
        GitHub<'static>,
        std::thread::JoinHandle<Vec<(String, Value)>>,
    ) {
        use std::io::{BufRead, BufReader, Read, Write};
        use std::net::{Ipv4Addr, TcpListener};
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let address = listener.local_addr().unwrap();
        listener.set_nonblocking(true).unwrap();
        let server = std::thread::spawn(move || {
            let mut requests = Vec::new();
            let mut unused: Vec<_> = responses.into_iter().map(Some).collect();
            for _ in 0..unused.len() {
                let start = Instant::now();
                let mut stream = loop {
                    match listener.accept() {
                        Ok((stream, _)) => break stream,
                        Err(error)
                            if error.kind() == std::io::ErrorKind::WouldBlock
                                && start.elapsed() < Duration::from_secs(5) =>
                        {
                            std::thread::sleep(Duration::from_millis(5));
                        }
                        Err(error) => panic!("missing scripted provider request: {error}"),
                    }
                };
                stream.set_nonblocking(false).unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut request = BufReader::new(&stream);
                let mut line = String::new();
                request.read_line(&mut line).unwrap();
                let mut first_line = line.trim_end().to_owned();
                let mut size = 0;
                loop {
                    line.clear();
                    request.read_line(&mut line).unwrap();
                    if line == "\r\n" || line.is_empty() {
                        break;
                    }
                    if let Some(raw) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                        size = raw.trim().parse().unwrap();
                    }
                    if let Some(raw) = line.to_ascii_lowercase().strip_prefix("if-none-match:") {
                        first_line.push_str(&format!(" [if-none-match {}]", raw.trim()));
                    }
                }
                let mut payload = vec![0; size];
                request.read_exact(&mut payload).unwrap();
                let payload = serde_json::from_slice::<Value>(&payload).unwrap_or_default();
                let request_text = format!("{first_line} {payload}");
                let (_, (status, headers, body)) = unused
                    .iter_mut()
                    .find(|entry| entry.as_ref().is_some_and(|(key, _)| request_text.contains(key)))
                    .and_then(Option::take)
                    .unwrap_or_else(|| panic!("no scripted reply for {first_line}"));
                requests.push((first_line, payload));
                let content_type = if headers.starts_with("Content-Type:") {
                    ""
                } else {
                    "Content-Type: application/json\r\n"
                };
                write!(stream, "HTTP/1.1 {status} Fixture\r\n{content_type}Content-Length: {}\r\nConnection: close\r\n{headers}\r\n{body}", body.len()).unwrap();
            }
            requests
        });
        let base = Url::parse(&format!("http://{address}/")).unwrap();
        merge::forget_pull_fields(&base.join("graphql").unwrap());
        let github = GitHub {
            rest: base.clone(),
            graphql: base.join("graphql").unwrap(),
            token: "fixture",
            authorization: authorization("Bearer fixture").unwrap(),
            // Fixture servers reuse localhost ports; a fresh scope keeps each one's caches apart.
            scope: uuid::Uuid::new_v4().to_string(),
        };
        (github, server)
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn malformed_inbox_response_persists_safe_diagnostics() {
        let directory = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../.build/provider-json-diagnostics")
            .join(format!("fixture-{}", uuid::Uuid::new_v4()));
        provider_diagnostics::init(directory.clone());
        let truncated = "{\n\"private-body-marker\":";
        let html = "<html>private-body-marker</html>";
        let (github, server) = replay(vec![
            (200, "", truncated.into()),
            (
                502,
                "Content-Type: Text/HTML; detail=private-header-marker\r\n\
                 X-GitHub-Request-Id: BEAD:CAFE:FEED:FACE\r\n",
                html.into(),
            ),
            (200, "", json!({"errors": [{"message": "Resource limits for this query exceeded."}]}).to_string()),
        ]);

        let error = github
            .inbox_page(
                "github.inbox.followed",
                "repo:private-search-marker".to_owned(),
                None,
            )
            .await
            .unwrap_err();
        assert_eq!(error.message, "GitHub returned HTTP 502 Bad Gateway");
        assert!(!error.offline);
        assert!(error.retry_at.is_none());
        assert!(github.inbox_page("github.inbox.requested", String::new(), None).await.is_err());
        assert_eq!(server.join().unwrap().len(), 3);

        let log = std::fs::read_to_string(directory.join("provider-json.log")).unwrap();
        assert!(log.contains(
            "operation=github.inbox.requested attempt=1 status=200 content_type=application/json shape=resource_limited"
        ));
        let entries = log
            .lines()
            .filter_map(|line| line.split_once(" operation=github.inbox.followed "))
            .collect::<Vec<_>>();
        assert_eq!(entries.len(), 2);
        for (timestamp, _) in &entries {
            assert!(DateTime::parse_from_rfc3339(timestamp).is_ok());
        }
        assert_eq!(
            entries[0].1,
            format!(
                "attempt=1 status=200 content_type=application/json body_bytes={} \
                 parse_category=Eof line=2 column=22 github_request_id=-",
                truncated.len()
            )
        );
        assert_eq!(
            entries[1].1,
            format!(
                "attempt=2 status=502 content_type=text/html body_bytes={} \
                 parse_category=Syntax line=1 column=1 github_request_id=-",
                html.len()
            )
        );
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn read_queries_retry_empty_and_gateway_replies_once() {
        for first in [
            (200, "", String::new()),
            (200, "", json!({"data": null}).to_string()),
            (503, "", "unavailable".to_owned()),
            (504, "", "timeout".to_owned()),
        ] {
            let ok = json!({"viewer": {"login": "me"}});
            let (github, server) = replay(vec![first, (200, "", json!({"data": ok}).to_string())]);
            let data = github
                .graphql_request("github.test", "query { viewer { login } }", json!({}))
                .await
                .unwrap();
            assert_eq!(data, ok);
            assert_eq!(server.join().unwrap().len(), 2);
        }
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn heavy_row_requests_split_after_resource_errors_and_timeouts() {
        let ids: Vec<String> = (0..4).map(|id| id.to_string()).collect();
        let rows = |ids: &[&str]| {
            let rows: Vec<_> = ids.iter().map(|id| json!({"id": id})).collect();
            (200, "", json!({"data": {"nodes": rows}}).to_string())
        };
        let limited = || (200, "", json!({
            "data": {"nodes": [{"id": "partial"}]},
            "errors": [{"message": "Resource limits for this query exceeded."}]
        }).to_string());
        let timeout = || (504, "", "timeout".to_owned());
        let (github, server) = replay(vec![
            limited(), limited(), rows(&["0"]), rows(&["1"]), rows(&["2", "3"]),
            timeout(), rows(&["0", "1"]), rows(&["2", "3"]),
            // A second timeout ends the attempt.
            timeout(), timeout(),
            // One row cannot split further.
            limited(),
            (200, "", json!({"errors": [{"message": "Denied"}]}).to_string()),
        ]);
        let load = || github.rows_by_id("github.inbox.rows", "query", ids.clone());
        for _ in 0..2 {
            let mut loaded: Vec<_> = load().await.unwrap().0.into_keys().collect();
            loaded.sort();
            assert_eq!(loaded, ids);
        }
        let error = load().await.unwrap_err();
        assert_eq!(error.message, "GitHub returned HTTP 504 Gateway Timeout");
        assert!(error.temporary);
        for temporary in [true, false] {
            let one = github.rows_by_id("github.inbox.rows", "query", ids[..1].to_vec()).await;
            assert_eq!(one.unwrap_err().temporary, temporary);
        }
        let sizes: Vec<_> = server.join().unwrap().iter()
            .map(|(_, payload)| payload["variables"]["ids"].as_array().unwrap().len())
            .collect();
        assert_eq!(sizes, [4, 2, 1, 1, 2, 4, 2, 2, 4, 2, 1, 1]);
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn rows_load_once_across_searches_and_later_loads_reuse_them() {
        let row = |id: &str, state: &str| json!({"id": id, "mergeStateStatus": state, "title": id});
        let probe = |id: &str, state: &str| json!({"id": id, "mergeStateStatus": state});
        let reply = |rows: Vec<Value>| (200, "", json!({"data": {"nodes": rows}}).to_string());
        let (github, server) = replay(vec![
            reply(vec![row("a", "CLEAN"), row("b", "CLEAN"), row("c", "CLEAN")]),
            reply(vec![probe("a", "CLEAN"), probe("b", "CLEAN"), probe("c", "CLEAN")]),
            reply(vec![probe("a", "CLEAN"), probe("b", "BLOCKED"), probe("c", "CLEAN")]),
            reply(vec![row("b", "BLOCKED")]),
            reply(vec![row("a", "CLEAN"), row("b", "BLOCKED"), row("c", "CLEAN")]),
            reply(vec![row("c", "CLEAN")]),
        ]);
        let page = |ids: &[&str]| {
            let ids: Vec<_> = ids.iter().map(|id| json!({"id": id})).collect();
            json!({"search": {"nodes": ids}})
        };
        let mut counts = Vec::new();
        let touched = InboxLoad::Only(HashSet::from(["c".to_owned()]));
        for load in [InboxLoad::Full, InboxLoad::Changed, InboxLoad::Changed, InboxLoad::Full, touched] {
            if matches!(load, InboxLoad::Only(_)) {
                ROWS.remove(&(github.scope.clone(), "c".to_owned()));
            }
            let (mut first, mut second) = (page(&["a", "b"]), page(&["b", "c"]));
            let mut empty = Value::Null;
            counts.push(github.load_rows("rows", &mut [&mut first, &mut second, &mut empty], &load).await.unwrap().0);
            assert_eq!(first["search"]["nodes"][1], second["search"]["nodes"][0]);
            assert_eq!(second["search"]["nodes"][1]["title"], "c");
            let expected = if counts.len() < 3 { "CLEAN" } else { "BLOCKED" };
            assert_eq!(first["search"]["nodes"][1]["mergeStateStatus"], expected);
        }
        assert_eq!(counts, [3, 0, 1, 3, 1]);
        let sent: Vec<_> = server.join().unwrap().into_iter().map(|(_, payload)| payload["variables"]["ids"].clone()).collect();
        assert_eq!(sent[0], json!(["a", "b", "c"]));
        assert_eq!(sent[3], json!(["b"]));
        assert_eq!(sent[5], json!(["c"]), "no probe for the rows an action left alone");
    }

    #[test]
    fn a_probe_matches_its_row_until_something_it_sees_changes() {
        let node = |state: &str| json!({
            "id": "a", "updatedAt": "2026-12-11T10:00:00Z", "headRefOid": "abc",
            "mergeable": "MERGEABLE", "mergeStateStatus": "CLEAN", "reviewDecision": null,
            "isDraft": false, "state": "OPEN",
            "commits": {"nodes": [{"commit": {"statusCheckRollup": {"state": state}}}]}
        });
        let mut row = node("PENDING");
        row["title"] = json!("t");
        row["commits"]["nodes"][0]["commit"]["oid"] = json!("abc");
        assert!(row_unchanged(&row, &node("PENDING")));
        assert!(!row_unchanged(&row, &node("FAILURE")));
        for field in ["updatedAt", "headRefOid", "mergeable", "mergeStateStatus", "reviewDecision", "isDraft", "state"] {
            assert!(query!("inboxProbe").contains(field) && query!("inboxRows").contains(field));
            let mut probe = node("PENDING");
            probe[field] = json!("changed");
            assert!(!row_unchanged(&row, &probe), "{field}");
        }
    }

    #[test]
    fn a_search_baseline_ignores_order_and_notices_other_rows() {
        let page = |total: u64, ids: &[&str]| {
            let rows: Vec<_> = ids.iter().map(|id| json!({"id": id})).collect();
            search_baseline(REQUESTED, &json!({"search": {"issueCount": total, "nodes": rows}}))
        };
        assert_eq!(page(2, &["a", "b"]), page(2, &["b", "a"]));
        assert_ne!(page(2, &["a", "b"]), page(2, &["a", "c"]));
        assert_ne!(page(2, &["a", "b"]), page(3, &["a", "b"]));
    }

    #[test]
    fn repeated_provider_errors_are_shown_once() {
        let message = "Resource limits for this query exceeded.";
        let response = json!({"errors": [
            {"message": message}, {"message": message}, {"message": message}
        ]});
        assert_eq!(
            provider_error(StatusCode::OK, &response, "fixture"),
            message
        );
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn provider_http_replay() {
        let (mut github, server) = replay({
            let ok = |data: Value| (200, "", json!({"data":data}).to_string());
            let rejected =
                || {
                    (200, "", json!({
                "errors":[{"message":"Can only have one pending review per pull request"}]
            }).to_string())
                };
            let pending = |id: &str| {
                ok(
                    json!({"viewer":{"login":"reviewer"},"node":{"reviews":{"nodes":[{
                        "author":{"login":"reviewer"},"id":id,"commit":{"oid":"fixture-head"}
                    }]}}}),
                )
            };
            let page = |id: &str, threads: Vec<Value>, count: usize, cursor: Option<&str>| {
                ok(json!({
                    "review":{"id":id,"state":"PENDING","commit":{"oid":"fixture-head"}},
                    "pull":{"headRefOid":"fixture-head","baseRefName":"fixture-base","reviewThreads":{
                        "nodes":threads,"totalCount":count,"pageInfo":{"hasNextPage":cursor.is_some(),"endCursor":cursor}
                    }}
                }))
            };
            let known = pending_thread_fixture("preexisting", "fallback");
            let other = pending_thread_fixture("other-review-thread", "other-review");
            let a = pending_thread_fixture("first-new", "fallback");
            let b = pending_thread_fixture("second-new", "fallback");
            let unconfirmed = pending_thread_fixture("same-before-and-after", "unconfirmed");
            vec![
                (502, "", "bad gateway".to_owned()),
                (200, "", r#"{"data":{"ok":true}}"#.to_owned()),
                (502, "", "bad gateway".to_owned()),
                (
                    429,
                    "X-RateLimit-Limit: 5000\r\nX-RateLimit-Remaining: 0\r\nRetry-After: 5\r\n",
                    r#"{"message":"rate limited"}"#.to_owned(),
                ),
                (
                    200,
                    "",
                    r#"{"data":{"partial":true},"errors":[{"message":"No access"}]}"#.to_owned(),
                ),
                (
                    200,
                    "Link: </files?page=2>; rel=\"next\"\r\n",
                    json!(vec!["first"; 100]).to_string(),
                ),
                (
                    200,
                    "Link: </files?page=3>; rel=\"next\"\r\n",
                    json!(vec!["second"; 100]).to_string(),
                ),
                (
                    200,
                    "Link: </files?page=4>; rel=\"next\"\r\n",
                    json!([vec!["third"; 100], vec!["overflow"]].concat()).to_string(),
                ),
                (
                    200,
                    "Link: <https://outside.example.test/files>; rel=\"next\"\r\n",
                    json!(["only"]).to_string(),
                ),
                rejected(),
                rejected(),
                pending("pending"),
                page("pending", vec![], 0, None),
                ok(json!({"addPullRequestReviewThread":{"thread":{"id":"range"}}})),
                ok(json!({"addPullRequestReviewThread":{"thread":{"id":"single"}}})),
                ok(
                    json!({"submitPullRequestReview":{"pullRequestReview":{"id":"pending","state":"CHANGES_REQUESTED"}}}),
                ),
                rejected(),
                pending("pending-approval"),
                (502, "", "the submit reply was lost".into()),
                ok(json!({"node":{"id":"pending-approval","state":"APPROVED","body":""}})),
                rejected(),
                pending("fallback"),
                page("fallback", vec![known.clone()], 2, Some("next-page")),
                page("fallback", vec![other.clone()], 2, None),
                (502, "", "lost first thread".into()),
                page(
                    "fallback",
                    vec![known.clone(), other.clone(), a.clone()],
                    3,
                    None,
                ),
                (
                    200,
                    "",
                    json!({"data":{"addPullRequestReviewThread":null}}).to_string(),
                ),
                page("fallback", vec![known, other, a, b], 4, None),
                ok(
                    json!({"submitPullRequestReview":{"pullRequestReview":{"id":"fallback","state":"COMMENTED"}}}),
                ),
                rejected(),
                pending("unconfirmed"),
                page("unconfirmed", vec![unconfirmed.clone()], 1, None),
                (502, "", "could not confirm the thread".into()),
                page("unconfirmed", vec![unconfirmed], 1, None),
                rejected(),
                pending("partial"),
                page(
                    "partial",
                    vec![pending_thread_fixture("older", "partial")],
                    1,
                    None,
                ),
                (502, "", "thread outcome is unclear".into()),
                page(
                    "partial",
                    vec![
                        pending_thread_fixture("older", "partial"),
                        pending_thread_fixture("new", "partial"),
                    ],
                    3,
                    None,
                ),
                rejected(),
                pending("retargeted"),
                ok(
                    json!({"review":{"id":"retargeted","state":"PENDING","commit":{"oid":"fixture-head"}},
                    "pull":{"headRefOid":"fixture-head","baseRefName":"different-base"}}),
                ),
                ok(
                    json!({"addPullRequestReview":{"pullRequestReview":{"id":"approved-with-lines","state":"APPROVED"}}}),
                ),
                ok(
                    json!({"addPullRequestReview":{"pullRequestReview":{"id":"changes-with-lines","state":"CHANGES_REQUESTED"}}}),
                ),
                (
                    200,
                    "X-RateLimit-Limit: 5000\r\nX-RateLimit-Remaining: 4800\r\nRetry-After: 300\r\n",
                    r#"{"errors":[{"message":"Something went wrong while executing your query"},{"type":"RATE_LIMITED","message":"You have exceeded a secondary rate limit."}]}"#.to_owned(),
                ),
            ]
        });
        assert_eq!(
            github
                .graphql("query Replay { ok }", json!({}))
                .await
                .unwrap(),
            json!({"ok":true})
        );
        assert!(github
            .graphql("mutation Review { submit }", json!({}))
            .await
            .is_err());
        let epoch = crate::model::now();
        let failure = github
            .graphql_request("github.graphql", "query Throttle { ok }", json!({}))
            .await
            .unwrap_err();
        assert!(failure.retry_at.unwrap() >= epoch + 5);
        assert_eq!(failure.rate_limit.unwrap().remaining, 0);
        assert!(github.graphql_request("github.graphql", "query BlockedLocally { ok }", json!({}))
            .await.unwrap_err().retry_at.is_some());
        // The rest of this replay tests unrelated replies using a different account.
        github.scope.push_str("-other-account");
        assert_eq!(
            github
                .graphql("query Partial { ok }", json!({}))
                .await
                .unwrap_err(),
            "No access"
        );

        let files = github
            .pages(
                Paging::Fresh,
                "github.pull_files",
                github.rest.join("files").unwrap(),
                usize::MAX,
                FILE_CAP,
            )
            .await
            .unwrap();
        assert_eq!(files.len(), 300);
        assert_eq!(files[299], "third");
        let files = github
            .pages(
                Paging::Fresh,
                "github.pull_files",
                github.rest.join("foreign").unwrap(),
                usize::MAX,
                FILE_CAP,
            )
            .await
            .unwrap();
        assert_eq!(files, ["only"]);
        let pr = PullRequest {
            node_id: "fixture-pr".into(),
            updated_sha: "fixture-head".into(),
            base_ref: "fixture-base".into(),
            ..PullRequest::default()
        };
        let inline = json!({"path":"a.rs","line":9,"side":"RIGHT","body":"Inline"});
        let rejected = github
            .review(&pr, "COMMENT", &inline, true)
            .await
            .unwrap_err();
        assert!(rejected.contains("before adding a standalone inline comment"));
        let submitted = github.review(&pr, "REQUEST_CHANGES", &json!({"body":"Review summary",
            "comments":[{"path":"a.rs","startLine":2,"line":4,"side":"LEFT","body":"Range"}, inline]}), false).await.unwrap();
        assert_eq!(
            submitted["submitPullRequestReview"]["pullRequestReview"]["state"],
            "CHANGES_REQUESTED"
        );
        let recovered = github
            .review(&pr, "APPROVE", &json!({}), false)
            .await
            .unwrap();
        assert_eq!(
            recovered["submitPullRequestReview"]["pullRequestReview"]["id"],
            "pending-approval"
        );
        let duplicate =
            json!({"path":"a.rs","line":4,"side":"LEFT","startLine":2,"body":"Same comment"});
        let recovered = github
            .review(
                &pr,
                "COMMENT",
                &json!({"comments":[duplicate.clone(), duplicate.clone()]}),
                false,
            )
            .await
            .unwrap();
        assert_eq!(
            recovered["submitPullRequestReview"]["pullRequestReview"]["id"],
            "fallback"
        );
        let uncertain = github
            .review(&pr, "COMMENT", &json!({"comments":[duplicate]}), false)
            .await
            .unwrap_err();
        assert!(uncertain.contains("Check your pending review on GitHub before retrying"));
        for reason in [
            "Check your pending review on GitHub before retrying",
            REVISION_CHANGED,
        ] {
            let error = github
                .review(
                    &pr,
                    "COMMENT",
                    &json!({"comments":[{
                        "path":"a.rs","line":4,"side":"LEFT","startLine":2,"body":"Same comment"
                    }]}),
                    false,
                )
                .await
                .unwrap_err();
            assert!(error.contains(reason), "{error}");
        }
        assert_eq!(
            github
                .review(&pr, "REQUEST_CHANGES", &json!({"body":"  "}), false)
                .await
                .unwrap_err(),
            "Add a summary or an inline comment to request changes."
        );
        let comments = json!([
            {"path":"a.rs","line":4,"side":"LEFT","startLine":2,"body":"Range"},
            {"path":"a.rs","line":9,"side":"RIGHT","body":"Inline"}
        ]);
        for (event, body, review_id) in [
            ("APPROVE", "Approved with notes", "approved-with-lines"),
            ("REQUEST_CHANGES", "", "changes-with-lines"),
        ] {
            let review = github
                .review(&pr, event, &json!({"body":body,"comments":comments}), false)
                .await
                .unwrap();
            assert_eq!(
                review["addPullRequestReview"]["pullRequestReview"]["id"],
                review_id
            );
        }
        let before_request = chrono::Utc::now();
        let failure = tokio::time::timeout(
            Duration::from_secs(3),
            github.viewer_teams(&Account::default()),
        )
        .await
        .expect("the account scheduler owns the cooldown")
        .unwrap_err();
        let retry_at = DateTime::from_timestamp(failure.retry_at.unwrap(), 0).unwrap();
        assert!(retry_at >= before_request + Duration::from_secs(300));
        assert!(retry_at < chrono::Utc::now() + Duration::from_secs(301));
        assert_eq!(failure.rate_limit, None);
        let requests = server.join().unwrap();
        let (teams, requests) = requests.split_last().unwrap();
        assert_eq!(teams.1["query"], query!("teams"));
        assert_eq!(requests[0], requests[1]);
        assert_eq!(
            requests
                .iter()
                .filter(|(_, body)| body["query"] == "mutation Review { submit }")
                .count(),
            1
        );
        assert_eq!(requests[5].0, "GET /files?per_page=100 HTTP/1.1");
        assert_eq!(requests[6].0, "GET /files?page=2 HTTP/1.1");
        assert_eq!(requests[7].0, "GET /files?page=3 HTTP/1.1");
        assert_eq!(requests[8].0, "GET /foreign?per_page=100 HTTP/1.1");
        assert_eq!(requests[9].1["variables"]["commitOID"], "fixture-head");
        assert_eq!(requests[10].1["variables"]["commitOID"], "fixture-head");
        let calls: Vec<_> = requests[9..]
            .iter()
            .map(|(_, payload)| {
                payload["query"]
                    .as_str()
                    .unwrap()
                    .split_whitespace()
                    .nth(1)
                    .unwrap()
                    .split('(')
                    .next()
                    .unwrap()
            })
            .collect();
        assert_eq!(
            calls,
            [
                "AddReview",
                "AddReview",
                "PendingReview",
                "PendingReviewThreads",
                "AddReviewThread",
                "AddReviewThread",
                "SubmitReview",
                "AddReview",
                "PendingReview",
                "SubmitReview",
                "SubmittedReview",
                "AddReview",
                "PendingReview",
                "PendingReviewThreads",
                "PendingReviewThreads",
                "AddReviewThread",
                "PendingReviewThreads",
                "AddReviewThread",
                "PendingReviewThreads",
                "SubmitReview",
                "AddReview",
                "PendingReview",
                "PendingReviewThreads",
                "AddReviewThread",
                "PendingReviewThreads",
                "AddReview",
                "PendingReview",
                "PendingReviewThreads",
                "AddReviewThread",
                "PendingReviewThreads",
                "AddReview",
                "PendingReview",
                "PendingReviewThreads",
                "AddReview",
                "AddReview",
            ]
        );
        assert_eq!(
            requests[13].1["variables"],
            json!({"reviewId":"pending","path":"a.rs","startLine":2,"line":4,"startSide":"LEFT","side":"LEFT","body":"Range"})
        );
        assert_eq!(
            requests[14].1["variables"],
            json!({"reviewId":"pending","path":"a.rs","line":9,"side":"RIGHT","body":"Inline"})
        );
        assert_eq!(
            requests[15].1["variables"],
            json!({"reviewId":"pending","event":"REQUEST_CHANGES","body":"Review summary"})
        );
        assert_eq!(
            requests[22].1["variables"],
            json!({"pullRequestId":"fixture-pr","reviewId":"fallback","after":null})
        );
        assert_eq!(requests[23].1["variables"]["after"], "next-page");
        assert_eq!(requests[24].1["variables"], requests[26].1["variables"]);
        assert_eq!(
            requests[24].1["variables"],
            json!({"reviewId":"fallback","path":"a.rs","startLine":2,"line":4,"startSide":"LEFT","side":"LEFT","body":"Same comment"})
        );
        assert_eq!(
            requests[28].1["variables"],
            json!({"reviewId":"fallback","event":"COMMENT"})
        );
        let threads = json!([
            {"path":"a.rs","line":4,"side":"LEFT","startLine":2,"startSide":"LEFT","body":"Range"},
            {"path":"a.rs","line":9,"side":"RIGHT","body":"Inline"}
        ]);
        for ((_, request), (event, body)) in requests[requests.len() - 2..]
            .iter()
            .zip([("APPROVE", "Approved with notes"), ("REQUEST_CHANGES", "")])
        {
            assert_eq!(
                request["variables"],
                json!({"pullRequestId":"fixture-pr","commitOID":"fixture-head",
                    "event":event,"body":body,"threads":threads})
            );
        }
    }

    #[test]
    fn maps_assignees_reviewers_and_latest_review_activity_for_filtering() {
        let account = Account {
            id: "host-one".into(),
            host: "github.com".into(),
            ..Account::default()
        };
        let node = json!({
            "id":"pr-1","createdAt":"2026-10-01T09:00:00Z","updatedAt":"2026-10-02T09:00:00Z",
            "author":{"login":"Somebody"},"assignees":{"nodes":[{"login":"Ada"}]},
            "reviewRequests":{"nodes":[{"requestedReviewer":{"login":"Sam"}},
                {"requestedReviewer":{"slug":"developers"}}]},
            "reviews":{"nodes":[{"submittedAt":"2026-10-04T13:00:00Z","state":"COMMENTED"}]},
            "commits":{"nodes":[{"commit":{"committedDate":"2026-10-03T09:00:00Z"}}]}
        });
        let pr = map_pull_request(
            &node,
            &account,
            "octocat",
            false,
            false,
            None,
            &HashMap::new(),
        );
        assert_eq!(pr.involved_logins, ["Ada", "Sam", "developers"]);
        assert_eq!(
            pr.last_activity_at,
            Some(time(&json!("2026-10-04T13:00:00Z")))
        );
        assert_eq!(pr.updated, time(&json!("2026-10-03T09:00:00Z")));
    }

    #[test]
    fn selected_checks_preserve_distinct_runs_and_pr_state_for_exact_head() {
        let pr = PullRequest {
            updated_sha: "selected-head".into(),
            ..PullRequest::default()
        };
        let mut response = json!({"node":{"state":"OPEN","commits":{"nodes":[{"commit":{
            "oid":"selected-head","statusCheckRollup":{"state":"FAILURE","contexts":{
                "totalCount":2,"nodes":[
                  {"id":"a","name":"build","conclusion":"FAILURE","startedAt":"2026-11-20T10:00:00Z"},
                  {"id":"b","name":"build","conclusion":"SUCCESS","startedAt":"2026-11-20T11:00:00Z"}
                ]
            }}
        }}]}}});
        let selected = selected_checks(&response, &pr, "github.com").unwrap();
        assert!(selected.head_matches);
        assert_eq!(selected.state.as_deref(), Some("open"));
        assert_eq!(selected.count, Some(2));
        assert_eq!(selected.rollup, "failure");
        assert_eq!(selected.runs[0]["id"], "a");
        assert_eq!(selected.runs[1]["id"], "b");
        response["node"]["commits"]["nodes"][0]["commit"]["statusCheckRollup"]["contexts"]
            ["totalCount"] = json!(3);
        assert_eq!(
            selected_checks(&response, &pr, "github.com")
                .unwrap()
                .rollup,
            "failure"
        );
        response["node"]["commits"]["nodes"][0]["commit"]["oid"] = json!("other-head");
        response["node"]["state"] = json!("MERGED");
        let moved = selected_checks(&response, &pr, "github.com").unwrap();
        assert!(!moved.head_matches);
        assert_eq!(moved.state.as_deref(), Some("merged"));
        assert!(moved.runs.is_empty());
    }

    #[test]
    fn inline_review_variables_preserve_the_range_side_and_omit_single_line_start() {
        for side in ["LEFT", "RIGHT"] {
            let mut input = json!({"path":"a.rs", "line":8, "side":side, "body":"Comment"});
            assert_eq!(review_thread(&input).unwrap(), input);
            input["startLine"] = json!(5);
            let thread = review_thread(&input).unwrap();
            assert_eq!(thread["startLine"], 5);
            assert_eq!(thread["startSide"], side);
            assert_eq!(thread["side"], side);
            input["startLine"] = json!(8);
            assert!(review_thread(&input).unwrap().get("startLine").is_none());
        }
    }

    #[test]
    fn file_response_must_match_both_head_and_base() {
        let pr = PullRequest {
            updated_sha: "first-head".into(),
            base_ref: "main".into(),
            ..PullRequest::default()
        };
        assert!(verify_revision(&json!("first-head"), &json!("main"), &pr).is_ok());
        assert!(verify_revision(&json!("second-head"), &json!("main"), &pr).is_err());
        assert!(verify_revision(&json!("first-head"), &json!("release"), &pr).is_err());
        assert!(verify_revision(&Value::Null, &json!("main"), &pr).is_err());
    }

    fn rest_labels(data: Value) -> Vec<RestLabel> {
        serde_json::from_value(data).unwrap()
    }

    #[test]
    fn label_choices_keep_applied_archived_labels_and_deduplicate_by_node_id() {
        let available = rest_labels(json!([
            {"node_id":"L1","name":"old spelling","color":"123456"},
            {"node_id":"L2","name":"ready","color":"abcdef","archived_at":null},
            {"node_id":"L2","name":"duplicate","color":"000000"},
            {"node_id":"L3","name":"archived","color":"123456","archived_at":"2026-01-01"}
        ]));
        let applied = rest_labels(json!([
            {"node_id":"L1","name":"needs/review","color":"123456"},
            {"node_id":"L4","name":"archived but in use","color":"abcdef","archived_at":"2026-01-01"}
        ]));
        let choices = merge_label_choices(available, applied);
        assert_eq!(
            json!(choices),
            json!([
                {"id":"L1","name":"needs/review","color":"123456","applied":true},
                {"id":"L4","name":"archived but in use","color":"abcdef","applied":true},
                {"id":"L2","name":"ready","color":"abcdef","applied":false}
            ])
        );
    }

    #[test]
    fn lost_create_or_apply_response_requires_confirmed_membership() {
        let choice = |applied| LabelChoice {
            id: "L1".to_owned(),
            name: "Needs/review".to_owned(),
            color: "ededed".to_owned(),
            applied,
        };
        let response_error = "Could not connect to GitHub";
        let lost = || Err(response_error.to_owned());
        let recovered =
            verified_label_creation("NEEDS/REVIEW", lost(), Ok(vec![choice(true)])).unwrap();
        assert_eq!(recovered, [choice(true)]);

        let unused =
            verified_label_creation("needs/review", lost(), Ok(vec![choice(false)])).unwrap_err();
        assert!(unused.contains("Select it to retry applying it."));
        assert_eq!(
            verified_label_creation("needs/review", lost(), Ok(vec![])),
            Err(response_error.to_owned())
        );
        assert_eq!(
            verified_label_creation("needs/review", lost(), Err("Read failed".into())),
            Err(response_error.to_owned())
        );
        assert_eq!(
            verified_label_creation("needs/review", Ok(()), Err("Read failed".into())),
            Err("Read failed".into())
        );
    }

    #[test]
    fn inbox_and_detail_queries_report_when_applied_labels_need_pagination() {
        assert!(query!("inboxRows").contains("labels(first: 20) { totalCount"));
        assert!(query!("detail").contains("labels(first: 20, after: $cursor)"));
        assert!(has_more_nodes(&json!({"totalCount":21}), 20));
        assert!(!has_more_nodes(&json!({"totalCount":20}), 20));
        assert!(!has_more_nodes(&json!({}), 20));
    }

    #[test]
    fn stale_reviews_use_the_latest_human_verdict_and_skip_existing_requests() {
        let pruned = "2026-08-18T10:00:00Z";
        let old = "2026-08-18T09:00:00Z";
        let head = time(&json!("2026-08-18T09:30:00Z"));
        let review = |login: &str, state: &str, submitted_at: &str, kind: &str| {
            json!({
                "author":{"login":login,"__typename":kind},"state":state,"submittedAt":submitted_at
            })
        };
        let reviews = vec![
            review("dana", "DISMISSED", old, "User"),
            review("lee", "CHANGES_REQUESTED", old, "User"),
            review("kim", "CHANGES_REQUESTED", pruned, "User"),
            review("sam", "DISMISSED", old, "User"),
            review("sam", "APPROVED", pruned, "User"),
            review("priya", "DISMISSED", old, "User"),
            review("viewer", "DISMISSED", old, "User"),
            review("robot", "DISMISSED", old, "Bot"),
        ];
        let requests = vec![json!({"requestedReviewer":{"login":"priya"}})];
        assert_eq!(
            stale_reviewer_logins(&reviews, &requests, "viewer", head),
            ["dana", "lee"]
        );
    }

    #[test]
    fn github_dot_com_paths_and_credentials_are_scoped_to_the_api_origin() {
        assert!(GitHub::new("git.example.test:8443", "fixture-token").is_err());
        assert!(GitHub::new("github.com:8443", "fixture-token").is_err());
        assert!(GitHub::new("example.ghe.com", "fixture-token").is_err());
        let github = GitHub::new("github.com", "fixture-token").unwrap();
        let api = github
            .endpoint(&["repos", "owner", "repo", "contents", "a #b"])
            .unwrap();
        assert_eq!(
            api.as_str(),
            "https://api.github.com/repos/owner/repo/contents/a%20%23b"
        );
        assert!(github
            .request(
                Method::GET,
                Url::parse("https://elsewhere.example.test/").unwrap()
            )
            .is_err());
        assert!(github.endpoint(&["repos", ".."]).is_err());
        assert!(github.request(Method::GET, Url::parse("https://github.com/").unwrap()).is_err());
        assert!(GitHub::new("http://git.example.test", "fixture-token").is_err());
        assert!(GitHub::new("https://me:password@git.example.test", "fixture-token").is_err());
        assert_eq!(
            GitHub::new("github.com", "fixture-token")
                .unwrap()
                .graphql
                .as_str(),
            "https://api.github.com/graphql"
        );
    }

    #[test]
    fn review_clock_tracks_the_latest_request_for_each_current_reviewer() {
        let mut node = json!({
            "createdAt":"2025-01-01T00:00:00Z",
            "reviewRequests":{"nodes":[
                {"requestedReviewer":{"id":"a","login":"viewer"}},
                {"requestedReviewer":{"id":"b","databaseId":7}}]},
            "reviewTiming":{"nodes":[
                {"requestedReviewer":{"id":"a"},"createdAt":"2025-01-02T00:00:00Z"},
                {"requestedReviewer":{"id":"a"},"createdAt":"2025-01-08T00:00:00Z"},
                {"requestedReviewer":{"id":"b"},"createdAt":"2025-01-09T00:00:00Z"}]}
        });
        let teams = HashMap::from([(7, HashSet::new())]);
        let clock =
            |node: &Value, direct, team| review_request_time(node, "viewer", direct, team, &teams);
        let events = nodes(&node["reviewTiming"]);
        assert_eq!(clock(&node, true, false), time(&events[1]["createdAt"]));
        assert_eq!(clock(&node, false, true), time(&events[2]["createdAt"]));
        assert_eq!(clock(&node, false, false), time(&events[1]["createdAt"]));
        node["reviewTiming"]["nodes"] = json!([{
            "__typename":"ReadyForReviewEvent","createdAt":"2025-01-10T00:00:00Z"
        }]);
        assert_eq!(
            clock(&node, true, false),
            time(&node["reviewTiming"]["nodes"][0]["createdAt"])
        );
        node["reviewTiming"] = Value::Null;
        assert_eq!(clock(&node, true, false), time(&node["createdAt"]));
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn outstanding_review_clock_spans_reviewer_and_timeline_pages() {
        let page = |connection: Value| (200, "", json!({"data":{"node":connection}}).to_string());
        let (github, server) = replay(vec![
            page(json!({"reviewRequests":{
                "pageInfo":{"hasNextPage":false},
                "nodes":[{"requestedReviewer":{"id":"a","login":"first"}}]
            }})),
            page(json!({"reviewTiming":{
                "pageInfo":{"hasPreviousPage":true,"startCursor":"older"},
                "nodes":[{"requestedReviewer":{"id":"b"},"createdAt":"2025-01-03T00:00:00Z"}]
            }})),
            page(json!({"reviewTiming":{
                "pageInfo":{"hasPreviousPage":true,"startCursor":"unneeded"},
                "nodes":[{"requestedReviewer":{"id":"a"},"createdAt":"2025-01-02T00:00:00Z"}]
            }})),
        ]);
        let pr = json!({"id":"pr", "createdAt":"2025-01-01T00:00:00Z",
            "reviewRequests":{"pageInfo":{"hasNextPage":true,"endCursor":"more-reviewers"},
                "nodes":[{"requestedReviewer":{"id":"b","login":"second"}}]},
            "reviewTiming":{"pageInfo":{"hasPreviousPage":true,"startCursor":"previous"},
                "nodes":[{"requestedReviewer":{"id":"b"},"createdAt":"2025-01-09T00:00:00Z"}]}
        });
        let complete = github.complete_review_timing(&pr).await.unwrap();
        let clock =
            |viewer, direct| review_request_time(&complete, viewer, direct, false, &HashMap::new());
        assert_eq!(clock("owner", false), time(&json!("2025-01-02T00:00:00Z")));
        assert_eq!(clock("second", true), time(&json!("2025-01-09T00:00:00Z")));
        let calls = server.join().unwrap();
        let cursors: Vec<_> = calls
            .iter()
            .map(|(_, body)| text(&body["variables"]["cursor"]))
            .collect();
        assert_eq!(cursors, ["more-reviewers", "previous", "older"]);
    }

    #[test]
    fn reviewed_comparison_keeps_only_files_whose_pull_request_diff_changed() {
        let file = |name: &str, patch: &str| json!({"filename":name, "status":"modified", "patch":patch});
        let paths = |value: Value| -> Vec<String> {
            value.as_array().unwrap().iter().map(|file| text(&file["path"]).to_owned()).collect()
        };
        // The author edited mine.rs, left steady.rs alone, and reverted gone.rs.
        // A merge of the base branch moved steady.rs's hunk and brought in base.rs.
        let before = json!({"files":[
            file("mine.rs", "@@ -1 +1 @@\n-a\n+b"),
            file("steady.rs", "@@ -1 +1 @@ fn old()\n-a\n+b"),
            file("gone.rs", "@@ -1 +1 @@\n-a\n+b"),
        ]});
        let now = json!({"files":[
            file("mine.rs", "@@ -1 +1 @@\n-a\n+c"),
            file("steady.rs", "@@ -9 +9 @@ fn new()\n context\n-a\n+b"),
            file("added.rs", "@@ -0,0 +1 @@\n+a"),
        ]});
        let mut since = json!({"merge_base_commit":{"sha":"reviewed"}, "files":[
            file("mine.rs", "since"), file("steady.rs", "since"), file("gone.rs", "since"),
            file("added.rs", "since"), file("base.rs", "since"),
        ]});
        let result = reviewed_files(&since, &before, &now, "reviewed").unwrap();
        assert_eq!(result[0]["patch"], "since");
        assert_eq!(paths(result), ["mine.rs", "gone.rs", "added.rs"]);

        // After a rebase the direct comparison is useless, so the pull request diff stands in.
        let rebased = reviewed_files(&since, &before, &now, "old-history").unwrap();
        assert_eq!(rebased[0]["patch"], "@@ -1 +1 @@\n-a\n+c");
        assert_eq!(paths(rebased), ["mine.rs", "added.rs"]);
        since["files"] = json!(vec![Value::Null; 300]);
        assert_eq!(paths(reviewed_files(&since, &before, &now, "reviewed").unwrap()), ["mine.rs", "added.rs"]);

        // Binary files compare by blob.
        let blob = |sha: &str| json!({"files":[{"filename":"logo.png", "status":"modified", "sha":sha}]});
        assert_eq!(reviewed_files(&since, &blob("one"), &blob("one"), "reviewed").unwrap(), json!([]));
        assert_eq!(paths(reviewed_files(&since, &blob("one"), &blob("two"), "reviewed").unwrap()), ["logo.png"]);

        assert!(reviewed_files(&since, &before, &json!({"files":vec![Value::Null; 300]}), "reviewed").is_err());
    }

    #[test]
    fn next_page_stays_on_authenticated_origin() {
        let base = Url::parse("https://api.github.com/repos/o/r/pulls/1/files").unwrap();
        assert!(next_page(r#"<http://api.github.com/p2>; rel="next""#, &base).is_none());
        assert!(next_page(r#"<https://example.test/p2>; rel="next""#, &base).is_none());
        assert_eq!(
            next_page(
                r#"</p1>; rel="prev", </p2>; rel="next"; title="files""#,
                &base
            )
            .unwrap()
            .path(),
            "/p2"
        );
    }

    #[test]
    fn team_review_approvals_use_standing_human_verdicts_and_restored_requests() {
        let account = Account {
            id: "viewer-account".into(),
            ..Account::default()
        };
        let rules = Rules {
            teams: vec![(7, 2)],
            ..Rules::default()
        };
        let teams = HashMap::from([(
            7,
            HashSet::from(["ada".into(), "bob".into(), "ci-bot".into(), "viewer".into()]),
        )]);
        let mut node = json!({
            "id":"PR_1","number":7,"author":{"login":"author"},"state":"OPEN",
            "reviews":{"totalCount":4,"nodes":[
                {"author":{"login":"ada","name":"Ada"},"state":"APPROVED","submittedAt":"2026-01-01T01:00:00Z"},
                {"author":{"login":"bob"},"state":"APPROVED","submittedAt":"2026-01-01T01:00:00Z"},
                {"author":{"login":"bob"},"state":"DISMISSED","submittedAt":"2026-01-01T02:00:00Z"},
                {"author":{"login":"ci-bot"},"state":"APPROVED","submittedAt":"2026-01-01T03:00:00Z"}
            ]},
            "viewerLatestReview":{"state":"DISMISSED"},
            "commits":{"nodes":[{"commit":{"committedDate":"2026-01-01T04:00:00Z"}}]}
        });
        let map = |node: &Value| {
            map_pull_request(node, &account, "viewer", false, false, Some(&rules), &teams)
        };
        let review_bucket = |pr: &PullRequest| {
            let epoch = pr.head_committed_at.unwrap() + 3 * 3600;
            crate::triage::rank(
                std::slice::from_ref(pr),
                &crate::model::Preferences::default(),
                &[],
                epoch,
            )[0]
            .bucket
        };
        let row = map(&node);
        assert_eq!(review_bucket(&row), "needsMyReview");
        assert!(row.requested && row.rerequested);
        assert!(row.head_committed_at.unwrap() > row.bot_reviewed_at.unwrap());
        assert_eq!(row.approver_names, ["Ada", "bob", "ci-bot"]);
        // The bot re-reviewed the push and found nothing: a check run, no new review.
        let mut rereviewed = node.clone();
        rereviewed["commits"]["nodes"][0]["commit"]["statusCheckRollup"] = json!({"contexts":{"nodes":[
            {"__typename":"CheckRun","name":"Review","status":"COMPLETED","completedAt":"2026-01-01T05:00:00Z",
             "checkSuite":{"app":{"slug":"ci-bot"}}},
            {"__typename":"CheckRun","name":"Build","status":"COMPLETED","completedAt":"2026-01-01T06:00:00Z",
             "checkSuite":{"app":{"slug":"github-actions"}}}
        ]}});
        let row = map(&rereviewed);
        assert_eq!(row.bot_reviewed_at, Some(time(&json!("2026-01-01T05:00:00Z"))));
        node["viewerLatestReview"]["state"] = json!("APPROVED");
        let row = map(&node);
        assert!(!row.requested && !row.rerequested);
        assert_eq!(review_bucket(&row), "watching");

        node["viewerLatestReview"]["state"] = json!("DISMISSED");
        node["reviews"]["nodes"][2]["state"] = json!("COMMENTED");
        let row = map(&node);
        assert!(!row.requested && !row.rerequested);
        node["reviewRequests"] =
            json!({"totalCount":1,"nodes":[{"requestedReviewer":{"login":"viewer"}}]});
        let row = map(&node);
        assert!(row.requested && row.rerequested);
        assert_eq!(row.requested_logins, ["viewer"]);
        assert_eq!(review_bucket(&row), "needsMyReview");
        node["viewerLatestReview"] = Value::Null;
        let row = map(&node);
        assert!(row.requested && !row.rerequested);
        assert_eq!(review_bucket(&row), "needsMyReview");
    }

    #[test]
    fn rereview_and_head_check_states_survive_mapping() {
        let account = Account {
            id: "one".into(),
            ..Default::default()
        };
        let node = json!({"id":"PR_1","number":7,"author":{"login":"author"},"state":"OPEN",
            "headRefOid":"new", "viewerLatestReview":{"state":"APPROVED","commit":{"oid":"old"}},
            "reviewRequests":{"totalCount":1,"nodes":[{"requestedReviewer":{"login":"viewer"}}]},
            "reviewThreads":{"nodes":[{"isResolved":false,"isOutdated":true},{"isResolved":true}]},
            "commits":{"nodes":[{"commit":{"statusCheckRollup":{"state":"FAILURE"}}}]}});
        let mapped = map_pull_request(
            &node,
            &account,
            "viewer",
            true,
            false,
            None,
            &HashMap::new(),
        );
        assert_eq!(mapped.id, "one#PR_1");
        assert!(mapped.requested && mapped.rerequested);
        assert_eq!(mapped.last_reviewed_sha, "old");
        assert_eq!(mapped.unresolved_threads, 1);
        assert_eq!(mapped.checks, "failure");
    }

    #[test]
    fn log_ids_and_triage_use_current_failures() {
        assert_eq!(
            action_ids("https://github.com/o/r/actions/runs/4/job/29", "github.com"),
            (Some("29".into()), Some("4".into()), true)
        );
        assert_eq!(
            action_ids(
                "https://ci.example.test/o/r/actions/runs/4/job/29",
                "github.com"
            ),
            (None, None, false)
        );
        let log = "2026-01-01T00:00:00.000Z ##[group]Run tests\n\x1b[31m--- FAIL: TestSort\x1b[0m\n  wrong order\ncleanup";
        let finding = crate::check_log::analyze_log(log, "tests");
        assert_eq!(finding["category"], "testFailure");
        assert_eq!(finding["stepName"], "tests");
        assert_eq!(finding["headline"], "1 test failed · TestSort");
    }

    #[test]
    fn security_alerts_link_to_the_correct_enterprise_repo_and_pull_request() {
        let pr = PullRequest {
            number: 42,
            url: "https://git.example.test/team/repo/pull/42".into(),
            ..Default::default()
        };
        let mut node = json!({"number":3,"securityVulnerability":{"severity":"HIGH","package":{"name":"demo"}},"dependabotUpdate":{"pullRequest":{"number":42}}});
        assert_eq!(
            security_alert(&node, &pr),
            Some(
                json!({"package":"demo","severity":"high","url":"https://git.example.test/team/repo/security/dependabot/3"})
            )
        );
        node["dependabotUpdate"]["pullRequest"]["number"] = json!(12);
        assert!(security_alert(&node, &pr).is_none());
        node["dependabotUpdate"]["pullRequest"]["number"] = json!(42);
        node["securityVulnerability"]["severity"] = Value::Null;
        assert!(security_alert(&node, &pr).is_none());
    }

    #[test]
    fn required_same_name_status_and_run_survive_both_result_orders() {
        let failed = json!({"id":"status","context":"lint","state":"FAILURE","isRequired":true});
        let passed = json!({"id":"run","name":"lint","conclusion":"SUCCESS","isRequired":true});
        for rows in [[failed.clone(), passed.clone()], [passed, failed]] {
            let mut rollup = json!({"state":"FAILURE","contexts":{"totalCount":2,"nodes":rows}});
            assert_eq!(collect_checks(&rollup, "github.com").runs.len(), 2);
            assert_eq!(required_check_problem(&rollup, "github.com").as_deref(), Some("failure"));
            rollup["contexts"]["pageInfo"]["hasNextPage"] = json!(true);
            assert_eq!(required_check_problem(&rollup, "github.com"), None);
        }
    }

    // Without the workflow run, a superseded run's cancelled rows count as failing checks.
    #[test]
    fn every_check_query_asks_for_the_workflow_run() {
        for query in [query!("inboxRows"), query!("checks"), query!("mergePreflight"), query!("mergeChecksPage")] {
            assert!(query.contains("workflowRun { databaseId event workflow { name } }"), "{query}");
        }
    }

    #[test]
    fn a_superseded_workflow_run_does_not_fail_the_checks() {
        let run = |id: &str, name: &str, conclusion: &str, run: u64| json!({"id":id,"name":name,
            "conclusion":conclusion,"isRequired":true,
            "checkSuite":{"workflowRun":{"databaseId":run,"event":"pull_request","workflow":{"name":"CI"}}}});
        let mut rollup = json!({"state":"FAILURE","contexts":{"totalCount":4,"nodes":[
            run("a","build","CANCELLED",1), run("b","Build ${{ matrix.name }}","CANCELLED",1),
            run("c","build","SUCCESS",2), {"id":"d","context":"external","state":"SUCCESS","isRequired":true}
        ]}});
        let checks = collect_checks(&rollup, "github.com");
        assert_eq!(checks.runs.iter().map(|row| text(&row["id"])).collect::<Vec<_>>(), ["c", "d"]);
        assert_eq!(checks.rollup, "success");
        assert_eq!(required_check_problem(&rollup, "github.com"), None);

        rollup["contexts"]["nodes"][2]["conclusion"] = json!("CANCELLED");
        assert_eq!(collect_checks(&rollup, "github.com").rollup, "failure");
        rollup["contexts"]["nodes"][2]["checkSuite"]["workflowRun"]["event"] = json!("push");
        assert_eq!(collect_checks(&rollup, "github.com").runs.len(), 4);

        // The concurrency group cancelled the newer run; the older one is still running.
        let rollup = json!({"state":"FAILURE","contexts":{"totalCount":3,"nodes":[
            run("a","label","CANCELLED",41), run("b","label","SUCCESS",25),
            {"id":"c","name":"test","status":"IN_PROGRESS","isRequired":true}
        ]}});
        let checks = collect_checks(&rollup, "github.com");
        assert_eq!(checks.runs.iter().map(|row| text(&row["id"])).collect::<Vec<_>>(), ["b", "c"]);
        assert_eq!(checks.rollup, "pending");
    }

    #[test]
    fn check_rollup_preserves_actual_and_potential_failures() {
        let mut rollup = json!({"state":"FAILURE","contexts":{"totalCount":6,"nodes":[
            {"name":"unit","status":"IN_PROGRESS","isRequired":true},
            {"name":"e2e","status":"REQUESTED","isRequired":false},
            {"name":"build","status":"COMPLETED","conclusion":"SUCCESS","isRequired":false},
            {"name":"types","conclusion":"SUCCESS","isRequired":false},
            {"name":"lint","conclusion":"SUCCESS","isRequired":false},
            {"context":"external","state":"SUCCESS","isRequired":false}
        ]}});
        let checks = collect_checks(&rollup, "github.com");
        assert_eq!(checks.rollup, "pending");
        assert_eq!(checks.runs[0]["state"], "in_progress");
        assert_eq!(checks.runs[1]["state"], "requested");
        assert!(checks.unfinished);
        assert_eq!(required_check_problem(&rollup, "github.com").as_deref(), Some("pending"));

        rollup["contexts"]["totalCount"] = json!(7);
        assert_eq!(collect_checks(&rollup, "github.com").rollup, "failure");
        rollup["contexts"]["totalCount"] = json!(6);
        rollup["contexts"]["nodes"][2]["conclusion"] = json!("TIMED_OUT");
        rollup["state"] = json!("PENDING");
        let checks = collect_checks(&rollup, "github.com");
        assert_eq!(checks.rollup, "failure");
        assert!(checks.unfinished);
    }

    #[test]
    fn a_hidden_unresolved_thread_cannot_produce_an_inbox_all_clear() {
        let account = Account { id: "one".into(), ..Default::default() };
        let recent = vec![json!({"isResolved": true}); 100];
        let mut pull = json!({
            "id":"pr","reviewDecision":"CHANGES_REQUESTED",
            "reviewThreads":{"totalCount":101,"pageInfo":{"hasPreviousPage":true},"nodes":recent},
            "reviews":{"totalCount":1,"nodes":[{"author":{"login":"reviewer"},"state":"CHANGES_REQUESTED","submittedAt":"2026-11-01T12:00:00Z"}]},
            "reviewRequests":{"nodes":[{"requestedReviewer":{"login":"reviewer"}}]},
            "commits":{"nodes":[{"commit":{"committedDate":"2026-11-02T12:00:00Z"}}]}
        });
        let map = |node: &Value| map_pull_request(node, &account, "viewer", false, false, None, &HashMap::new());
        let partial = map(&pull);
        assert!(partial.unresolved_count_is_partial && partial.changes_addressed);
        assert_eq!(partial.unresolved_threads, 0);
        assert!(!partial.awaiting_rereview);
        pull["reviewThreads"]["nodes"].as_array_mut().unwrap().insert(0, json!({"isResolved": false}));
        pull["reviewThreads"]["pageInfo"]["hasPreviousPage"] = json!(false);
        let complete = map(&pull);
        assert!(!complete.unresolved_count_is_partial);
        assert_eq!(complete.unresolved_threads, 1);
        assert!(!complete.awaiting_rereview);
    }

    #[test]
    fn author_started_threads_do_not_need_resolution() {
        let account = Account { id: "one".into(), ..Default::default() };
        let thread = |login: Option<&str>, resolved| json!({
            "isResolved": resolved,
            "comments": {"nodes": [{"author": {"login": login}}]}
        });
        let own = thread(Some("AUTHOR"), false);
        let reviewer = thread(Some("reviewer"), false);
        assert!(!thread_needs_resolution(&own, "author"));
        assert!(thread_needs_resolution(&reviewer, "author"));
        assert!(thread_needs_resolution(&thread(None, false), "author"));
        assert!(!thread_needs_resolution(&thread(Some("reviewer"), true), "author"));

        let pull = json!({
            "id": "pr", "author": {"login": "author"},
            "reviewThreads": {"totalCount": 2, "pageInfo": {"hasPreviousPage": false},
                "nodes": [own, reviewer]}
        });
        let mapped = map_pull_request(&pull, &account, "author", false, false, None, &HashMap::new());
        assert_eq!(mapped.unresolved_threads, 1);
        assert!(!mapped.unresolved_count_is_partial);

        let mut own_only = pull;
        own_only["state"] = json!("OPEN");
        own_only["reviewThreads"]["totalCount"] = json!(1);
        own_only["reviewThreads"]["nodes"].as_array_mut().unwrap().pop();
        let mapped = map_pull_request(&own_only, &account, "author", false, false, None, &HashMap::new());
        assert_eq!(mapped.unresolved_threads, 0);
        let prs = [mapped];
        let accounts = [account];
        let ranked = crate::triage::rank(&prs, &crate::model::Preferences::default(), &accounts, 100);
        assert_ne!(ranked[0].tier, 4, "the author's own thread is not a comment-resolution task");
    }

    fn inbox_page_fixture(first: usize, size: usize, total: usize, cursor: Option<&str>) -> Value {
        let rows: Vec<_> = (first..first + size)
            .map(|n| json!({"id": format!("pr-{n}"), "state": "OPEN", "number": n,
                "author": {"login": "contributor"}, "repository": {"nameWithOwner": "example/repo"}}))
            .collect();
        json!({
            "search": {"issueCount": total, "nodes": rows, "pageInfo": {
                "hasNextPage": cursor.is_some(), "endCursor": cursor
            }},
            "rateLimit": {"limit": 1000, "remaining": 800, "cost": 2, "resetAt": "2099-01-01T00:00:00Z"}
        })
    }

    #[test]
    fn stale_search_hits_for_finished_pull_requests_leave_the_inbox() {
        let mut page = inbox_page_fixture(1, 3, 3, None);
        page["search"]["nodes"][0]["state"] = json!("MERGED");
        page["search"]["nodes"][1]["state"] = json!("CLOSED");
        let candidates = inbox_candidates([(&page, true, false, false)]);
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].0["number"], 3);
    }

    #[tokio::test]
    async fn requested_pages_keep_precedence_and_rank_with_the_other_searches() {
        let mut pages = vec![inbox_page_fixture(1, 50, 52, Some("after-50"))];
        let mut budget = page_rate(&pages[0]);
        let mut cursors = Vec::new();
        paginate_requested(
            &mut pages,
            &mut budget,
            InboxRefresh::Foreground,
            |cursor| {
                cursors.push(cursor);
                let mut last = inbox_page_fixture(51, 2, 52, None);
                last["search"]["pageInfo"]["endCursor"] = json!("end");
                last["rateLimit"]["remaining"] = json!(795);
                std::future::ready(Ok((last, vec![])))
            },
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!(cursors, ["after-50"]);
        assert_eq!(budget.unwrap().remaining, 795);
        assert_eq!(omitted(&pages), 0);

        let mut involved = inbox_page_fixture(52, 2, 2, None);
        for node in involved["search"]["nodes"].as_array_mut().unwrap() {
            node["reviewRequests"]["totalCount"] = json!(1);
        }
        let account = Account {
            id: "account".into(),
            login: "viewer".into(),
            enabled: true,
            ..Default::default()
        };
        let mut prs = Vec::new();
        for (node, requested, followed, _) in inbox_candidates(
            pages
                .iter()
                .map(|page| (page, true, false, false))
                .chain([(&involved, false, false, false)]),
        ) {
            prs.push(map_pull_request(
                node,
                &account,
                &account.login,
                requested,
                followed,
                None,
                &HashMap::new(),
            ));
        }
        assert_eq!(prs.len(), 53);
        let ranked =
            crate::triage::rank(&prs, &Default::default(), &[account], crate::model::now());
        assert_eq!(
            ranked
                .iter()
                .filter(|row| row.bucket == "needsMyReview")
                .count(),
            52
        );
        assert_eq!(
            ranked
                .iter()
                .find(|row| row.pr.number == 52)
                .unwrap()
                .bucket,
            "needsMyReview"
        );
    }

    #[tokio::test]
    async fn requested_pages_obey_the_foreground_and_background_request_caps() {
        for (refresh, extra) in [(InboxRefresh::Foreground, 3), (InboxRefresh::Background, 1)] {
            let mut pages = vec![inbox_page_fixture(0, 50, 300, Some("50"))];
            let mut budget = page_rate(&pages[0]);
            let mut calls = 0;
            paginate_requested(
                &mut pages,
                &mut budget,
                refresh,
                |cursor| {
                    calls += 1;
                    assert_eq!(cursor, (50 * calls).to_string());
                    let next = (50 * (calls + 1)).to_string();
                    std::future::ready(Ok((
                        inbox_page_fixture(50 * calls, 50, 300, Some(&next)),
                        vec![],
                    )))
                },
                |_| {},
            )
            .await
            .unwrap();
            assert_eq!(calls, extra);
            assert_eq!(omitted(&pages), (300 - 50 * (1 + extra)) as u64);
        }
    }

    #[tokio::test]
    async fn requested_pages_check_the_shared_balance_and_each_new_page_cost() {
        let first = inbox_page_fixture(1, 2, 10, Some("start"));
        let mut budget = page_rate(&first).unwrap();
        // A sibling search reported 151 points. Spending two would cross the 15% reserve.
        budget.remaining = 151;
        let mut pages = vec![first];
        let mut available = Some(budget);
        paginate_requested(
            &mut pages,
            &mut available,
            InboxRefresh::Foreground,
            |_| async { panic!("the shared balance is too low") },
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!(omitted(&pages), 8);

        budget.remaining = 152;
        available = Some(budget);
        let mut calls = 0;
        paginate_requested(
            &mut pages,
            &mut available,
            InboxRefresh::Foreground,
            |_| {
                calls += 1;
                let mut next = inbox_page_fixture(3, 2, 10, Some("next"));
                next["rateLimit"]["remaining"] = json!(150);
                std::future::ready(Ok((next, vec![])))
            },
            |_| {},
        )
        .await
        .unwrap();
        assert_eq!(calls, 1);
        assert_eq!(available.unwrap().remaining, 150);
        assert_eq!(omitted(&pages), 6);
    }

    #[tokio::test]
    async fn missing_and_cycling_cursors_keep_the_successful_results() {
        for stalled in [Value::Null, json!(""), json!("A")] {
            let mut pages = vec![inbox_page_fixture(1, 2, 9, Some("A"))];
            let mut available = page_rate(&pages[0]);
            let mut cursors = Vec::new();
            paginate_requested(
                &mut pages,
                &mut available,
                InboxRefresh::Foreground,
                |cursor| {
                    let mut next = match cursor.as_str() {
                        "A" => inbox_page_fixture(3, 2, 9, Some("B")),
                        "B" => inbox_page_fixture(4, 2, 9, Some("unused")),
                        _ => panic!("unexpected cursor"),
                    };
                    if cursor == "B" {
                        next["search"]["pageInfo"]["endCursor"] = stalled.clone();
                    }
                    cursors.push(cursor);
                    std::future::ready(Ok((next, vec![])))
                },
                |_| {},
            )
            .await
            .unwrap();
            assert_eq!(cursors, ["A", "B"]);
            assert_eq!(omitted(&pages), 4); // PR 4 appeared on two pages.
        }
    }

    #[tokio::test]
    async fn failed_continuation_keeps_the_prefix_and_reports_the_throttle() {
        let mut pages = vec![inbox_page_fixture(1, 50, 122, Some("A"))];
        let mut budget = page_rate(&pages[0]);
        let mut cursors = Vec::new();
        let mut accepted = Vec::new();
        let failure = paginate_requested(
            &mut pages,
            &mut budget,
            InboxRefresh::Foreground,
            |cursor| {
                let result = match cursor.as_str() {
                    "A" => Ok((
                        inbox_page_fixture(51, 50, 122, Some("B")),
                        vec![PullRequest {
                            number: 51,
                            ..Default::default()
                        }],
                    )),
                    "B" => Err(ProviderFailure {
                        message: "throttled".into(),
                        offline: false,
                        temporary: false,
                        retry_at: Some(123),
                        rate_limit: None,
                    }),
                    _ => panic!("unexpected cursor"),
                };
                cursors.push(cursor);
                std::future::ready(result)
            },
            |rows| accepted.extend(rows),
        )
        .await
        .unwrap_err();
        assert_eq!(cursors, ["A", "B"]);
        assert_eq!(pages.len(), 2);
        assert_eq!(accepted.len(), 1);
        assert_eq!(accepted[0].number, 51);
        assert_eq!(omitted(&pages), 22);
        assert_eq!(failure.retry_at, Some(123));
    }

    #[test]
    fn omitted_results_count_received_slots_and_keep_the_latest_rate_window() {
        let requested = json!({"search":{"issueCount":53,"nodes":[{"id":"one"},null]},
            "rateLimit":{"limit":1000,"remaining":120,"cost":2,"resetAt":"2026-01-01T00:00:00Z"}});
        let involved = json!({"search":{"issueCount":1,"nodes":[{"id":"one"},{"id":"two"}]},
            "rateLimit":{"limit":1000,"remaining":220,"cost":1,"resetAt":"2026-01-01T01:00:00Z"}});
        let followed = json!({"search":{"issueCount":5,"nodes":[{"id":"one"}]},
            "rateLimit":{"limit":1000,"remaining":149,"cost":3,"resetAt":"2026-01-01T01:00:00Z"}});
        assert_eq!(
            omitted(std::slice::from_ref(&requested)) + omitted(std::slice::from_ref(&involved)),
            0
        );
        assert_eq!(omitted(std::slice::from_ref(&followed)), 0);
        // A null slot still consumed one of the fifty requested search results.
        let mut full = requested.clone();
        full["search"]["nodes"] = json!(vec![Value::Null; 50]);
        full["search"]["pageInfo"]["hasNextPage"] = json!(false);
        assert_eq!(omitted(std::slice::from_ref(&full)), 0);
        full["search"]["pageInfo"]["hasNextPage"] = json!(true);
        assert_eq!(omitted(std::slice::from_ref(&full)), 3);
        full["search"]["issueCount"] = Value::Null;
        assert_eq!(omitted(std::slice::from_ref(&full)), 0);
        assert_eq!(omitted(&[]), 0);
        let budget = rate_budget(
            [&requested, &involved, &followed]
                .into_iter()
                .filter_map(page_rate),
        )
        .unwrap();
        assert_eq!(budget.remaining, 149);
        assert_eq!(budget.cost, 3);
        assert!(budget.is_low(budget.reset_at - 1));
        assert!(!budget.is_low(budget.reset_at));
        assert!(!RateLimit {
            remaining: 150,
            ..budget
        }
        .is_low(budget.reset_at - 1));
    }
    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn unchanged_lists_are_revalidated_with_their_etag() {
        let labels = r#"[{"node_id":"L1","name":"bug","color":"d73a4a","archived_at":null}]"#;
        let (github, server) = replay(vec![
            (200, "ETag: W/\"v1\"\r\n", labels.into()),
            (304, "ETag: W/\"v1\"\r\n", String::new()),
        ]);
        let url = github.endpoint(&["repos", "o", "r", "labels"]).unwrap();
        let first = github.labels("test.labels", url.clone()).await.unwrap();
        let prefix = format!("{}:{url}", github.scope);
        let etags: Vec<_> = CONDITIONAL.lock().unwrap().iter()
            .filter(|(key, _)| key.starts_with(&prefix))
            .map(|(_, page)| page.etag.clone())
            .collect();
        assert_eq!(etags, ["W/\"v1\""], "the first reply is kept with its ETag");
        let second = github.labels("test.labels", url).await.unwrap();
        assert_eq!(first.len(), 1);
        assert_eq!(second[0].id, "L1", "a 304 serves the cached list");
        let requests = server.join().unwrap();
        assert!(!requests[0].0.contains("if-none-match"));
        assert!(requests[1].0.ends_with(r#"[if-none-match w/"v1"]"#), "{}", requests[1].0);
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn a_label_write_returns_the_applied_labels() {
        let applied = |total: u32| {
            format!(r#"{{"data":{{"addLabelsToLabelable":{{"labelable":{{"labels":{{"totalCount":{total},"nodes":[{{"id":"L1","name":"bug","color":"d73a4a"}}]}}}}}}}}}}"#)
        };
        let (github, server) = replay(vec![(200, "", applied(1)), (200, "", applied(101))]);
        let labels = github.set_label("PR", "L1", true).await.unwrap().unwrap();
        assert_eq!((labels[0].id.as_str(), labels[0].name.as_str()), ("L1", "bug"));
        assert!(
            github.set_label("PR", "L1", true).await.unwrap().is_none(),
            "more labels than the mutation returns falls back to a full read"
        );
        server.join().unwrap();
    }

    #[test]
    fn only_the_opening_comment_carries_the_thread_hunk() {
        let thread = json!({
            "hunk": {"nodes": [{"diffHunk": "@@ -1 +1 @@"}]},
            "comments": {"nodes": [{"id": "a"}, {"id": "b"}]}
        });
        let comments = thread_comments(&thread);
        assert_eq!(comments[0]["diffHunk"], "@@ -1 +1 @@");
        assert!(comments[1]["diffHunk"].is_null());
        assert!(thread_comments(&json!({"comments": {"nodes": []}})).is_empty());
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn a_finished_jobs_log_is_read_once() {
        let log = "##[group]Run cargo test\nerror[E0308]: mismatched types\n --> src/lib.rs:4:5\n##[error]Process completed with exit code 101.\n";
        let (github, server) = replay(vec![(200, "Content-Type: text/plain\r\n", log.into())]);
        let check = json!({"id": "run", "name": "CI", "jobId": 4242, "completedAt": "2026-12-04T23:00:00Z"});
        let first = check_excerpts(&github, "o", "r", std::slice::from_ref(&check)).await;
        let second = check_excerpts(&github, "o", "r", std::slice::from_ref(&check)).await;
        assert_ne!(first[0]["category"], "unknown", "{first:?}");
        assert_eq!(first, second, "the second read comes from the cache");
        assert_eq!(server.join().unwrap().len(), 1);
    }

    #[test]
    fn a_removed_account_leaves_no_cached_lists() {
        let account = |id: &str| Account { id: id.into(), host: "github.com".into(), ..Default::default() };
        // Written under an earlier token: removal still finds it through the account.
        let old = GitHub::for_account(&account("removed-account"), "old-token").unwrap();
        let other = GitHub::for_account(&account("kept-account"), "token").unwrap();
        let page = || CachedPage { etag: "W/\"1\"".into(), link: None, body: json!([]) };
        let url = "https://api.github.com/repos/o/r/labels";
        let removed = format!("{}:{url}", old.scope);
        let kept = format!("{}:{url}", other.scope);
        restore_conditional(
            HashMap::from([(removed.clone(), page()), (kept.clone(), page())]),
            &["removed-account".into(), "kept-account".into()],
        );
        let rule = |github: &GitHub| (github.scope.clone(), "o".into(), "r".into(), "main".into());
        RULES.put(rule(&old), None, Duration::from_secs(60));
        RULES.put(rule(&other), None, Duration::from_secs(60));
        TEAMS.put(old.scope.clone(), json!({}), Duration::from_secs(60));
        forget_account("removed-account");
        let left = CONDITIONAL.lock().unwrap().clone();
        assert!(!left.contains_key(&removed));
        assert!(left.contains_key(&kept));
        assert!(RULES.last(&rule(&old)).is_none() && TEAMS.last(&old.scope).is_none());
        assert!(RULES.last(&rule(&other)).is_some());
        // A request in flight at removal writes again; the purge after the sync drops it.
        RULES.put(rule(&old), None, Duration::from_secs(60));
        purge_forgotten();
        assert!(RULES.last(&rule(&old)).is_none());
        // A file written before the removal reached disk: startup skips the removed account.
        let ghost = format!("{}:https://api.github.com/repos/o/ghost/labels", old.scope);
        restore_conditional(HashMap::from([(ghost.clone(), page())]), &["kept-account".into()]);
        assert!(!CONDITIONAL.lock().unwrap().contains_key(&ghost));
        // A detail or merge preview that finishes after that purge is dropped by the next one.
        RULES.put(rule(&old), None, Duration::from_secs(60));
        purge_forgotten();
        assert!(RULES.last(&rule(&old)).is_none());
        assert!(RULES.last(&rule(&other)).is_some());
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn set_assignee_verifies_github_response_and_catches_silent_ignores() {
        let pr = PullRequest {
            repo: "acme/app".into(),
            number: 42,
            assignees: Some(vec![Assignee {
                login: "ada".into(),
                name: "Ada Lovelace".into(),
                avatar_url: "https://example.test/ada.png".into(),
            }]),
            ..PullRequest::default()
        };
        let (github, server) = replay(vec![
            (
                201,
                "",
                r#"{"assignees":[{"login":"ada","avatar_url":"https://example.test/ada.png"},{"login":"sam","avatar_url":"https://example.test/sam.png"}]}"#.into(),
            ),
            (
                201,
                "",
                r#"{"assignees":[{"login":"ada","avatar_url":"https://example.test/ada.png"}]}"#.into(),
            ),
            (
                200,
                "",
                r#"{"assignees":[]}"#.into(),
            ),
        ]);
        let added = github
            .set_assignee(&pr, "acme", "app", "42", "sam", true, Some("Sam"))
            .await
            .unwrap();
        assert_eq!(added.len(), 2);
        assert_eq!(added[0].name, "Ada Lovelace", "preserves existing display name");
        assert_eq!(added[1].name, "Sam", "uses known display name when REST omits it");

        let ignored = github
            .set_assignee(&pr, "acme", "app", "42", "outsider", true, None)
            .await
            .unwrap_err();
        assert!(ignored.contains("@outsider"), "{ignored}");

        let removed = github
            .set_assignee(&pr, "acme", "app", "42", "ada", false, None)
            .await
            .unwrap();
        assert!(removed.is_empty());
        server.join().unwrap();
    }

}
