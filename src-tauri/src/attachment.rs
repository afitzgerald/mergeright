use crate::{file_preview::image_mime, github};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::header::{self, HeaderValue};
use serde_json::{json, Value};
use url::Url;

const IMAGE_LIMIT: usize = 8 * 1024 * 1024;
const VIDEO_LIMIT: usize = 32 * 1024 * 1024;

pub fn https(value: &str) -> Option<Url> {
    let url = Url::parse(value).ok()?;
    (url.scheme() == "https"
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none())
    .then_some(url)
}

pub fn same_origin(left: &Url, right: &Url) -> bool {
    left.origin() == right.origin()
}

pub fn authorization(
    url: &Url,
    account_host: &str,
    github_key: impl FnOnce() -> Option<String>,
    linear_key: impl FnOnce() -> Option<String>,
) -> Result<Option<HeaderValue>, String> {
    let linear =
        Url::parse("https://uploads.linear.app/").expect("canonical Linear uploads origin");
    let account = https(account_host);
    let key = if same_origin(url, &linear) {
        linear_key()
    } else if account.is_some_and(|account| same_origin(url, &account)) {
        github_key().map(|key| format!("Bearer {key}"))
    } else {
        None
    };
    key.as_deref().map(github::authorization).transpose()
}

pub async fn load(
    url: Url,
    authorization: Option<HeaderValue>,
    video: bool,
) -> Result<Value, String> {
    let Some(authorization) = authorization else {
        return Ok(json!({"url":url.as_str()}));
    };
    let mut target = url.clone();
    for _ in 0..5 {
        let mut response = github::client()?
            .get(target.clone())
            .header(header::AUTHORIZATION, authorization.clone())
            .send()
            .await
            .map_err(|_| "Could not load the attachment.")?;
        if matches!(response.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
            let location = response
                .headers()
                .get(header::LOCATION)
                .and_then(|value| value.to_str().ok())
                .ok_or("The attachment redirect has no destination.")?;
            let next = target
                .join(location)
                .ok()
                .and_then(|url| https(url.as_str()))
                .ok_or("The attachment redirect destination is unavailable.")?;
            // The webview can open signed storage URLs without a provider header. A redirect
            // to another origin must leave the authenticated request chain here.
            if !same_origin(&url, &next) {
                return Ok(json!({"url":next.as_str()}));
            }
            target = next;
            continue;
        }
        if !response.status().is_success() {
            return Err("The attachment is unavailable.".into());
        }
        let media_type = response
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.split(';').next())
            .map(str::trim)
            .unwrap_or("")
            .to_ascii_lowercase();
        let limit = if video { VIDEO_LIMIT } else { IMAGE_LIMIT };
        let bytes = github::response_bytes(&mut response, limit).await?;
        let mime = if video {
            video_mime(&media_type, &bytes)
        } else {
            image_mime(&bytes)
        }
        .ok_or("The attachment format is unavailable.")?;
        return Ok(json!({"mime":mime,"base64":STANDARD.encode(bytes)}));
    }
    Err("The attachment redirected too many times.".into())
}

fn video_mime(content_type: &str, bytes: &[u8]) -> Option<&'static str> {
    if bytes.get(4..8) == Some(b"ftyp") {
        return Some(if content_type == "video/quicktime" {
            "video/quicktime"
        } else {
            "video/mp4"
        });
    }
    match (content_type, bytes) {
        ("video/webm", [0x1a, 0x45, 0xdf, 0xa3, ..]) => Some("video/webm"),
        ("video/ogg", [b'O', b'g', b'g', b'S', ..]) => Some("video/ogg"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credentials_are_bound_to_the_account_origin_and_exact_linear_upload_origin() {
        let auth = |value| {
            authorization(
                &https(value).unwrap(),
                "https://github.example.test:8443",
                || Some("github-key".into()),
                || Some("linear-key".into()),
            )
            .unwrap()
        };
        assert_eq!(
            auth("https://github.example.test:8443/assets/1").unwrap(),
            "Bearer github-key"
        );
        assert_eq!(
            auth("https://uploads.linear.app/assets/1").unwrap(),
            "linear-key"
        );
        for value in [
            "https://github.example.test/assets/1",
            "https://not-github.example.test:8443/assets/1",
            "https://uploads.linear.app:8443/assets/1",
            "https://uploads.linear.app.example.test/assets/1",
        ] {
            assert!(auth(value).is_none(), "{value}");
        }
        assert!(https("http://uploads.linear.app/assets/1").is_none());
        assert!(https("https://user@uploads.linear.app/assets/1").is_none());
    }

    #[test]
    fn video_payloads_are_returned_only_for_recognized_containers() {
        assert_eq!(video_mime("video/mp4", b"<!doctype html>"), None);
        assert_eq!(
            video_mime("application/octet-stream", b"\0\0\0\x18ftypmp42"),
            Some("video/mp4")
        );
        assert_eq!(
            video_mime("video/quicktime", b"\0\0\0\x18ftypqt  "),
            Some("video/quicktime")
        );
    }
}
