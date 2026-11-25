use crate::model::{Account, Preferences, PullRequest};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::OnceLock,
    time::Duration,
};

const FILE_MAX_AGE: Duration = Duration::from_secs(14 * 86_400);

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Stored {
    pub accounts: Vec<Account>,
    #[serde(deserialize_with = "decode_preferences")]
    pub preferences: Preferences,
    pub pull_requests: Vec<PullRequest>,
    pub bookmarks: BTreeMap<String, BTreeSet<String>>,
    pub synced_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub whats_new_seen_build: Option<String>,
    // Hide recently merged or closed requests while GitHub's search index catches up.
    pub suppressed: BTreeMap<String, i64>,
    pub reviewed: BTreeMap<String, ReviewMark>,
    pub notified: Vec<String>,
}

fn decode_preferences<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Preferences, D::Error> {
    Value::deserialize(deserializer).map(Preferences::decode_saved)
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(untagged)]
pub enum ReviewMark {
    Recent { head: String, until: i64 },
    Legacy(String),
}

impl ReviewMark {
    pub fn suppresses(&self, head: &str, epoch: i64) -> bool {
        matches!(self, Self::Recent { head: saved, until } if saved == head && *until > epoch)
    }
}

pub struct Storage {
    root: Option<PathBuf>,
    read_error: OnceLock<String>,
}

impl Storage {
    pub fn new(root: &Path, demo: bool) -> Self {
        Self {
            root: (!demo).then(|| root.to_owned()),
            read_error: OnceLock::new(),
        }
    }

    pub fn load(&self) -> Result<Stored, String> {
        self.load_or_import(|| None)
    }

    pub fn load_or_import(
        &self,
        legacy_preferences: impl FnOnce() -> Option<Vec<u8>>,
    ) -> Result<Stored, String> {
        let Some(path) = &self.root else {
            return Ok(Stored::default());
        };
        let inbox = path.join("inbox.json");
        match inbox.symlink_metadata() {
            Ok(metadata) if metadata.is_file() => fs::read(&inbox)
                .map_err(|error| self.record_read_error(error))
                .and_then(|bytes| {
                    serde_json::from_slice::<Stored>(&bytes)
                        .map_err(|error| self.record_read_error(error))
                }),
            Ok(_) => Err(self.record_read_error("the inbox path is not a regular file")),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let Some(preferences) = legacy_preferences()
                    .and_then(|bytes| Preferences::decode_legacy(&bytes, cfg!(target_os = "ios")))
                else {
                    return Ok(Stored::default());
                };
                let stored = Stored {
                    preferences,
                    ..Stored::default()
                };
                match private_directory(path).and_then(|()| write(&inbox, &stored, false)) {
                    Ok(()) => Ok(stored),
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => self.load(),
                    Err(error) => Err(self.read_error.get_or_init(|| format!(
                        "Could not import preferences from the previous version: {error}. Check the storage path and restart MergeRight."
                    )).clone()),
                }
            }
            Err(error) => Err(self.record_read_error(error)),
        }
    }

    fn record_read_error(&self, error: impl std::fmt::Display) -> String {
        self.read_error.get_or_init(|| format!(
            "Could not read the local inbox: {error}. Restore a readable copy and restart MergeRight."
        )).clone()
    }

    pub fn read_error(&self) -> Option<&str> {
        self.read_error.get().map(String::as_str)
    }

    pub fn ensure_writable(&self) -> Result<(), String> {
        self.read_error()
            .map_or(Ok(()), |error| Err(error.to_owned()))
    }

    pub fn save(&self, data: &Stored) -> Result<(), String> {
        self.ensure_writable()?;
        let Some(root) = &self.root else {
            return Ok(());
        };
        let save = || {
            private_directory(root)?;
            write(&root.join("inbox.json"), data, true)
        };
        save().map_err(|error| format!("Could not save the local inbox: {error}"))
    }

    fn file_directory(&self, account: &Account) -> Option<PathBuf> {
        Some(self.root.as_ref()?.join("files").join(account_dir(account)))
    }

    pub fn load_files(&self, account: &Account, pr: &PullRequest) -> Option<Vec<Value>> {
        if account.id != pr.account_id {
            return None;
        }
        let directory = self.file_directory(account)?;
        let path = directory.join(file_name(pr)?);
        check_private_directory(self.root.as_ref()?).ok()?;
        check_private_directory(directory.parent()?).ok()?;
        check_private_directory(&directory).ok()?;
        let meta = path.symlink_metadata().ok()?;
        if !meta.is_file() || expired(&meta) {
            let _ = fs::remove_file(path);
            return None;
        }
        let files: Option<Vec<Value>> = fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .filter(|files: &Vec<Value>| {
                files
                    .iter()
                    .all(|file| file["path"].as_str().is_some_and(|path| !path.is_empty()))
            });
        if files.is_none() {
            let _ = fs::remove_file(path);
        }
        files.map(|mut rows| {
            rows.truncate(crate::github::FILE_CAP);
            rows
        })
    }

    pub fn save_files(&self, account: &Account, pr: &PullRequest, files: &[Value]) {
        if account.id != pr.account_id {
            return;
        }
        let Some(directory) = self.file_directory(account) else {
            return;
        };
        let Some(name) = file_name(pr) else { return };
        let save = || {
            private_directory(self.root.as_ref().unwrap())?;
            private_directory(directory.parent().unwrap())?;
            private_directory(&directory)?;
            write(&directory.join(name), files, true)
        };
        // The files can still be rendered if local storage fails.
        let _ = save();
    }

    pub fn remove_files(&self, account: &Account) -> Result<(), String> {
        let Some(directory) = self.file_directory(account) else {
            return Ok(());
        };
        match check_private_directory(self.root.as_ref().unwrap())
            .and_then(|_| check_private_directory(directory.parent().unwrap()))
            .and_then(|_| fs::remove_dir_all(directory))
        {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(format!(
                "Could not remove the account’s cached diffs: {error}"
            )),
        }
    }

    pub fn remove_revision(&self, account: &Account, pr: &PullRequest) {
        if let (Some(directory), Some(name)) = (self.file_directory(account), file_name(pr)) {
            let _ = check_private_directory(self.root.as_ref().unwrap())
                .and_then(|_| check_private_directory(directory.parent().unwrap()))
                .and_then(|_| check_private_directory(&directory))
                .and_then(|_| fs::remove_file(directory.join(name)));
        }
    }

    pub fn prune_files(&self, accounts: &[Account]) {
        let Some(root) = &self.root else { return };
        let files = root.join("files");
        if check_private_directory(root)
            .and_then(|_| check_private_directory(&files))
            .is_err()
        {
            return;
        }
        let keep: BTreeSet<_> = accounts.iter().map(account_dir).collect();
        let Ok(accounts) = fs::read_dir(files) else {
            return;
        };
        for entry in accounts.flatten() {
            let directory = entry.path();
            if !keep.contains(&*entry.file_name().to_string_lossy()) {
                let _ = fs::remove_dir_all(directory);
            } else if check_private_directory(&directory).is_ok() {
                if let Ok(files) = fs::read_dir(directory) {
                    for file in files.flatten() {
                        if file.metadata().is_ok_and(|meta| expired(&meta)) {
                            let _ = fs::remove_file(file.path());
                        }
                    }
                }
            }
        }
    }
}

fn digest(parts: &[&str]) -> String {
    let mut hash = Sha256::new();
    for part in parts {
        hash.update((part.len() as u64).to_be_bytes());
        hash.update(part.as_bytes());
    }
    format!("{:x}", hash.finalize())
}

fn account_dir(account: &Account) -> String {
    digest(&[
        &account.id,
        &account.host,
        &account.login.to_ascii_lowercase(),
    ])
}

fn file_name(pr: &PullRequest) -> Option<String> {
    if pr.updated_sha.is_empty() || pr.base_ref.is_empty() {
        return None;
    }
    Some(format!(
        "{}.json",
        digest(&[&pr.id, &pr.updated_sha, &pr.base_ref])
    ))
}

fn expired(meta: &fs::Metadata) -> bool {
    meta.modified()
        .ok()
        .and_then(|modified| modified.elapsed().ok())
        .is_some_and(|age| age > FILE_MAX_AGE)
}

fn private_directory(path: &Path) -> std::io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)?;
    check_private_directory(path)
}

fn check_private_directory(path: &Path) -> std::io::Result<()> {
    let meta = path.symlink_metadata()?;
    if !meta.is_dir() {
        return Err(std::io::Error::other("The cache path is not a directory"));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o777 != 0o700 {
            fs::set_permissions(path, fs::Permissions::from_mode(0o700))?;
        }
    }
    Ok(())
}

fn write<T: Serialize + ?Sized>(path: &Path, data: &T, replace: bool) -> std::io::Result<()> {
    let directory = path.parent().expect("cache path has a directory");
    let temporary = directory.join(format!(".cache-{}.tmp", uuid::Uuid::new_v4()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let result = (|| {
        let mut file = options.open(&temporary)?;
        serde_json::to_writer(&mut file, data)?;
        file.flush()?;
        file.sync_all()?;
        if replace {
            fs::rename(&temporary, path)
        } else {
            fs::hard_link(&temporary, path)
        }
    })();
    if result.is_err() || !replace {
        let _ = fs::remove_file(temporary);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_preferences_seed_only_a_new_store() {
        let temp = TempDirectory(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let storage = Storage::new(&temp.0, false);
        let invalid = br#"{"wrapLongLines":"invalid"}"#;
        let skipped = storage.load_or_import(|| Some(invalid.to_vec())).unwrap();
        assert_eq!(skipped.preferences, Preferences::default());
        assert!(!temp.0.join("inbox.json").exists());
        let legacy = br#"{
            "pollIntervalSeconds":180,"wrapLongLines":true,"notifyOnCIFailure":false,
            "launchAtLogin":true,"diffLayout":"split","firstDetailTab":"files"
        }"#;
        let imported = storage.load_or_import(|| Some(legacy.to_vec())).unwrap();
        assert_eq!(imported.preferences.poll_interval_seconds, 180);
        assert!(imported.preferences.wrap_long_lines);
        assert!(!imported.preferences.notify_on_ci_failure);
        assert!(!imported.preferences.launch_at_login);
        assert_eq!(imported.preferences.diff_layout, "split");
        assert_eq!(imported.preferences.first_detail_tab, "files");
        assert_eq!(storage.load().unwrap().preferences, imported.preferences);
        assert!(imported.accounts.is_empty());
        assert!(imported.pull_requests.is_empty());
        assert_eq!(
            storage
                .load_or_import(|| panic!("existing inbox must win"))
                .unwrap()
                .preferences,
            imported.preferences
        );

        let racing = Storage::new(&temp.0.join("racing"), false);
        let mut existing = Stored::default();
        existing.preferences.poll_interval_seconds = 210;
        let loaded = racing
            .load_or_import(|| {
                racing.save(&existing).unwrap();
                Some(legacy.to_vec())
            })
            .unwrap();
        assert_eq!(loaded.preferences, existing.preferences);
        assert_eq!(racing.load().unwrap().preferences, existing.preferences);
    }

    #[test]
    fn ios_import_moves_the_legacy_ticket_zoom_to_conversation_zoom() {
        let before = br#"{"ticketZoom":1.3}"#;
        let phone = Preferences::decode_legacy(before, true).unwrap();
        assert_eq!(phone.conversation_zoom, 1.3);
        assert_eq!(phone.ticket_zoom, 1.0);
        let mac = Preferences::decode_legacy(before, false).unwrap();
        assert_eq!(mac.conversation_zoom, 1.0);
        assert_eq!(mac.ticket_zoom, 1.3);
        let kept = Preferences::decode_legacy(br#"{"ticketZoom":1.3,"conversationZoom":1.6}"#, true)
            .unwrap();
        assert_eq!(kept.conversation_zoom, 1.6);
        assert_eq!(kept.ticket_zoom, 1.0);
    }

    #[test]
    fn review_suppression_expires_even_when_the_head_does_not_change() {
        let old: Stored =
            serde_json::from_value(serde_json::json!({"reviewed":{"p":"head"}})).unwrap();
        assert!(!old.reviewed["p"].suppresses("head", 100));
        let recent = ReviewMark::Recent {
            head: "head".into(),
            until: 220,
        };
        let reloaded: ReviewMark =
            serde_json::from_value(serde_json::to_value(recent).unwrap()).unwrap();
        assert!(reloaded.suppresses("head", 219));
        assert!(!reloaded.suppresses("other", 219));
        assert!(!reloaded.suppresses("head", 220));
    }

    use serde_json::json;
    use std::time::SystemTime;

    struct TempDirectory(PathBuf);

    impl Drop for TempDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn sparse_preferences_keep_saved_values_and_ignore_retired_keys_on_restart() {
        let temp = TempDirectory(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        fs::create_dir(&temp.0).unwrap();
        let file = temp.0.join("inbox.json");
        fs::write(
            &file,
            br#"{
            "preferences":{
                "pollIntervalSeconds":42,
                "overdueHours":6.5,
                "mutedRepos":["example/legacy","example/*"],
                "defaultMergeMethod":"rebase",
                "diffLayout":"split",
                "firstDetailTab":"checks",
                "reRequestDismissedReviews":false,
                "notifyOnlyDuringWorkingHours":true,
                "workingHours":{"enabled":true}
            }
        }"#,
        )
        .unwrap();

        let storage = Storage::new(&temp.0, false);
        let loaded = storage.load().unwrap();
        let expected = Preferences {
            poll_interval_seconds: 42,
            overdue_hours: 6.5,
            muted_repos: vec!["example/legacy".into(), "example/*".into()],
            default_merge_method: "rebase".into(),
            diff_layout: "split".into(),
            first_detail_tab: "checks".into(),
            ..Preferences::default()
        };
        assert_eq!(loaded.preferences, expected);
        assert!(loaded.preferences.re_request_stale_reviews);
        storage.save(&loaded).unwrap();
        let replay = Storage::new(&temp.0, false).load().unwrap();
        assert_eq!(replay.preferences, expected);
        let saved = fs::read_to_string(&file).unwrap();
        assert!(!saved.contains("reRequestDismissedReviews") && !saved.contains("workingHours"));
    }

    #[test]
    fn malformed_preferences_reset_only_settings_and_leave_cached_records_intact() {
        let temp = TempDirectory(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        fs::create_dir(&temp.0).unwrap();
        let file = temp.0.join("inbox.json");
        let storage = Storage::new(&temp.0, false);
        let mut inbox = json!({
            "accounts":[{"id":"fixture","host":"github.example.test","login":"viewer","enabled":true}],
            "pullRequests":[{"id":"fixture#1","accountId":"fixture","updatedSha":"head","baseRef":"main"}],
            "bookmarks":{"fixture#1":["src/example.rs"]},
            "syncedAt":123,
            "notified":["fixture#1|comment|2/1"],
        });
        for bad in [
            json!({"pollIntervalSeconds":42,"overdueHours":"soon"}),
            json!({"pollIntervalSeconds":42,"diffLayout":"sideways"}),
            json!({"pollIntervalSeconds":42,"defaultMergeMethod":"fast-forward"}),
            json!({"pollIntervalSeconds":42,"firstDetailTab":"actions"}),
            json!(["wrong shape"]),
            Value::Null,
        ] {
            inbox["preferences"] = bad;
            fs::write(&file, serde_json::to_vec(&inbox).unwrap()).unwrap();
            let loaded = storage.load().unwrap();
            assert_eq!(loaded.preferences, Preferences::default());
            assert_eq!(loaded.accounts[0].id, "fixture");
            assert_eq!(loaded.pull_requests[0].updated_sha, "head");
            assert!(loaded.bookmarks["fixture#1"].contains("src/example.rs"));
            assert_eq!(loaded.synced_at, Some(123));
            assert_eq!(loaded.notified, ["fixture#1|comment|2/1"]);
        }
    }

    #[test]
    fn a_corrupt_inbox_read_reports_the_error_and_leaves_the_file_untouched() {
        let temp = TempDirectory(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        fs::create_dir(&temp.0).unwrap();
        let file = temp.0.join("inbox.json");
        let incomplete = br#"{"preferences":{"pollIntervalSeconds":42},"pullRequests":["#;
        fs::write(&file, incomplete).unwrap();
        let storage = Storage::new(&temp.0, false);
        assert!(storage
            .load()
            .err()
            .unwrap()
            .contains("Could not read the local inbox"));
        assert_eq!(fs::read(&file).unwrap(), incomplete);
    }

    #[cfg(unix)]
    #[test]
    fn an_unavailable_inbox_link_never_becomes_a_new_inbox() {
        let temp = TempDirectory(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        fs::create_dir(&temp.0).unwrap();
        let inbox = temp.0.join("inbox.json");
        let target = temp.0.join("missing.json");
        std::os::unix::fs::symlink(&target, &inbox).unwrap();
        let storage = Storage::new(&temp.0, false);
        assert!(storage.load().is_err());
        assert!(storage.save(&Stored::default()).is_err());
        assert_eq!(fs::read_link(inbox).unwrap(), target);
    }

    #[test]
    fn patch_cache_is_private_account_scoped_and_pruned() {
        let temp = TempDirectory(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let storage = Storage::new(&temp.0, false);
        let account = Account {
            id: "shared-id".into(),
            host: "github.com".into(),
            login: "reviewer".into(),
            ..Account::default()
        };
        let pr = PullRequest {
            id: "pr-with/path#42=".into(),
            account_id: account.id.clone(),
            updated_sha: "a123".into(),
            base_ref: "main".into(),
            ..PullRequest::default()
        };
        let files = vec![json!({"path":"example.txt","patch":"+private"})];
        storage.save_files(&account, &pr, &files);
        assert_eq!(storage.load_files(&account, &pr), Some(files.clone()));
        let other_host = Account {
            host: "github.example.test".into(),
            ..account.clone()
        };
        let other_login = Account {
            login: "other".into(),
            ..account.clone()
        };
        assert!(storage.load_files(&other_host, &pr).is_none());
        assert!(storage.load_files(&other_login, &pr).is_none());
        storage.save_files(&other_host, &pr, &files);
        let directory = storage.file_directory(&account).unwrap();
        let path = directory.join(file_name(&pr).unwrap());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            for entry in [&temp.0, directory.parent().unwrap(), &directory] {
                assert_eq!(
                    entry.metadata().unwrap().permissions().mode() & 0o777,
                    0o700
                );
            }
            assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        }
        let old = SystemTime::now() - FILE_MAX_AGE - Duration::from_secs(1);
        fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_times(fs::FileTimes::new().set_modified(old))
            .unwrap();
        storage.prune_files(std::slice::from_ref(&account));
        assert!(!path.exists());
        assert!(!storage.file_directory(&other_host).unwrap().exists());

        storage.save_files(&account, &pr, &files);
        fs::write(&path, "{}").unwrap();
        assert!(storage.load_files(&account, &pr).is_none());
        assert!(!path.exists());
    }
}

#[cfg(all(
    any(
        target_os = "macos",
        target_os = "ios",
        target_os = "linux",
        target_os = "windows"
    ),
    not(test)
))]
const SERVICE: &str = "app.mergeright.tauri.token";
pub const LINEAR: &str = "linear";

// Unit tests use an in-memory store per test thread. The real functions use the login
// Keychain under the same service as an installed app: tests would read and overwrite its
// credentials, and each rebuilt test binary triggers a Keychain access prompt that blocks
// every test behind the Security framework's lock.
#[cfg(test)]
thread_local! {
    static TEST_SECRETS: std::cell::RefCell<std::collections::HashMap<String, String>> = Default::default();
}

#[cfg(test)]
pub fn secret(id: &str) -> Option<String> {
    TEST_SECRETS.with(|secrets| secrets.borrow().get(id).cloned())
}

#[cfg(test)]
pub fn save_secret(id: &str, token: &str) -> Result<(), String> {
    TEST_SECRETS.with(|secrets| secrets.borrow_mut().insert(id.into(), token.into()));
    Ok(())
}

#[cfg(test)]
pub fn remove_secret(id: &str) -> Result<(), String> {
    TEST_SECRETS.with(|secrets| secrets.borrow_mut().remove(id));
    Ok(())
}

#[cfg(all(any(target_os = "macos", target_os = "ios"), not(test)))]
pub fn secret(id: &str) -> Option<String> {
    security_framework::passwords::get_generic_password(SERVICE, id)
        .ok()
        .and_then(|token| String::from_utf8(token).ok())
}

#[cfg(not(any(
    target_os = "macos",
    target_os = "ios",
    target_os = "linux",
    target_os = "windows",
    test
)))]
pub fn secret(_: &str) -> Option<String> {
    None
}

#[cfg(all(target_os = "macos", not(test)))]
pub fn save_secret(id: &str, token: &str) -> Result<(), String> {
    security_framework::passwords::set_generic_password(SERVICE, id, token.as_bytes())
        .map_err(|error| format!("Could not save the credential to Keychain: {error}"))
}

#[cfg(all(target_os = "ios", not(test)))]
pub fn save_secret(id: &str, token: &str) -> Result<(), String> {
    use security_framework::{
        access_control::{ProtectionMode, SecAccessControl},
        passwords::{set_generic_password, set_generic_password_options, PasswordOptions},
    };

    let result = if secret(id).is_some() {
        set_generic_password(SERVICE, id, token.as_bytes())
    } else {
        // iOS background refresh runs while the phone may be locked.
        SecAccessControl::create_with_protection(
            Some(ProtectionMode::AccessibleAfterFirstUnlockThisDeviceOnly),
            0,
        )
        .and_then(|access| {
            let mut options = PasswordOptions::new_generic_password(SERVICE, id);
            options.set_access_control(access);
            set_generic_password_options(token.as_bytes(), options)
        })
    };
    result.map_err(|error| format!("Could not save the credential to Keychain: {error}"))
}

#[cfg(not(any(
    target_os = "macos",
    target_os = "ios",
    target_os = "linux",
    target_os = "windows",
    test
)))]
pub fn save_secret(_: &str, _: &str) -> Result<(), String> {
    Err("No credential store is configured for this platform.".into())
}

#[cfg(all(any(target_os = "macos", target_os = "ios"), not(test)))]
pub fn remove_secret(id: &str) -> Result<(), String> {
    use security_framework::passwords::delete_generic_password;
    match delete_generic_password(SERVICE, id) {
        Ok(()) => Ok(()),
        Err(error) if error.code() == -25300 => Ok(()),
        Err(error) => Err(format!(
            "Could not remove the credential from Keychain: {error}"
        )),
    }
}

#[cfg(not(any(
    target_os = "macos",
    target_os = "ios",
    target_os = "linux",
    target_os = "windows",
    test
)))]
pub fn remove_secret(_: &str) -> Result<(), String> {
    Ok(())
}

#[cfg(all(target_os = "windows", not(test)))]
pub fn secret(id: &str) -> Option<String> {
    keyring::Entry::new(SERVICE, id)
        .and_then(|entry| entry.get_password())
        .ok()
}

#[cfg(all(target_os = "windows", not(test)))]
pub fn save_secret(id: &str, token: &str) -> Result<(), String> {
    keyring::Entry::new(SERVICE, id)
        .and_then(|entry| entry.set_password(token))
        .map_err(|error| {
            format!("Could not save the credential to Windows Credential Manager: {error}")
        })
}

#[cfg(all(target_os = "windows", not(test)))]
pub fn remove_secret(id: &str) -> Result<(), String> {
    match keyring::Entry::new(SERVICE, id).and_then(|entry| entry.delete_credential()) {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(format!(
            "Could not remove the credential from Windows Credential Manager: {error}"
        )),
    }
}

#[cfg(all(target_os = "linux", not(test)))]
pub use linux_secrets::{remove_secret, save_secret, secret};

#[cfg(all(target_os = "linux", not(test)))]
mod linux_secrets {
    use super::SERVICE;
    use gtk::gio::Cancellable;
    use libsecret::{Schema, SchemaAttributeType, SchemaFlags};

    fn schema() -> Schema {
        Schema::new(
            SERVICE,
            SchemaFlags::NONE,
            [("account", SchemaAttributeType::String)].into(),
        )
    }

    pub fn secret(id: &str) -> Option<String> {
        libsecret::password_lookup_sync(
            Some(&schema()),
            [("account", id)].into(),
            Cancellable::NONE,
        )
        .ok()
        .flatten()
        .map(|token| token.to_string())
    }

    pub fn save_secret(id: &str, token: &str) -> Result<(), String> {
        libsecret::password_store_sync(
            Some(&schema()),
            [("account", id)].into(),
            Some(libsecret::COLLECTION_DEFAULT.as_str()),
            "MergeRight provider token",
            token,
            Cancellable::NONE,
        )
        .map_err(|error| format!("Could not save the credential to the system keyring: {error}"))
    }

    pub fn remove_secret(id: &str) -> Result<(), String> {
        libsecret::password_clear_sync(Some(&schema()), [("account", id)].into(), Cancellable::NONE)
            .map_err(|error| {
                format!("Could not remove the credential from the system keyring: {error}")
            })
    }
}
