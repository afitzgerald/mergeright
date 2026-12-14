use crate::{
    github,
    model::{now as epoch, Account},
    platform::CredentialRenewal,
    storage,
};
use reqwest::{header, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    future::Future,
    sync::{Arc, Mutex as SyncMutex},
    time::Duration,
};
use tokio::{
    sync::{Mutex, OwnedMutexGuard},
    time::Instant,
};
use url::Url;

const DEVICE_CODE_URL: &str = "https://github.com/login/device/code";
const TOKEN_URL: &str = "https://github.com/login/oauth/access_token";
const DEVICE_PREFIX: &str = "mergeright-github-device-v1:";
const RECONNECT: &str = "Sign in to this GitHub account again in Settings to renew device access.";
const INVALID_TOKEN_RESPONSE: &str = "GitHub returned incomplete device sign-in credentials.";

pub fn client_id() -> Option<String> {
    std::env::var("MERGERIGHT_GITHUB_CLIENT_ID")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            option_env!("MERGERIGHT_GITHUB_CLIENT_ID")
                .filter(|value| !value.trim().is_empty())
                .map(str::to_owned)
        })
        .map(|value| value.trim().to_owned())
}

#[derive(Deserialize, Serialize)]
pub struct DeviceCredential {
    client_id: String,
    pub access_token: String,
    rotation: Option<Rotation>,
}

#[derive(Deserialize, Serialize)]
struct Rotation {
    access_expires_at: i64,
    refresh_token: String,
    refresh_expires_at: i64,
}

fn nonempty<'a>(body: &'a Value, key: &str) -> Option<&'a str> {
    body[key].as_str().filter(|value| !value.trim().is_empty())
}

impl DeviceCredential {
    fn from_response(body: &Value, client_id: String, issued_after: i64) -> Result<Self, String> {
        let access_token = nonempty(body, "access_token").ok_or(INVALID_TOKEN_RESPONSE)?;
        let expires_at = |key: &str| {
            body[key]
                .as_i64()
                .filter(|seconds| *seconds > 0)
                .and_then(|seconds| issued_after.checked_add(seconds))
                .ok_or(INVALID_TOKEN_RESPONSE)
        };
        let rotation = if ["expires_in", "refresh_token", "refresh_token_expires_in"]
            .iter()
            .all(|key| body.get(key).is_none())
        {
            None
        } else {
            Some(Rotation {
                access_expires_at: expires_at("expires_in")?,
                refresh_token: nonempty(body, "refresh_token")
                    .ok_or(INVALID_TOKEN_RESPONSE)?
                    .to_owned(),
                refresh_expires_at: expires_at("refresh_token_expires_in")?,
            })
        };
        Ok(Self {
            client_id,
            access_token: access_token.to_owned(),
            rotation,
        })
    }

    pub fn encode(&self) -> Result<String, String> {
        serde_json::to_string(self)
            .map(|value| format!("{DEVICE_PREFIX}{value}"))
            .map_err(|_| "Could not encode GitHub device credentials.".into())
    }

    fn expired(&self, now: i64) -> Option<&Rotation> {
        self.rotation
            .as_ref()
            .filter(|rotation| rotation.access_expires_at <= now)
    }
}

#[derive(Default)]
pub struct Credentials {
    accounts: SyncMutex<HashMap<String, Arc<Mutex<CredentialSlot>>>>,
    attempts: SyncMutex<HashMap<String, Arc<Mutex<DeviceAttempt>>>>,
}

#[derive(Default)]
pub struct CredentialSlot {
    // If the OS store transiently fails after a successful rotation, retry saving this pair
    // on the next use. GitHub has already invalidated the pair still on disk.
    unsaved: Option<DeviceCredential>,
}

impl CredentialSlot {
    /// Called while holding the account lock, after a replacement or removal succeeds.
    pub fn clear_pending(&mut self) {
        self.unsaved = None;
    }

    fn persist(
        &mut self,
        id: &str,
        save: impl FnOnce(&str, &str) -> Result<(), String>,
    ) -> Result<(), String> {
        if let Some(credential) = &self.unsaved {
            save(id, &credential.encode()?)?;
            self.clear_pending();
        }
        Ok(())
    }
}

impl Credentials {
    pub async fn lock(&self, id: &str) -> OwnedMutexGuard<CredentialSlot> {
        let slot = self
            .accounts
            .lock()
            .expect("GitHub credential locks")
            .entry(id.to_owned())
            .or_default()
            .clone();
        slot.lock_owned().await
    }

    pub async fn token(&self, account: &Account) -> Result<Option<String>, String> {
        self.token_with(
            account,
            client_id(),
            storage::secret,
            storage::save_secret,
            refresh,
        )
        .await
    }

    async fn token_with<R, F>(
        &self,
        account: &Account,
        configured_client: Option<String>,
        load: impl FnOnce(&str) -> Option<String>,
        save: impl Fn(&str, &str) -> Result<(), String> + Send + 'static,
        exchange: R,
    ) -> Result<Option<String>, String>
    where
        R: FnOnce(String, String) -> F + Send + 'static,
        F: Future<Output = Result<DeviceCredential, String>> + Send,
    {
        // Reject obsolete host records before accessing a credential, even if the credential
        // happens to be a raw token. A legacy enterprise account is never remapped to GitHub.com.
        github::github_dot_com(&account.host)?;
        let mut slot = self.lock(&account.id).await;
        slot.persist(&account.id, &save)?;
        let Some(saved) = load(&account.id) else {
            return Ok(None);
        };
        let Some(encoded) = saved.strip_prefix(DEVICE_PREFIX) else {
            return Ok(Some(saved));
        };
        let credential: DeviceCredential = serde_json::from_str(encoded).map_err(|_| RECONNECT)?;
        let now = epoch();
        let Some(rotation) = credential.expired(now) else {
            return Ok(Some(credential.access_token));
        };
        if rotation.refresh_expires_at <= now
            || configured_client.as_deref() != Some(credential.client_id.as_str())
        {
            return Err(RECONNECT.into());
        }
        let refresh_token = rotation.refresh_token.clone();
        let account_id = account.id.clone();
        let renewal = CredentialRenewal::begin();
        // A cancelled UI request or an expired background sync must not interrupt rotation
        // between GitHub consuming the old refresh token and us saving the new pair.
        tokio::spawn(async move {
            let _renewal = renewal;
            let refreshed = exchange(credential.client_id, refresh_token).await?;
            let access = refreshed.access_token.clone();
            slot.unsaved = Some(refreshed);
            slot.persist(&account_id, save)?;
            Ok(Some(access))
        })
        .await
        .map_err(|_| "GitHub device credential renewal was interrupted.")?
    }

    pub async fn request_code(&self, host: &str, client_id: &str) -> Result<Value, String> {
        let host = github::github_dot_com(host)?;
        let (status, body) = post(
            DEVICE_CODE_URL,
            &[
                ("client_id", client_id),
                ("scope", "repo read:org read:user"),
            ],
        )
        .await?;
        if !status.is_success() || body.get("error").is_some() {
            return Err("GitHub could not start device sign-in. Check the configured client ID and that device flow is enabled.".into());
        }
        let invalid = "GitHub returned an invalid device code response.";
        let code = nonempty(&body, "device_code").ok_or(invalid)?;
        let user_code = nonempty(&body, "user_code").ok_or(invalid)?;
        let uri = nonempty(&body, "verification_uri")
            .or_else(|| nonempty(&body, "verification_url"))
            .and_then(|value| Url::parse(value).ok())
            .filter(|url| {
                url.origin().ascii_serialization() == host
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.path() == "/login/device"
            })
            .ok_or(invalid)?;
        let interval = positive_seconds(&body, "interval", 5).ok_or(invalid)?;
        let lifetime = positive_seconds(&body, "expires_in", 900).ok_or(invalid)?;
        let now = Instant::now();
        let attempt = DeviceAttempt {
            client_id: client_id.to_owned(),
            interval,
            next_poll: now.checked_add(interval).ok_or(invalid)?,
            expires: now.checked_add(lifetime).ok_or(invalid)?,
        };
        let mut attempts = self.attempts.lock().expect("GitHub device attempts");
        attempts.retain(|_, attempt| {
            attempt
                .try_lock()
                .map_or(true, |attempt| attempt.expires > now)
        });
        attempts.insert(code.to_owned(), Arc::new(Mutex::new(attempt)));
        Ok(
            json!({"device_code": code, "user_code": user_code, "verification_uri": uri.as_str(),
            "interval": interval.as_secs(), "expires_in": lifetime.as_secs()}),
        )
    }

    pub async fn poll_code(
        &self,
        host: &str,
        client_id: &str,
        code: &str,
    ) -> Result<DevicePoll, String> {
        github::github_dot_com(host)?;
        let attempt = self
            .attempts
            .lock()
            .expect("GitHub device attempts")
            .get(code)
            .cloned();
        let Some(attempt) = attempt else {
            return Ok(DevicePoll::Status(json!({"error":"expired_token"})));
        };
        let Ok(mut attempt) = attempt.try_lock() else {
            return Ok(DevicePoll::Status(json!({"error":"authorization_pending"})));
        };
        if attempt.expires <= Instant::now() || attempt.client_id != client_id {
            return Ok(DevicePoll::Status(json!({"error":"expired_token"})));
        }
        if !attempt.begin_poll(Instant::now()) {
            return Ok(DevicePoll::Status(json!({"error":"authorization_pending"})));
        }
        let started = epoch();
        let (status, body) = post(
            TOKEN_URL,
            &[
                ("client_id", client_id),
                ("device_code", code),
                ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
            ],
        )
        .await?;
        match body["error"].as_str() {
            Some("authorization_pending") => {
                Ok(DevicePoll::Status(json!({"error":"authorization_pending"})))
            }
            Some("slow_down") => {
                attempt.slow_down(Instant::now(), body["interval"].as_u64());
                Ok(DevicePoll::Status(
                    json!({"error":"slow_down", "interval":attempt.interval.as_secs()}),
                ))
            }
            error => {
                self.attempts
                    .lock()
                    .expect("GitHub device attempts")
                    .remove(code);
                // Mark expired as well: a caller can already hold an Arc to this attempt.
                attempt.expires = Instant::now();
                match error {
                    Some("expired_token" | "token_expired") => {
                        Ok(DevicePoll::Status(json!({"error":"expired_token"})))
                    }
                    Some("access_denied") => {
                        Ok(DevicePoll::Status(json!({"error":"access_denied"})))
                    }
                    None if status.is_success() => {
                        DeviceCredential::from_response(&body, client_id.to_owned(), started)
                            .map(DevicePoll::Authorized)
                    }
                    _ => Err(
                        "GitHub rejected the device sign-in request. Start sign-in again.".into(),
                    ),
                }
            }
        }
    }
}

struct DeviceAttempt {
    client_id: String,
    interval: Duration,
    next_poll: Instant,
    expires: Instant,
}

impl DeviceAttempt {
    fn begin_poll(&mut self, now: Instant) -> bool {
        if now < self.next_poll {
            return false;
        }
        self.next_poll = now.checked_add(self.interval).unwrap_or(self.expires);
        true
    }

    fn slow_down(&mut self, now: Instant, server_interval: Option<u64>) {
        self.interval = self
            .interval
            .saturating_add(Duration::from_secs(5))
            .max(Duration::from_secs(server_interval.unwrap_or_default()));
        self.next_poll = now.checked_add(self.interval).unwrap_or(self.expires);
    }
}

fn positive_seconds(body: &Value, key: &str, default: u64) -> Option<Duration> {
    let seconds = body.get(key).map_or(Some(default), Value::as_u64)?;
    (seconds > 0).then(|| Duration::from_secs(seconds))
}

pub enum DevicePoll {
    Authorized(DeviceCredential),
    Status(Value),
}

async fn post(url: &'static str, fields: &[(&str, &str)]) -> Result<(StatusCode, Value), String> {
    let form = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(fields.iter().copied())
        .finish();
    let mut response = github::client()?
        .post(url)
        .header(header::ACCEPT, "application/json")
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(form)
        .send()
        .await
        .map_err(|_| "Could not connect to GitHub device sign-in.")?;
    let status = response.status();
    let bytes = github::response_bytes(&mut response, 16 * 1024).await?;
    let body = serde_json::from_slice(&bytes).map_err(|_| {
        format!("GitHub returned an invalid device sign-in response (HTTP {status}).")
    })?;
    Ok((status, body))
}

async fn refresh(client_id: String, refresh_token: String) -> Result<DeviceCredential, String> {
    let started = epoch();
    let (status, body) = post(
        TOKEN_URL,
        &[
            ("client_id", &client_id),
            ("grant_type", "refresh_token"),
            ("refresh_token", &refresh_token),
        ],
    )
    .await?;
    let error = body["error"].as_str();
    // These mean the stored pair can never work again; retrying only repeats the failure.
    if matches!(
        error,
        Some("bad_refresh_token" | "unauthorized_client" | "incorrect_client_credentials")
    ) {
        return Err(RECONNECT.into());
    }
    if !status.is_success() || error.is_some() {
        let detail = error.map_or(String::new(), |code| format!(", {code}"));
        return Err(format!("GitHub could not renew device access (HTTP {status}{detail}). Try again or sign in again in Settings."));
    }
    let credential = DeviceCredential::from_response(&body, client_id, started)?;
    if credential.rotation.is_none() {
        return Err(INVALID_TOKEN_RESPONSE.into());
    }
    Ok(credential)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn rotating(
        client_id: &str,
        access: &str,
        refresh: &str,
        issued_after: i64,
    ) -> DeviceCredential {
        DeviceCredential::from_response(
            &json!({
                "access_token": access, "expires_in": 60,
                "refresh_token": refresh, "refresh_token_expires_in": 600,
            }),
            client_id.to_owned(),
            issued_after,
        )
        .unwrap()
    }

    fn account(host: &str) -> Account {
        Account {
            id: "account-id".into(),
            host: host.into(),
            login: "octocat".into(),
            display_name: String::new(),
            avatar_url: String::new(),
            enabled: true,
        }
    }

    #[test]
    fn token_response_keeps_deadlines_and_only_accepts_complete_rotation_metadata() {
        let credential = rotating("client", "access", "refresh", 100);
        assert!(credential.expired(159).is_none());
        let rotation = credential.expired(160).unwrap();
        assert_eq!(rotation.refresh_expires_at, 700);
        assert_eq!(rotation.refresh_token, "refresh");
        assert!(DeviceCredential::from_response(
            &json!({"access_token":"access","expires_in":60}),
            "client".into(),
            100,
        )
        .is_err());
        let legacy = DeviceCredential::from_response(
            &json!({"access_token":"access"}),
            "client".into(),
            100,
        )
        .unwrap();
        assert!(legacy.expired(i64::MAX).is_none());
    }

    #[tokio::test]
    async fn legacy_raw_token_is_unchanged_and_enterprise_secret_is_never_loaded() {
        let credentials = Credentials::default();
        let public = credentials
            .token_with(
                &account("https://github.com"),
                None,
                |_| Some("github_pat_legacy".into()),
                |_, _| panic!("must not write a legacy token"),
                |_, _| async { panic!("must not refresh a legacy token") },
            )
            .await;
        assert_eq!(public, Ok(Some("github_pat_legacy".into())));
        let enterprise = credentials
            .token_with(
                &account("https://github.example.com"),
                Some("client".into()),
                |_| panic!("must not read an enterprise credential"),
                |_, _| panic!("must not write an enterprise credential"),
                |_, _| async { panic!("must not send an enterprise credential upstream") },
            )
            .await;
        assert!(enterprise.is_err());
    }

    #[tokio::test]
    async fn restart_after_expiry_serializes_rotation_and_persists_both_tokens() {
        let before_restart = rotating("client", "old-access", "old-refresh", epoch() - 90)
            .encode()
            .unwrap();
        let saved = Arc::new(SyncMutex::new(before_restart));
        let exchanges = Arc::new(AtomicUsize::new(0));
        let account = account("https://github.com");
        let restarted = Arc::new(Credentials::default());
        let token = |credentials: Arc<Credentials>| {
            let read = saved.clone();
            let write = saved.clone();
            let exchanges = exchanges.clone();
            let account = account.clone();
            async move {
                credentials
                    .token_with(
                        &account,
                        Some("client".into()),
                        move |_| Some(read.lock().unwrap().clone()),
                        move |_, entry| {
                            *write.lock().unwrap() = entry.to_owned();
                            Ok(())
                        },
                        move |client, refresh| async move {
                            assert_eq!(client, "client");
                            assert_eq!(refresh, "old-refresh");
                            exchanges.fetch_add(1, Ordering::SeqCst);
                            tokio::task::yield_now().await;
                            Ok(rotating("client", "new-access", "new-refresh", epoch()))
                        },
                    )
                    .await
            }
        };
        let (first, second) = tokio::join!(token(restarted.clone()), token(restarted));
        assert_eq!(first, Ok(Some("new-access".into())));
        assert_eq!(first, second);
        assert_eq!(exchanges.load(Ordering::SeqCst), 1);
        let persisted = saved.lock().unwrap().clone();
        let credential: DeviceCredential =
            serde_json::from_str(persisted.strip_prefix(DEVICE_PREFIX).unwrap()).unwrap();
        assert_eq!(credential.access_token, "new-access");
        assert_eq!(credential.rotation.unwrap().refresh_token, "new-refresh");
        assert_eq!(token(Arc::new(Credentials::default())).await, first);
        assert_eq!(exchanges.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn expired_refresh_or_changed_client_requires_sign_in() {
        let credentials = Credentials::default();
        let account = account("https://github.com");
        for (issued, client) in [
            (epoch() - 601, "client"),
            (epoch() - 61, "different-client"),
        ] {
            let saved = rotating("client", "access", "refresh", issued)
                .encode()
                .unwrap();
            let result = credentials
                .token_with(
                    &account,
                    Some(client.into()),
                    |_| Some(saved),
                    |_, _| panic!("must not change the store"),
                    |_, _| async { panic!("must not try to refresh") },
                )
                .await;
            assert_eq!(result, Err(RECONNECT.into()));
        }
    }

    #[tokio::test]
    async fn store_failure_retries_persisting_the_new_pair_without_reexchange() {
        let credentials = Credentials::default();
        let account = account("https://github.com");
        let old = rotating("client", "old-access", "old-refresh", epoch() - 90)
            .encode()
            .unwrap();
        let result = credentials
            .token_with(
                &account,
                Some("client".into()),
                |_| Some(old.clone()),
                |_, _| Err("credential store locked".into()),
                |_, _| async { Ok(rotating("client", "new-access", "new-refresh", epoch())) },
            )
            .await;
        assert_eq!(result, Err("credential store locked".into()));
        let saved = Arc::new(SyncMutex::new(old));
        let read = saved.clone();
        let result = credentials
            .token_with(
                &account,
                Some("client".into()),
                move |_| Some(read.lock().unwrap().clone()),
                move |_, entry| {
                    *saved.lock().unwrap() = entry.to_owned();
                    Ok(())
                },
                |_, _| async { panic!("must retry saving before refreshing again") },
            )
            .await;
        assert_eq!(result, Ok(Some("new-access".into())));
    }

    #[tokio::test]
    async fn cancellation_does_not_abandon_a_rotation() {
        let credentials = Arc::new(Credentials::default());
        let account = account("https://github.com");
        let old = rotating("client", "old-access", "old-refresh", epoch() - 90)
            .encode()
            .unwrap();
        let saved = Arc::new(SyncMutex::new(old));
        let (started, exchanging) = tokio::sync::oneshot::channel();
        let (finish, ready) = tokio::sync::oneshot::channel();
        let caller = tokio::spawn({
            let credentials = credentials.clone();
            let account = account.clone();
            let read = saved.clone();
            let write = saved.clone();
            async move {
                credentials
                    .token_with(
                        &account,
                        Some("client".into()),
                        move |_| Some(read.lock().unwrap().clone()),
                        move |_, entry| {
                            *write.lock().unwrap() = entry.to_owned();
                            Ok(())
                        },
                        |_, _| async {
                            started.send(()).unwrap();
                            ready.await.unwrap();
                            Ok(rotating("client", "new-access", "new-refresh", epoch()))
                        },
                    )
                    .await
            }
        });
        exchanging.await.unwrap();
        caller.abort();
        assert!(caller.await.unwrap_err().is_cancelled());
        finish.send(()).unwrap();
        let _guard = credentials.lock(&account.id).await;
        assert!(saved.lock().unwrap().contains("new-refresh"));
    }

    #[tokio::test(start_paused = true)]
    async fn device_polls_do_not_reach_github_before_the_first_interval() {
        let credentials = Credentials::default();
        let issued = Instant::now();
        let interval = Duration::from_secs(5);
        let attempt = Arc::new(Mutex::new(DeviceAttempt {
            client_id: "client".into(),
            interval,
            next_poll: issued + interval,
            expires: issued + Duration::from_secs(900),
        }));
        credentials
            .attempts
            .lock()
            .unwrap()
            .insert("code".into(), attempt.clone());
        let result = credentials
            .poll_code("https://github.com", "client", "code")
            .await
            .unwrap();
        assert!(
            matches!(result, DevicePoll::Status(body) if body["error"] == "authorization_pending")
        );
        let mut attempt = attempt.lock().await;
        assert!(attempt.begin_poll(issued + interval));
        assert!(!attempt.begin_poll(issued + interval));
        attempt.slow_down(issued + interval, Some(11));
        assert_eq!(attempt.interval, Duration::from_secs(11));
        assert!(!attempt.begin_poll(issued + Duration::from_secs(15)));
        assert!(attempt.begin_poll(issued + Duration::from_secs(16)));
    }
}
