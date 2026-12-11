use crate::model::{
    decode_legacy_accounts, Account, InboxOmissions, MergeOutcome, Preferences, PullRequest,
    SavedFilter,
};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        OnceLock,
    },
    time::Duration,
};

const FILE_MAX_AGE: Duration = Duration::from_secs(14 * 86_400);

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeAttempt {
    pub attempt_id: String,
    pub host: String,
    pub account_id: String,
    pub repo: String,
    pub number: u32,
    pub node_id: String,
    pub head: String,
    pub outcome: MergeOutcome,
    pub affected: Vec<u32>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Stored {
    pub accounts: Vec<Account>,
    #[serde(deserialize_with = "decode_preferences")]
    pub preferences: Preferences,
    pub pull_requests: Vec<PullRequest>,
    pub inbox_omissions: BTreeMap<String, InboxOmissions>,
    pub bookmarks: BTreeMap<String, BTreeSet<String>>,
    pub saved_filters: Vec<SavedFilter>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub filter_order: Vec<String>,
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    pub hidden_builtin_filters: BTreeSet<String>,
    pub synced_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub whats_new_seen_build: Option<String>,
    // Hide recently closed requests while GitHub's search index catches up.
    pub suppressed: BTreeMap<String, i64>,
    // A merge is terminal, even if a later inbox response still says OPEN.
    #[serde(skip_serializing_if = "BTreeSet::is_empty")]
    pub merged_pulls: BTreeSet<(String, String)>,
    pub merge_requests: BTreeMap<String, MergeAttempt>,
    pub reviewed: BTreeMap<String, ReviewMark>,
    pub notified: Vec<String>,
    /// Set once the store has held an account, added here or imported. Removing every account
    /// also clears the synced time and the pull requests, so without this the store would look
    /// blank again and take the native accounts back, with their tokens already deleted.
    pub had_accounts: bool,
}

impl MergeAttempt {
    pub fn overlaps(&self, other: &Self) -> bool {
        self.host.eq_ignore_ascii_case(&other.host)
            && self.repo.eq_ignore_ascii_case(&other.repo)
            && self.outcome.active()
            && self.affected.iter().any(|pr| other.affected.contains(pr))
    }
}

impl Stored {
    pub fn knows_merge(&self, pr: &PullRequest) -> bool {
        self.merged_pulls.contains(&merge_key(&self.accounts, pr))
    }

    pub fn remember_merge(&mut self, pr: &PullRequest) {
        self.merged_pulls.insert(merge_key(&self.accounts, pr));
    }

    pub fn apply_merge_requests(&mut self) {
        self.merged_pulls.extend(
            self.pull_requests
                .iter()
                .filter(|pr| pr.state == "merged")
                .map(|pr| merge_key(&self.accounts, pr)),
        );
        self.pull_requests
            .retain(|pr| !self.merged_pulls.contains(&merge_key(&self.accounts, pr)));
        self.merge_requests.retain(|id, attempt| {
            !self.merged_pulls.contains(&(
                attempt.host.to_ascii_lowercase(),
                if attempt.node_id.is_empty() { id.clone() } else { attempt.node_id.clone() },
            ))
        });
        for pr in &mut self.pull_requests {
            pr.merge_request = self
                .merge_requests
                .get(&pr.id)
                .map(|request| request.outcome.clone());
        }
    }

    /// A store that has never held an account, a bookmark or a synced inbox. It is still the
    /// blank one the app made on first launch, so nothing in it is the user's yet.
    fn is_pristine(&self) -> bool {
        !self.had_accounts
            && self.accounts.is_empty()
            && self.pull_requests.is_empty()
            && self.bookmarks.is_empty()
            && self.synced_at.is_none()
    }

    /// Fills a blank store from the native app. Accounts are taken whenever there are any.
    /// Preferences are taken only while they are still the defaults. Returns whether anything
    /// changed, so an import that finds nothing new writes nothing.
    fn seed(
        &mut self,
        preferences: impl FnOnce() -> Option<Preferences>,
        accounts: Vec<Account>,
    ) -> bool {
        let mut changed = false;
        // The native preferences are not even read once the user has changed these ones.
        if self.preferences == Preferences::default() {
            if let Some(preferences) = preferences().filter(|saved| *saved != self.preferences) {
                self.preferences = preferences;
                changed = true;
            }
        }
        if !accounts.is_empty() {
            self.accounts = accounts;
            self.had_accounts = true;
            changed = true;
        }
        changed
    }
}

fn merge_key(accounts: &[Account], pr: &PullRequest) -> (String, String) {
    let host = accounts
        .iter()
        .find(|account| account.id == pr.account_id)
        .map(|account| account.host.to_ascii_lowercase())
        .unwrap_or_default();
    let id = if pr.node_id.is_empty() { &pr.id } else { &pr.node_id };
    (host, id.clone())
}

fn decode_preferences<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Preferences, D::Error> {
    Value::deserialize(deserializer).map(Preferences::decode_saved)
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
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
    /// The last save of the inbox failed, so the file may be older than the inbox in memory.
    unsaved: AtomicBool,
}

impl Storage {
    pub fn new(root: &Path, demo: bool) -> Self {
        Self {
            root: (!demo).then(|| root.to_owned()),
            read_error: OnceLock::new(),
            unsaved: AtomicBool::new(false),
        }
    }

    pub fn load(&self) -> Result<Stored, String> {
        self.load_or_import(|| None)
    }

    pub fn load_or_import(
        &self,
        legacy_preferences: impl FnOnce() -> Option<Vec<u8>>,
    ) -> Result<Stored, String> {
        self.load_or_import_with(legacy_preferences, Vec::new)
    }

    /// Loads the store. When there is none yet, or only the blank one a first launch made,
    /// seeds it from the previous native app: its preferences, its account list, and its Linear
    /// key. Its GitHub tokens need no copy, because an imported account keeps the native app's
    /// Keychain account name as its id. `legacy_accounts` is only called when there is a store
    /// to seed, so a plain `load` never reaches the Keychain.
    pub fn load_or_import_with(
        &self,
        legacy_preferences: impl FnOnce() -> Option<Vec<u8>>,
        legacy_accounts: impl FnOnce() -> Vec<Account>,
    ) -> Result<Stored, String> {
        let Some(path) = &self.root else {
            return Ok(Stored::default());
        };
        let inbox = path.join("inbox.json");
        match inbox.symlink_metadata() {
            Ok(metadata) if metadata.is_file() => {
                let mut stored = fs::read(&inbox)
                    .map_err(|error| self.record_read_error(error))
                    .and_then(|bytes| {
                        serde_json::from_slice::<Stored>(&bytes)
                            .map_err(|error| self.record_read_error(error))
                    })?;
                if !stored.accounts.is_empty() {
                    stored.had_accounts = true;
                }
                // A store made before the native data could be imported, and blank since,
                // still takes it. Once it has held an account or synced, it is the user's.
                // The import is best effort: a store that read fine is never made unreadable
                // because the import could not be written.
                if stored.is_pristine() {
                    let mut seeded = stored.clone();
                    let found = seeded.seed(
                        || {
                            legacy_preferences().and_then(|bytes| {
                                Preferences::decode_legacy(&bytes, cfg!(target_os = "ios"))
                            })
                        },
                        legacy_accounts(),
                    );
                    if found && write(&inbox, &seeded, true).is_ok() {
                        import_linear_key();
                        stored = seeded;
                    }
                }
                Ok(stored)
            }
            Ok(_) => Err(self.record_read_error("the inbox path is not a regular file")),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let mut stored = Stored::default();
                let found = stored.seed(
                    || {
                            legacy_preferences().and_then(|bytes| {
                                Preferences::decode_legacy(&bytes, cfg!(target_os = "ios"))
                            })
                        },
                    legacy_accounts(),
                );
                if !found {
                    return Ok(stored);
                }
                match private_directory(path).and_then(|()| write(&inbox, &stored, false)) {
                    Ok(()) => {
                        import_linear_key();
                        Ok(stored)
                    }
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
        let result = self.write_inbox(data);
        self.unsaved.store(result.is_err(), Ordering::Relaxed);
        result
    }

    pub fn unsaved(&self) -> bool {
        self.unsaved.load(Ordering::Relaxed)
    }

    fn write_inbox(&self, data: &Stored) -> Result<(), String> {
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

    /// ETag-validated GitHub lists (see github::CachedPage). A missing or unreadable file
    /// only costs full responses again.
    pub fn load_conditional(&self) -> crate::github::ConditionalPages {
        self.root
            .as_ref()
            .filter(|root| check_private_directory(root).is_ok())
            .and_then(|root| fs::read(root.join(CONDITIONAL_FILE)).ok())
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    pub fn save_conditional(&self, pages: &crate::github::ConditionalPages) -> Result<(), String> {
        match &self.root {
            Some(root) => private_directory(root)
                .and_then(|_| write(&root.join(CONDITIONAL_FILE), pages, true))
                .map_err(|error| error.to_string()),
            None => Ok(()),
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

const CONDITIONAL_FILE: &str = "http-cache.json";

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

    // The native app saved this under its `accounts` defaults key. The second entry is
    // disabled, the third belongs to another provider, the fourth repeats the first, and
    // the fifth has no login.
    const NATIVE_ACCOUNTS: &str = r#"[
        {"id":"github|github.com|me","provider":"github","host":"https://github.com",
         "login":"Me","displayName":"Me Myself","avatarURL":"https://avatars.example/me.png",
         "keychainRef":"github|github.com|me","isEnabled":true},
        {"id":"github|ghe.example.test|work","provider":"github","host":"https://ghe.example.test/",
         "login":"work","displayName":"work","keychainRef":"github|ghe.example.test|work",
         "isEnabled":false},
        {"id":"gitlab|gitlab.com|x","provider":"gitlab","host":"https://gitlab.com","login":"x",
         "displayName":"x","keychainRef":"gitlab|gitlab.com|x","isEnabled":true},
        {"id":"again","provider":"github","host":"https://github.com","login":"me",
         "displayName":"me","keychainRef":"github|github.com|me","isEnabled":true},
        {"id":"nologin","provider":"github","host":"https://github.com","displayName":"x",
         "keychainRef":"github|github.com|nologin","isEnabled":true}
    ]"#;

    #[test]
    fn native_accounts_import_with_their_keychain_names_as_ids() {
        let accounts = decode_legacy_accounts(NATIVE_ACCOUNTS.as_bytes());
        assert_eq!(accounts.len(), 2);
        assert_eq!(accounts[0].id, "github|github.com|me");
        assert_eq!(accounts[0].host, "https://github.com");
        assert_eq!(accounts[0].login, "Me");
        assert_eq!(accounts[0].display_name, "Me Myself");
        assert_eq!(accounts[0].avatar_url, "https://avatars.example/me.png");
        assert!(accounts[0].enabled);
        assert_eq!(accounts[1].id, "github|ghe.example.test|work");
        assert_eq!(accounts[1].host, "https://ghe.example.test");
        assert_eq!(accounts[1].avatar_url, "");
        assert!(!accounts[1].enabled);
        assert!(decode_legacy_accounts(b"not json").is_empty());
        assert!(decode_legacy_accounts(br#"{"accounts":[]}"#).is_empty());
    }

    #[test]
    fn native_accounts_and_the_linear_key_import_once_into_a_new_store() {
        let temp = TempDirectory(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let storage = Storage::new(&temp.0, false);
        save_secret("github|github.com|me", "ghp_native").unwrap();
        save_secret(NATIVE_LINEAR_KEY, "lin_native").unwrap();

        let imported = storage
            .load_or_import_with(|| None, || decode_legacy_accounts(NATIVE_ACCOUNTS.as_bytes()))
            .unwrap();
        assert_eq!(imported.accounts.len(), 2);
        assert_eq!(imported.preferences, Preferences::default());
        // The token is found through the imported id, with nothing copied.
        assert_eq!(secret(&imported.accounts[0].id).as_deref(), Some("ghp_native"));
        assert_eq!(secret(LINEAR).as_deref(), Some("lin_native"));
        assert_eq!(storage.load().unwrap().accounts, imported.accounts);

        // Once the store exists it wins, and a second import changes nothing.
        let again = storage
            .load_or_import_with(|| panic!("existing inbox must win"), || panic!("same"))
            .unwrap();
        assert_eq!(again.accounts, imported.accounts);
    }

    #[test]
    fn the_linear_import_never_replaces_a_key_saved_here() {
        let temp = TempDirectory(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let storage = Storage::new(&temp.0, false);
        save_secret(LINEAR, "lin_here").unwrap();
        save_secret(NATIVE_LINEAR_KEY, "lin_native").unwrap();
        storage
            .load_or_import_with(|| None, || decode_legacy_accounts(NATIVE_ACCOUNTS.as_bytes()))
            .unwrap();
        assert_eq!(secret(LINEAR).as_deref(), Some("lin_here"));
    }

    #[test]
    fn nothing_to_import_writes_no_store() {
        let temp = TempDirectory(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let storage = Storage::new(&temp.0, false);
        let loaded = storage
            .load_or_import_with(|| None, Vec::new)
            .unwrap();
        assert!(loaded.accounts.is_empty());
        assert!(!temp.0.join("inbox.json").exists());
    }

    #[test]
    fn accounts_come_back_from_keychain_names_when_the_saved_list_is_gone() {
        // iOS keeps Keychain items when an app is deleted, and loses the account list.
        save_secret("github|github.com|me", "ghp_kept").unwrap();
        save_secret("github|ghe.example.test|work", "ghp_work").unwrap();
        save_secret(LINEAR, "lin").unwrap();
        save_secret(NATIVE_LINEAR_KEY, "lin_native").unwrap();
        save_secret("gitlab|gitlab.com|x", "glpat").unwrap();
        save_secret("6a1f0c52-1d7e-4a39-8d61-0f6b3a9c2e44", "ghp_uuid").unwrap();
        save_secret("github|github.com|", "ghp_nologin").unwrap();

        let recovered = accounts_from_keychain();
        assert_eq!(
            recovered.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(),
            ["github|ghe.example.test|work", "github|github.com|me"]
        );
        assert_eq!(recovered[0].host, "https://ghe.example.test");
        assert_eq!(recovered[0].login, "work");
        assert_eq!(recovered[1].host, "https://github.com");
        assert_eq!(recovered[1].display_name, "me");
        assert!(recovered.iter().all(|a| a.enabled && a.avatar_url.is_empty()));

        // A new store takes them, with no saved list at all.
        let temp = TempDirectory(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let storage = Storage::new(&temp.0, false);
        let imported = storage.load_or_import_with(|| None, accounts_from_keychain).unwrap();
        assert_eq!(imported.accounts, recovered);
        assert_eq!(secret(&imported.accounts[1].id).as_deref(), Some("ghp_kept"));
        assert_eq!(storage.load().unwrap().accounts, recovered);

        // So does a blank store a first launch left behind.
        let temp = TempDirectory(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let storage = Storage::new(&temp.0, false);
        storage.save(&Stored::default()).unwrap();
        let loaded = storage.load_or_import_with(|| None, accounts_from_keychain).unwrap();
        assert_eq!(loaded.accounts, recovered);

        // The saved list wins over the Keychain, and an empty saved list is still a saved list:
        // the user removed every account there, so leftover tokens must not bring them back.
        assert_eq!(legacy_accounts_from(None), recovered);
        assert!(legacy_accounts_from(Some(b"[]")).is_empty());
        let temp = TempDirectory(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let storage = Storage::new(&temp.0, false);
        let saved = br#"[{"provider":"github","host":"https://github.com","login":"Me",
            "displayName":"Me","keychainRef":"github|github.com|me","isEnabled":false}]"#;
        let loaded = storage
            .load_or_import_with(|| None, || legacy_accounts_from(Some(&saved[..])))
            .unwrap();
        assert_eq!(loaded.accounts.len(), 1);
        assert!(!loaded.accounts[0].enabled);
    }

    #[test]
    fn removing_every_account_never_brings_the_native_ones_back() {
        let native = || decode_legacy_accounts(NATIVE_ACCOUNTS.as_bytes());
        let temp = TempDirectory(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let storage = Storage::new(&temp.0, false);
        let mut stored = storage.load_or_import_with(|| None, native).unwrap();
        assert!(stored.had_accounts);
        // Removing the last account also clears the pull requests and the synced time, which
        // leaves the store looking blank.
        stored.accounts.clear();
        stored.pull_requests.clear();
        stored.synced_at = None;
        storage.save(&stored).unwrap();
        let again = storage.load_or_import_with(|| None, native).unwrap();
        assert!(again.accounts.is_empty());

        // The same holds for a store an earlier build wrote, which has accounts and no marker.
        let temp = TempDirectory(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let storage = Storage::new(&temp.0, false);
        let mut older = Stored::default();
        older.accounts = native();
        storage.save(&older).unwrap();
        let mut loaded = storage
            .load_or_import_with(|| None, || panic!("a store with accounts is not blank"))
            .unwrap();
        assert!(loaded.had_accounts);
        loaded.accounts.clear();
        storage.save(&loaded).unwrap();
        assert!(storage
            .load_or_import_with(|| None, native)
            .unwrap()
            .accounts
            .is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn an_import_that_cannot_be_written_leaves_the_store_usable() {
        use std::os::unix::fs::PermissionsExt;

        let native = || decode_legacy_accounts(NATIVE_ACCOUNTS.as_bytes());
        let temp = TempDirectory(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let storage = Storage::new(&temp.0, false);
        storage.save(&Stored::default()).unwrap();
        let mode = fs::metadata(&temp.0).unwrap().permissions().mode();
        fs::set_permissions(&temp.0, fs::Permissions::from_mode(0o500)).unwrap();
        let loaded = storage.load_or_import_with(|| None, native);
        fs::set_permissions(&temp.0, fs::Permissions::from_mode(mode)).unwrap();
        // The store read fine, so a failed import must not turn it into a read error.
        assert!(loaded.unwrap().accounts.is_empty());
        assert!(storage.read_error().is_none());
        assert_eq!(
            storage.load_or_import_with(|| None, native).unwrap().accounts.len(),
            2
        );
    }

    #[test]
    fn a_plain_load_never_touches_the_keychain() {
        save_secret("github|github.com|me", "ghp_kept").unwrap();
        let temp = TempDirectory(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let storage = Storage::new(&temp.0, false);
        assert!(storage.load().unwrap().accounts.is_empty());
        assert!(!temp.0.join("inbox.json").exists());
        storage.save(&Stored::default()).unwrap();
        assert!(storage.load().unwrap().accounts.is_empty());
    }

    #[test]
    fn the_same_user_on_the_same_host_imports_once() {
        let list = br#"[
            {"provider":"github","host":"https://github.com","login":"Me",
             "keychainRef":"github|github.com|me","isEnabled":true},
            {"provider":"github","host":"https://github.com/","login":"me",
             "keychainRef":"stale-ref","isEnabled":true},
            {"provider":"github","host":"https://ghe.example.test","login":"me",
             "keychainRef":"github|ghe.example.test|me","isEnabled":true}
        ]"#;
        let accounts = decode_legacy_accounts(list);
        assert_eq!(
            accounts.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(),
            ["github|github.com|me", "github|ghe.example.test|me"]
        );
    }

    #[test]
    fn a_blank_store_made_before_the_import_still_takes_native_accounts() {
        let temp = TempDirectory(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let storage = Storage::new(&temp.0, false);
        // What a first launch left behind: a store that never held an account.
        storage.save(&Stored::default()).unwrap();
        save_secret("github|github.com|me", "ghp_native").unwrap();
        save_secret(NATIVE_LINEAR_KEY, "lin_native").unwrap();
        let legacy_preferences = br#"{"pollIntervalSeconds":180}"#;

        let loaded = storage
            .load_or_import_with(
                || Some(legacy_preferences.to_vec()),
                || decode_legacy_accounts(NATIVE_ACCOUNTS.as_bytes()),
            )
            .unwrap();
        assert_eq!(loaded.accounts.len(), 2);
        assert_eq!(loaded.preferences.poll_interval_seconds, 180);
        assert_eq!(secret(&loaded.accounts[0].id).as_deref(), Some("ghp_native"));
        assert_eq!(secret(LINEAR).as_deref(), Some("lin_native"));
        assert_eq!(storage.load().unwrap().accounts, loaded.accounts);
    }

    #[test]
    fn a_store_the_user_has_used_never_takes_native_accounts() {
        let temp = TempDirectory(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let storage = Storage::new(&temp.0, false);
        let mut synced = Stored::default();
        synced.synced_at = Some(1);
        storage.save(&synced).unwrap();
        let loaded = storage
            .load_or_import_with(
                || panic!("a synced store must not read preferences"),
                || panic!("a synced store must not read accounts"),
            )
            .unwrap();
        assert!(loaded.accounts.is_empty());

        // Preferences the user already changed survive an account import.
        let temp = TempDirectory(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        let storage = Storage::new(&temp.0, false);
        let mut changed = Stored::default();
        changed.preferences.poll_interval_seconds = 240;
        storage.save(&changed).unwrap();
        let loaded = storage
            .load_or_import_with(
                || panic!("changed preferences must not be replaced"),
                || decode_legacy_accounts(NATIVE_ACCOUNTS.as_bytes()),
            )
            .unwrap();
        assert_eq!(loaded.accounts.len(), 2);
        assert_eq!(loaded.preferences.poll_interval_seconds, 240);
    }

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

#[cfg(any(
    target_os = "macos",
    target_os = "ios",
    target_os = "linux",
    target_os = "windows",
    target_os = "android",
    test
))]
const SERVICE: &str = "app.mergeright.token";
pub const LINEAR: &str = "linear";

/// The Keychain account name under which the native app kept its Linear key.
const NATIVE_LINEAR_KEY: &str = "linear.key";

/// The Keychain account names saved under this app's service. Listing them reads attributes
/// only, never a token. Only an app running under the native bundle ID looks, because other
/// builds share the service name and must not pick up the real accounts.
#[cfg(all(any(target_os = "macos", target_os = "ios"), not(test)))]
fn keychain_refs() -> Vec<String> {
    use security_framework::item::{ItemClass, ItemSearchOptions, Limit};

    if !crate::platform::is_native_identity() {
        return Vec::new();
    }
    ItemSearchOptions::new()
        .class(ItemClass::generic_password())
        .service(SERVICE)
        .load_attributes(true)
        .limit(Limit::All)
        .search()
        .unwrap_or_default()
        .iter()
        .filter_map(|item| item.simplify_dict())
        .filter_map(|attributes| attributes.get("acct").cloned())
        .collect()
}

#[cfg(test)]
fn keychain_refs() -> Vec<String> {
    TEST_SECRETS.with(|secrets| secrets.borrow().keys().cloned().collect())
}

#[cfg(all(not(any(target_os = "macos", target_os = "ios")), not(test)))]
fn keychain_refs() -> Vec<String> {
    Vec::new()
}

/// Rebuilds accounts from Keychain account names of the form `github|host|login`. iOS keeps
/// Keychain items after an app is deleted, while the account list in the app's own data goes.
/// This gets the accounts back from the tokens that are still there. The name carries no
/// display name or avatar, so the login stands in until the next sync.
fn accounts_from_keychain() -> Vec<Account> {
    let mut references = keychain_refs();
    references.sort();
    references.dedup();
    references
        .into_iter()
        .filter_map(|reference| {
            let mut parts = reference.splitn(3, '|');
            let (provider, host, login) = (parts.next()?, parts.next()?, parts.next()?);
            if provider != "github" || login.is_empty() || login.contains('|') {
                return None;
            }
            let host = crate::engine::account_host(host).ok()?;
            Some(Account {
                login: login.to_owned(),
                display_name: login.to_owned(),
                id: reference,
                host,
                avatar_url: String::new(),
                enabled: true,
            })
        })
        .collect()
}

/// The native account list: from its saved defaults when that key is there, even when the list
/// is empty because the user removed every account, and from the Keychain only when the key is
/// absent, as it is after the iPhone app has been deleted.
pub(crate) fn legacy_accounts_from(saved: Option<&[u8]>) -> Vec<Account> {
    match saved {
        Some(bytes) => decode_legacy_accounts(bytes),
        None => accounts_from_keychain(),
    }
}

/// Copies the native app's Linear key to the name this app uses. It never replaces a key that
/// was already saved here.
fn import_linear_key() {
    if secret(LINEAR).is_some() {
        return;
    }
    if let Some(key) = secret(NATIVE_LINEAR_KEY).filter(|key| !key.is_empty()) {
        let _ = save_secret(LINEAR, &key);
    }
}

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
    target_os = "android",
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
    target_os = "android",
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
    target_os = "android",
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

#[cfg(all(target_os = "android", not(test)))]
pub use android_secrets::{remove_secret, save_secret, secret, set_secret_directory};

/// Android has no Keychain that Rust can reach without JNI, so each token is a file in the
/// app's private data directory. Android's app sandbox keeps other apps out, file-based
/// encryption protects it at rest, and the manifest turns off backups so it never leaves the
/// device. Upgrade path: wrap the file with an Android Keystore key through JNI.
// Tests build it on every platform, against a temporary directory.
#[cfg(any(target_os = "android", test))]
mod android_secrets {
    use super::{write, SERVICE};
    use sha2::{Digest, Sha256};
    use std::{fs, io::ErrorKind, path::PathBuf, sync::OnceLock};

    static DIRECTORY: OnceLock<PathBuf> = OnceLock::new();

    pub fn set_secret_directory(app_data: &std::path::Path) {
        let _ = DIRECTORY.set(app_data.join("secrets"));
    }

    fn path(id: &str) -> Option<PathBuf> {
        let digest = Sha256::digest(format!("{SERVICE}|{id}").as_bytes());
        let name: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
        Some(DIRECTORY.get()?.join(name))
    }

    pub fn secret(id: &str) -> Option<String> {
        serde_json::from_slice(&fs::read(path(id)?).ok()?).ok()
    }

    pub fn save_secret(id: &str, token: &str) -> Result<(), String> {
        let path = path(id).ok_or("The credential store is not ready yet.")?;
        let failed = |error: std::io::Error| format!("Could not save the credential: {error}");
        fs::create_dir_all(path.parent().expect("secret path has a directory")).map_err(failed)?;
        write(&path, token, true).map_err(failed)
    }

    pub fn remove_secret(id: &str) -> Result<(), String> {
        let Some(path) = path(id) else { return Ok(()) };
        match fs::remove_file(path) {
            Err(error) if error.kind() != ErrorKind::NotFound => {
                Err(format!("Could not remove the credential: {error}"))
            }
            _ => Ok(()),
        }
    }

    #[cfg(test)]
    #[test]
    fn a_saved_token_reads_back_is_replaced_and_is_removed() {
        let root = std::env::temp_dir().join(format!("mergeright-secrets-{}", uuid::Uuid::new_v4()));
        set_secret_directory(&root);
        let id = "github|github.com|octocat";
        assert_eq!(secret(id), None);
        save_secret(id, "ghp_first").unwrap();
        save_secret(id, "ghp_second").unwrap();
        assert_eq!(secret(id).as_deref(), Some("ghp_second"));
        // The file name is a hash, so the account name never lands on disk.
        let names: Vec<_> = fs::read_dir(root.join("secrets")).unwrap().flatten().collect();
        assert_eq!(names.len(), 1);
        assert!(!names[0].file_name().to_string_lossy().contains("octocat"));
        remove_secret(id).unwrap();
        remove_secret(id).unwrap();
        assert_eq!(secret(id), None);
        let _ = fs::remove_dir_all(root);
    }
}
