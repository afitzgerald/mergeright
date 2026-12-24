use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};

use reqwest::{header, Response, StatusCode};
use url::Url;

const MAX_LOG_BYTES: u64 = 256 * 1024;
const LOG_NAME: &str = "provider-json.log";
static LOG_DIRECTORY: OnceLock<PathBuf> = OnceLock::new();
static LOG_WRITE: Mutex<()> = Mutex::new(());
static LOG_TRAFFIC: OnceLock<bool> = OnceLock::new();

pub(crate) fn github_traffic(
    operation: &'static str,
    attempt: u8,
    status: u16,
    elapsed: std::time::Duration,
    cost: Option<u64>,
    throttled: bool,
) {
    // A throttle is always logged: without it, nothing shows why the inbox paused.
    if !throttled && !*LOG_TRAFFIC.get_or_init(|| std::env::var("MERGERIGHT_GITHUB_TRAFFIC").as_deref() == Ok("1")) {
        return;
    }
    let cost = cost.map_or_else(|| "-".into(), |cost| cost.to_string());
    write(format!(
        "{} operation={operation} attempt={attempt} status={status} latency_ms={} cost={cost} cache_hit={} throttled={throttled}\n",
        chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        elapsed.as_millis(),
        status == 304,
    ));
}

/// A request the app refused locally because a rate-limit pause is still active.
/// These never reach GitHub, so the traffic log would otherwise show nothing.
pub(crate) fn github_blocked(operation: &'static str, retry_at: Option<i64>) {
    if !*LOG_TRAFFIC.get_or_init(|| std::env::var("MERGERIGHT_GITHUB_TRAFFIC").as_deref() == Ok("1")) {
        return;
    }
    let retry_at = retry_at.map_or_else(|| "-".into(), |retry_at| retry_at.to_string());
    write(format!(
        "{} operation={operation} blocked_locally=true retry_at={retry_at} now={}\n",
        chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        chrono::Utc::now().timestamp(),
    ));
}

pub(crate) fn init(directory: PathBuf) {
    let _ = LOG_DIRECTORY.set(directory);
}

fn content_type(headers: &header::HeaderMap) -> &'static str {
    let Some(value) = headers.get(header::CONTENT_TYPE) else {
        return "missing";
    };
    let Ok(value) = value.to_str() else {
        return "other";
    };
    let media_type = value.split(';').next().unwrap_or_default().trim();
    [
        "application/json",
        "application/graphql-response+json",
        "application/vnd.github+json",
        "text/html",
        "text/plain",
        "application/octet-stream",
        "application/xml",
        "text/xml",
    ]
    .into_iter()
    .find(|known| media_type.eq_ignore_ascii_case(known))
    .unwrap_or("other")
}

fn github_request_id<'a>(url: &Url, headers: &'a header::HeaderMap) -> Option<&'a str> {
    if url.scheme() != "https"
        || url.host_str() != Some("api.github.com")
        || url.port_or_known_default() != Some(443)
    {
        return None;
    }
    let id = headers.get("x-github-request-id")?.to_str().ok()?;
    // Only accept GitHub.com's colon-delimited hexadecimal correlation IDs.
    let groups = id.split(':');
    (matches!(groups.clone().count(), 4 | 5)
        && groups.into_iter().all(|group| {
            (1..=8).contains(&group.len()) && group.bytes().all(|b| b.is_ascii_hexdigit())
        }))
    .then_some(id)
}

pub(crate) fn invalid_json(
    operation: &'static str,
    attempt: u8,
    response: &Response,
    body_bytes: usize,
    error: &serde_json::Error,
) {
    // The error's Display text and response headers can contain provider-controlled data.
    write(format!(
        "{} operation={operation} attempt={attempt} status={} content_type={} body_bytes={body_bytes} \
         parse_category={:?} line={} column={} github_request_id={}\n",
        chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        response.status().as_u16(),
        content_type(response.headers()),
        error.classify(),
        error.line(),
        error.column(),
        github_request_id(response.url(), response.headers()).unwrap_or("-"),
    ));
}

/// A 200 reply that did not hold the answer: an empty body, `"data": null` without errors, or
/// a GraphQL resource-limit error.
pub(crate) fn unusable_reply(
    operation: &'static str,
    attempt: u8,
    url: &Url,
    status: StatusCode,
    headers: &header::HeaderMap,
    shape: &'static str,
) {
    write(format!(
        "{} operation={operation} attempt={attempt} status={} content_type={} shape={shape} \
         github_request_id={}\n",
        chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true),
        status.as_u16(),
        content_type(headers),
        github_request_id(url, headers).unwrap_or("-"),
    ));
}

fn write(line: String) {
    let Some(directory) = LOG_DIRECTORY.get() else {
        return;
    };
    if let Ok(_guard) = LOG_WRITE.lock() {
        // Best effort: an unwritable diagnostic log must not change provider behavior.
        let _ = append(directory, &line);
    }
}

fn append(directory: &Path, line: &str) -> io::Result<()> {
    fs::create_dir_all(directory)?;
    let log = directory.join(LOG_NAME);
    if fs::metadata(&log).is_ok_and(|metadata| metadata.len() + line.len() as u64 > MAX_LOG_BYTES) {
        fs::rename(&log, directory.join("provider-json.log.1"))?;
    }
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(log)?.write_all(line.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_canonical_request_ids_from_github_cloud_are_logged() {
        let github = Url::parse("https://api.github.com/graphql").unwrap();
        let enterprise = Url::parse("https://github.example.test/api/graphql").unwrap();
        let mut headers = header::HeaderMap::new();
        let id = "B73C:222AAA:19BC983:19F101D:65FEB123";
        headers.insert("x-github-request-id", header::HeaderValue::from_static(id));
        assert_eq!(github_request_id(&github, &headers), Some(id));
        assert_eq!(github_request_id(&enterprise, &headers), None);

        headers.insert(
            "x-github-request-id",
            header::HeaderValue::from_static("private-header-marker"),
        );
        assert_eq!(github_request_id(&github, &headers), None);
    }
}
