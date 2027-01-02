use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Account {
    pub id: String,
    pub host: String,
    pub login: String,
    pub display_name: String,
    pub avatar_url: String,
    pub enabled: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub struct SavedFilter<T = String> {
    pub id: T,
    pub name: T,
    pub query: T,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<T>,
}

impl SavedFilter {
    pub fn as_ref(&self) -> SavedFilter<&str> {
        SavedFilter {
            id: &self.id,
            name: &self.name,
            query: &self.query,
            icon: self.icon.as_deref(),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default)]
pub struct InboxOmissions {
    pub review: u64,
    pub authored: u64,
    pub team_search_limited: bool,
}

/// Reads the account list the native app saved: a JSON array under its `accounts` defaults key.
/// The native `keychainRef` becomes this app's account id. Both apps keep tokens under the same
/// Keychain service with the account name set to that string, so the token the native app saved
/// is found with no copy. Entries for another provider, entries missing a host, login or
/// reference, and repeats of a reference or of a host and login are dropped.
pub(crate) fn decode_legacy_accounts(bytes: &[u8]) -> Vec<Account> {
    let Ok(items) = serde_json::from_slice::<Vec<serde_json::Value>>(bytes) else {
        return Vec::new();
    };
    let mut seen = BTreeSet::new();
    let mut identities = BTreeSet::new();
    items
        .iter()
        .filter_map(|item| {
            let text = |key: &str| {
                item.get(key)
                    .and_then(serde_json::Value::as_str)
                    .map(str::trim)
                    .filter(|value| !value.is_empty())
            };
            if text("provider").is_some_and(|provider| provider != "github") {
                return None;
            }
            let id = text("keychainRef").or_else(|| text("id"))?;
            let login = text("login")?;
            let host = crate::engine::account_host(text("host")?).ok()?;
            // The same user on the same host is one account, whatever its references say.
            let new_identity = identities.insert(format!("{host}|{}", login.to_ascii_lowercase()));
            (seen.insert(id.to_owned()) && new_identity).then(|| Account {
                id: id.to_owned(),
                host,
                login: login.to_owned(),
                display_name: text("displayName").unwrap_or(login).to_owned(),
                avatar_url: text("avatarURL").unwrap_or_default().to_owned(),
                enabled: item
                    .get("isEnabled")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(true),
            })
        })
        .collect()
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Label {
    pub name: String,
    pub color: String,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Assignee {
    pub login: String,
    pub name: String,
    pub avatar_url: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Mergeability {
    Behind,
    Blocked,
    Clear,
    Computing,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeStack {
    pub id: String,
    pub position: usize,
    pub size: usize,
    pub base_ref: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum MergeOutcome {
    Pending { uuid: String },
    Existing { uuid: String, message: String },
    Enqueued,
    Merged,
    Failed { message: String },
    Unknown,
}

impl MergeOutcome {
    pub fn message(&self) -> String {
        match self {
            Self::Pending { .. } => "Merge request pending".into(),
            Self::Existing { message, .. } => message.clone(),
            Self::Enqueued => "In the merge queue".into(),
            Self::Merged => "Merged pull request".into(),
            Self::Failed { message } => format!("Merge failed — {message}"),
            Self::Unknown => "Merge outcome unknown. Check the pull request on GitHub.".into(),
        }
    }

    pub fn active(&self) -> bool {
        matches!(self, Self::Pending { .. } | Self::Existing { .. } | Self::Enqueued | Self::Unknown)
    }
}

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PullRequest {
    pub id: String,
    pub node_id: String,
    pub account_id: String,
    pub title: String,
    pub url: String,
    pub owner: String,
    pub repo: String,
    pub author: String,
    pub author_display_name: String,
    pub author_avatar_url: String,
    pub body: String,
    pub updated_sha: String,
    pub last_reviewed_sha: String,
    pub stale_reviewers: Vec<String>,
    pub base_ref: String,
    pub head_ref: String,
    pub native_stack: Option<NativeStack>,
    pub in_merge_queue: bool,
    pub merge_queue_enabled: bool,
    // Projected from the durable request record when the inbox is loaded or refreshed.
    #[serde(skip)]
    pub merge_request: Option<MergeOutcome>,
    pub checks: String,
    // A failing rollup can still have unfinished checks.
    pub checks_unfinished: bool,
    pub required_checks: Option<String>,
    #[serde(skip)]
    pub merge_checks_sha: Option<String>,
    // Preflight also checks the test merge revision, which is separate from head CI.
    #[serde(skip)]
    pub merge_checks_running: bool,
    pub check_runs: Vec<serde_json::Value>,
    pub check_count: Option<u32>,
    pub review_decision: String,
    pub has_approved_review: bool,
    pub state: String,
    pub number: u32,
    pub additions: u32,
    pub deletions: u32,
    pub changed_files: u32,
    // Inbox counts exclude author-started threads; merge preflight counts all open threads.
    pub unresolved_threads: u32,
    pub comment_count: u32,
    pub updated: i64,
    pub last_activity_at: Option<i64>,
    pub created: i64,
    pub review_requested_at: i64,
    pub reviewer_count: u32,
    pub review_count: u32,
    pub review_pending: bool,
    pub viewer_review_state: String,
    pub viewer_reviewed_at: Option<i64>,
    pub head_committed_at: Option<i64>,
    pub bot_reviewed_at: Option<i64>,
    pub has_decisive_review: bool,
    pub has_human_review: Option<bool>,
    pub changes_addressed: bool,
    pub unresolved_count_is_partial: bool,
    pub draft: bool,
    pub conflicted: bool,
    pub requested: bool,
    pub rerequested: bool,
    pub mine: bool,
    pub watched: bool,
    /// Older inbox snapshots have no baseline for assignment notifications.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub assignees: Option<Vec<Assignee>>,
    pub involved_logins: Vec<String>,
    pub requested_logins: Vec<String>,
    pub approver_names: Vec<String>,
    pub followed: bool,
    pub bot: bool,
    pub bot_settling: bool,
    pub awaiting_rereview: bool,
    /// The latest reviewer whose request for changes stands.
    pub rereviewer: Option<String>,
    pub awaiting_reviewer: Option<String>,
    pub mergeable: bool,
    pub mergeability: Option<Mergeability>,
    pub viewer_can_bypass: Option<bool>,
    pub can_update: bool,
    pub approvals_required: Option<bool>,
    pub requires_resolving_threads: Option<bool>,
    pub labels: Vec<Label>,
    /// Loaded after the inbox, and only when a path rule or a `path:` search needs it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changed_paths: Option<ChangedPaths>,
}

/// A changed file's path, and its old path when it was renamed.
pub type ChangedFile = (String, Option<String>);

#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default)]
pub struct ChangedPaths {
    pub files: Vec<ChangedFile>,
    /// False when GitHub lists more files than the app loads.
    pub complete: bool,
}

/// Marks pull requests that change matching files. A pattern that starts with `!` excludes.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(default)]
pub struct PathRule {
    pub name: String,
    /// Six hex digits, like a GitHub label's color.
    pub color: String,
    pub patterns: Vec<String>,
    /// `owner/name` or `owner/*`; empty covers every repository.
    pub repo: String,
}

impl PathRule {
    const DEFAULT_COLOR: &'static str = "bf8700";

    /// `None` for a rule that could never match. A repository that does not parse drops the
    /// rule, because clearing it would widen the rule to every repository.
    fn normalized(self) -> Option<Self> {
        let name = self.name.replace('"', "").split_whitespace().collect::<Vec<_>>().join(" ");
        let mut seen = BTreeSet::new();
        let patterns: Vec<_> = self
            .patterns
            .iter()
            .map(|pattern| match pattern.trim().strip_prefix('!') {
                Some(excluded) => format!("!{}", excluded.trim()),
                None => pattern.trim().to_owned(),
            })
            .filter(|pattern| crate::path_rules::glob(pattern.trim_start_matches('!')).is_some())
            .filter(|pattern| seen.insert(pattern.clone()))
            .collect();
        let repo = match self.repo.trim() {
            "" => String::new(),
            repo => crate::triage::normalized_repository_pattern(repo)?,
        };
        let color = self.color.trim_start_matches('#').to_lowercase();
        let valid_color = color.len() == 6 && color.bytes().all(|byte| byte.is_ascii_hexdigit());
        let includes = patterns.iter().any(|pattern| !pattern.starts_with('!'));
        (!name.is_empty() && includes).then(|| Self {
            name,
            color: if valid_color { color } else { Self::DEFAULT_COLOR.into() },
            patterns,
            repo,
        })
    }
}

impl PullRequest {
    pub(crate) fn assignees(&self) -> &[Assignee] {
        self.assignees.as_deref().unwrap_or_default()
    }

    pub(crate) fn matches_page(&self, url: &url::Url) -> bool {
        let Ok(pr_url) = url::Url::parse(&self.url) else {
            return false;
        };
        let page = |url: &url::Url| {
            url.path()
                .split('/')
                .filter(|segment| !segment.is_empty())
                .take(4)
                .map(str::to_ascii_lowercase)
                .collect::<Vec<_>>()
        };
        pr_url.origin() == url.origin() && page(&pr_url) == page(url)
    }

    pub(crate) fn finish_review(&mut self, approved: bool) {
        self.clear_review_obligation();
        self.viewer_review_state = if approved { "approved" } else { "changes_requested" }.into();
    }

    pub(crate) fn clear_review_obligation(&mut self) {
        self.requested = false;
        self.rerequested = false;
        self.review_pending = false;
        // Your review involves you, and the followed search skips `involves:@me`: GitHub moves
        // it to Watching once its index catches up, so move it now.
        self.followed = false;
    }

    pub(crate) fn same_file_revision(&self, other: &Self) -> bool {
        self.account_id == other.account_id
            && self.id == other.id
            && self.updated_sha == other.updated_sha
            && self.base_ref == other.base_ref
    }

    /// Keeps the paths loaded for `old` while this row still shows the same change.
    pub(crate) fn keep_changed_paths(&mut self, old: &Self) {
        if self.same_file_revision(old) && self.changed_files == old.changed_files {
            self.changed_paths.clone_from(&old.changed_paths);
        }
    }

    pub(crate) fn same_checks(&self, other: &Self) -> bool {
        self.checks == other.checks
            && self.checks_unfinished == other.checks_unfinished
            && self.check_runs == other.check_runs
            && self.check_count == other.check_count
            && self.state == other.state
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Preferences {
    pub poll_interval_seconds: u64,
    pub idle_poll_interval_seconds: u64,
    pub followed_repos: Vec<String>,
    pub watched_repos: Vec<String>,
    pub muted_repos: Vec<String>,
    pub muted_authors: Vec<String>,
    pub muted_labels: Vec<String>,
    pub urgent_labels: Vec<String>,
    pub deprioritized_labels: Vec<String>,
    pub path_rules: Vec<PathRule>,
    pub first_review_overdue_hours: f64,
    pub overdue_hours: f64,
    pub hide_bot_authors: bool,
    pub hide_drafts: bool,
    pub show_menu_bar_extra: bool,
    pub menu_bar_shows_count: bool,
    pub launch_at_login: bool,
    pub diff_layout: String,
    pub diff_font_size: f64,
    pub file_list_width: f64,
    pub wrap_long_lines: bool,
    pub default_merge_method: String,
    pub confirm_before_merge: bool,
    pub notify_on_new_review_request: bool,
    pub notify_on_assigned: bool,
    pub notify_on_new_comment: bool,
    pub notify_on_ci_failure: bool,
    pub notify_on_approval: bool,
    pub notify_on_mergeable: bool,
    pub compact_sidebar: bool,
    pub sidebar_shelf: bool,
    pub shelf_delay_ms: u64,
    pub show_whitespace_changes: bool,
    pub hide_test_files: bool,
    pub syntax_highlighting_enabled: bool,
    pub conversation_zoom: f64,
    pub ticket_zoom: f64,
    pub first_detail_tab: String,
    pub re_request_stale_reviews: bool,
    pub appearance: String,
}

impl Default for Preferences {
    fn default() -> Self {
        Self {
            poll_interval_seconds: 90,
            idle_poll_interval_seconds: 600,
            followed_repos: vec![],
            watched_repos: vec![],
            muted_repos: vec![],
            muted_authors: vec![],
            muted_labels: vec![],
            urgent_labels: ["urgent", "hotfix", "p0", "security"]
                .map(str::to_owned)
                .to_vec(),
            deprioritized_labels: ["wip", "do-not-merge", "on-hold"]
                .map(str::to_owned)
                .to_vec(),
            path_rules: vec![],
            first_review_overdue_hours: 4.0,
            overdue_hours: 24.0,
            hide_bot_authors: false,
            hide_drafts: true,
            show_menu_bar_extra: true,
            menu_bar_shows_count: true,
            launch_at_login: false,
            diff_layout: "unified".into(),
            diff_font_size: 12.0,
            file_list_width: 360.0,
            wrap_long_lines: false,
            default_merge_method: "merge".into(),
            confirm_before_merge: true,
            notify_on_new_review_request: true,
            notify_on_assigned: true,
            notify_on_new_comment: true,
            notify_on_ci_failure: true,
            notify_on_approval: true,
            notify_on_mergeable: true,
            compact_sidebar: true,
            sidebar_shelf: true,
            shelf_delay_ms: 150,
            show_whitespace_changes: true,
            hide_test_files: false,
            syntax_highlighting_enabled: true,
            conversation_zoom: 1.0,
            ticket_zoom: 1.0,
            first_detail_tab: "ticket".into(),
            re_request_stale_reviews: true,
            appearance: "system".into(),
        }
    }
}

impl Preferences {
    const MERGE_METHODS: [&str; 3] = ["merge", "squash", "rebase"];
    const DIFF_LAYOUTS: [&str; 2] = ["unified", "split"];
    const APPEARANCES: [&str; 3] = ["system", "light", "dark"];
    const DETAIL_TABS: [&str; 5] = ["ticket", "conversation", "files", "checks", "stack"];

    pub(crate) fn decode_saved(value: serde_json::Value) -> Self {
        Self::decode(value).unwrap_or_default()
    }

    fn decode(value: serde_json::Value) -> Option<Self> {
        if !value.is_object() {
            return None;
        }
        serde_json::from_value::<Self>(value).ok().filter(|prefs| {
            Self::MERGE_METHODS.contains(&prefs.default_merge_method.as_str())
                && Self::DIFF_LAYOUTS.contains(&prefs.diff_layout.as_str())
                && Self::DETAIL_TABS.contains(&prefs.first_detail_tab.as_str())
        })
    }

    pub(crate) fn decode_legacy(bytes: &[u8], phone: bool) -> Option<Self> {
        let mut values: serde_json::Map<String, serde_json::Value> =
            serde_json::from_slice(bytes).ok()?;
        if let Some(ci) = values.remove("notifyOnCIFailure") {
            values.entry("notifyOnCiFailure").or_insert(ci);
        }
        // Enabling this setting must register the installed Mac app with ServiceManagement.
        values.remove("launchAtLogin");
        let mut preferences = Self::decode(serde_json::Value::Object(values))?;
        if phone && preferences.ticket_zoom != 1.0 {
            if preferences.conversation_zoom == 1.0 {
                preferences.conversation_zoom = preferences.ticket_zoom;
            }
            preferences.ticket_zoom = 1.0;
        }
        preferences.normalize();
        Some(preferences)
    }

    pub fn normalize(&mut self) {
        self.poll_interval_seconds = self.poll_interval_seconds.clamp(30, 3600);
        self.idle_poll_interval_seconds = self.idle_poll_interval_seconds.clamp(60, 86400);
        self.first_review_overdue_hours = self.first_review_overdue_hours.clamp(0.5, 168.0);
        self.overdue_hours = self.overdue_hours.clamp(0.5, 336.0);
        self.diff_font_size = self.diff_font_size.clamp(8.0, 32.0);
        self.file_list_width = self.file_list_width.clamp(128.0, 600.0);
        for list in [
            &mut self.followed_repos,
            &mut self.watched_repos,
            &mut self.muted_repos,
        ] {
            let mut seen = BTreeSet::new();
            *list = list
                .iter()
                .filter_map(|item| crate::triage::normalized_repository_pattern(item))
                .filter(|item| seen.insert(item.clone()))
                .collect();
        }
        for list in [
            &mut self.muted_authors,
            &mut self.muted_labels,
            &mut self.urgent_labels,
            &mut self.deprioritized_labels,
        ] {
            let mut seen = BTreeSet::new();
            *list = list
                .iter()
                .map(|item| item.trim().to_lowercase())
                .filter(|item| !item.is_empty() && seen.insert(item.clone()))
                .collect();
        }
        let mut names = BTreeSet::new();
        self.path_rules = std::mem::take(&mut self.path_rules)
            .into_iter()
            .filter_map(PathRule::normalized)
            .filter(|rule| names.insert(rule.name.to_lowercase()))
            .collect();
        if !Self::MERGE_METHODS.contains(&self.default_merge_method.as_str()) {
            self.default_merge_method = "merge".to_owned();
        }
        if !Self::DIFF_LAYOUTS.contains(&self.diff_layout.as_str()) {
            self.diff_layout = "unified".to_owned();
        }
        if !Self::APPEARANCES.contains(&self.appearance.as_str()) {
            self.appearance = "system".to_owned();
        }
    }
}

pub fn now() -> i64 {
    chrono::Utc::now().timestamp()
}
