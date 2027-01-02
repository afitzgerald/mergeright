use crate::model::{now, Account, Assignee, ChangedPaths, Label, MergeOutcome, Preferences, PullRequest, SavedFilter};
use crate::{
    attachment, demo, file_preview,
    github::{self, InboxLoad},
    github_credentials::{self, Credentials, DevicePoll},
    linear, path_rules, platform, rebuilt_patch,
    storage::{self, MergeAttempt, ReviewMark, Storage, Stored},
    triage,
};
use futures_util::{FutureExt, StreamExt};
use serde_json::{json, Map, Value};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tauri::AppHandle;
use tokio::sync::{oneshot, Mutex, Notify};
use url::Url;

const HOLD: Duration = Duration::from_secs(5);
const SEARCH_INDEX_GRACE: i64 = 120;
const COMMIT_FILES_CAP: usize = 40;
const MAX_DETAILS: usize = 8;
/// A full refresh sooner than this after the last one loads only what changed.
const FULL_REFRESH_GAP: Duration = Duration::from_secs(60);
/// The least time between two refreshes that follow actions.
const ACTION_REFRESH_GAP: Duration = Duration::from_secs(15);
const CHECK_WATCH_INTERVAL: Duration = Duration::from_secs(15);

/// "0.1.29 (777731)" for a release, "0.1.0" for a local build. The release sets the version
/// through Tauri's config and the build number through XC_BUILD, so Cargo's version is only the
/// fallback without an app (tests).
fn app_version(app: Option<&AppHandle>) -> String {
    let version = app.map_or_else(|| env!("CARGO_PKG_VERSION").to_owned(), |app| app.package_info().version.to_string());
    match option_env!("XC_BUILD").filter(|build| !build.is_empty()) {
        Some(build) => format!("{version} ({build})"),
        None => version,
    }
}

fn saved_filters(stored: &Stored) -> Vec<SavedFilter<&str>> {
    let mut filters: Vec<_> = triage::BUILTIN_FILTERS
        .into_iter()
        .chain(stored.saved_filters.iter().map(SavedFilter::as_ref))
        .collect();
    if !stored.filter_order.is_empty() {
        let positions: HashMap<_, _> = stored
            .filter_order
            .iter()
            .enumerate()
            .map(|(index, id)| (id.as_str(), index))
            .collect();
        filters.sort_by_key(|filter| positions.get(filter.id).copied().unwrap_or(usize::MAX));
    }
    filters
}

fn filter_index(stored: &Stored, id: &str) -> Result<usize, String> {
    stored
        .saved_filters
        .iter()
        .position(|filter| filter.id == id)
        .ok_or_else(|| "That filter is not a custom saved filter.".into())
}

#[derive(Clone)]
pub struct Engine(Arc<Core>);

struct Core {
    state: Mutex<State>,
    refresh_gate: Mutex<()>,
    /// When the last successful full refresh started.
    refreshed_from: std::sync::Mutex<Option<tokio::time::Instant>>,
    /// Pull requests, by node id, that an action changed since the last action refresh.
    touched: std::sync::Mutex<HashSet<String>>,
    touched_from: std::sync::Mutex<Option<tokio::time::Instant>>,
    write_gate: Mutex<()>,
    linear_gate: Mutex<()>,
    paths_gate: Mutex<()>,
    github_credentials: Credentials,
    storage: Storage,
    app: Option<AppHandle>,
    demo: bool,
    // None while active, otherwise the time the app became inactive.
    inactive_since: std::sync::Mutex<Option<tokio::time::Instant>>,
    suspended: AtomicBool,
    // OS Low Power Mode: stretches the poll and check-watch intervals.
    low_power: AtomicBool,
    poll_wake: Notify,
    /// The saved ETag pages are read at the first sync, off the startup path.
    conditional_restored: AtomicBool,
    checks_watch: std::sync::Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    /// The selected PR's next checks request: none before this time.
    checks_due: std::sync::Mutex<Option<(String, tokio::time::Instant)>>,
}

struct State {
    stored: Stored,
    error: Option<String>,
    syncing: bool,
    offline: bool,
    selected: Option<String>,
    recent_writes: HashMap<String, i64>,
    selected_bucket: String,
    open_pr: Option<String>,
    open_ticket: bool,
    open_serial: u64,
    pending_links: Vec<Url>,
    refreshed: bool,
    linear_configured: bool,
    linear_epoch: u64,
    linear_quiet_until: Option<Instant>,
    linear_refs: HashMap<String, TicketReference>,
    /// A `path:` search ran, so every row's changed paths are wanted, not just those a rule covers.
    path_search: bool,
    paths_quiet_until: Option<Instant>,
    toast: Option<Toast>,
    held: HashMap<String, Approval>,
    sending_approvals: HashSet<String>,
    /// Held approvals still unresolved, by hold id, with anyone awaiting the outcome.
    approval_waiters: HashMap<String, Vec<tokio::sync::oneshot::Sender<&'static str>>>,
    /// How each finished hold ended: "sent", "cancelled" or "failed". One short entry per
    /// approval for the life of the process.
    approval_outcomes: HashMap<String, &'static str>,
    demo_comments: HashMap<String, Vec<Value>>,
    demo_issue: Option<Value>,
    demo_labels: HashMap<String, Vec<Label>>,
    labels_changed_during_sync: HashMap<String, Vec<Label>>,
    assignees_changed_during_sync: HashMap<String, Vec<Assignee>>,
    fetches: HashMap<String, FetchStatus>,
    poll_failures: u32,
    low_budget: bool,
    retried_mergeability: HashSet<String>,
    auto_requested: BTreeSet<(String, String, String)>,
    account_epochs: HashMap<String, u64>,
    details: HashMap<String, DetailSlot>,
    detail_serial: u64,
    commit_files: HashMap<(String, String), Value>,
    sync_epoch: u64,
    selection_epoch: u64,
    check_revisions: HashMap<String, u64>,
    check_serial: u64,
}

struct TicketReference {
    url: Option<String>,
    expires: Instant,
}

#[derive(Default)]
struct DetailSlot {
    account_id: String,
    serial: u64,
    revision: PullRequest,
    revision_rejected: bool,
    /// When a REVISION_CHANGED detail last forced a sync for this revision.
    resynced_at: Option<Instant>,
    files: Option<Vec<Value>>,
    data: Option<Value>,
}

struct DetailRequest {
    account: Account,
    account_epoch: u64,
    serial: u64,
    check_revision: u64,
}

struct FileRequest {
    pr: PullRequest,
    account: Account,
    account_epoch: u64,
    file: Value,
}

type InboxResult = (Account, u64, Result<github::Inbox, github::ProviderFailure>);

struct CheckRequest {
    pr: PullRequest,
    account: Account,
    account_epoch: u64,
    sync_epoch: u64,
    selection_epoch: u64,
}

impl State {
    fn ticket_url(&self, id: &str, pr_url: &str) -> Option<&str> {
        if id == "demo:101" {
            return self
                .demo_issue
                .as_ref()
                .and_then(|issue| issue["url"].as_str());
        }
        self.linear_refs
            .get(pr_url)
            .and_then(|entry| entry.url.as_deref())
    }

    fn select(&mut self, id: Option<String>) {
        if self.selected != id {
            self.selection_epoch += 1;
            self.selected = id;
        }
    }

    fn check_revision(&self, id: &str) -> u64 {
        self.check_revisions.get(id).copied().unwrap_or_default()
    }

    fn mark_checks_changed(&mut self, id: String) {
        self.check_serial += 1;
        self.check_revisions.insert(id, self.check_serial);
    }

    fn account_epoch(&self, id: &str) -> u64 {
        self.account_epochs.get(id).copied().unwrap_or_default()
    }

    fn invalidate_account(&mut self, id: &str) {
        *self.account_epochs.entry(id.to_owned()).or_default() += 1;
        self.details.retain(|_, slot| slot.account_id != id);
        self.commit_files
            .retain(|(account_id, _), _| account_id != id);
    }

    fn has_account(&self, account: &Account, epoch: u64) -> bool {
        self.account_epoch(&account.id) == epoch
            && self.stored.accounts.iter().any(|current| {
                current.enabled
                    && current.id == account.id
                    && current.host == account.host
                    && current.login.eq_ignore_ascii_case(&account.login)
            })
    }
}

/// Background refreshes in a row that GitHub must fail before the inbox shows the error.
const SHOWN_POLL_FAILURES: u32 = 3;

#[derive(Default)]
pub(crate) struct FetchStatus {
    rate_limit: Option<github::RateLimit>,
    retry_at: Option<i64>,
    /// Refreshes in a row that a temporary GitHub failure ended.
    temporary_failures: u32,
}

impl FetchStatus {
    /// Counts this failure, and says whether it can stay out of sight: the next poll retries it.
    fn hides(&mut self, error: &github::ProviderFailure) -> bool {
        if !error.temporary {
            return false;
        }
        self.temporary_failures = self.temporary_failures.saturating_add(1);
        self.temporary_failures < SHOWN_POLL_FAILURES
    }

    /// A status that has only seen a rate-limit budget (the demo's stand-in for a fetch).
    pub(crate) fn with_budget(budget: github::RateLimit) -> Self {
        Self { rate_limit: Some(budget), ..Self::default() }
    }

    fn update_limits(
        &mut self,
        retry_at: Option<i64>,
        budget: Option<github::RateLimit>,
        epoch: i64,
    ) {
        // A check poll and an inbox refresh can already be in flight for the same account.
        self.retry_at = self.retry_at.filter(|retry| *retry > epoch).max(retry_at);
        if let Some(budget) = budget {
            let current_reset = self
                .rate_limit
                .filter(|current| current.is_exhausted(epoch))
                .map(|current| current.reset_at);
            if current_reset
                .is_none_or(|reset| budget.is_exhausted(epoch) && budget.reset_at >= reset)
            {
                self.rate_limit = Some(budget);
            }
        }
    }

    fn clear_pause(&mut self) {
        self.retry_at = None;
        self.rate_limit = self.rate_limit.filter(|budget| budget.remaining > 0);
    }

    fn paused(&self, epoch: i64) -> bool {
        self.retry_at.is_some_and(|retry| retry > epoch)
            || self
                .rate_limit
                .is_some_and(|budget| budget.is_exhausted(epoch))
    }
}

struct Toast {
    id: String,
    text: String,
    undo: Option<Undo>,
    expires: tokio::time::Instant,
    active_merge: Option<String>,
}

enum Undo {
    Approval(String),
    Mute(String, bool),
}

struct Approval {
    id: String,
    head: String,
    fields: Value,
}

impl Engine {
    pub fn new(app: Option<AppHandle>, path: &Path, demo_mode: bool) -> Self {
        let storage = Storage::new(path, demo_mode);
        let (mut stored, error) = match storage
            .load_or_import_with(
                || app.as_ref().and_then(|_| platform::legacy_preferences()),
                || {
                    app.as_ref()
                        .map(|_| platform::legacy_accounts())
                        .unwrap_or_default()
                },
            )
        {
            Ok(data) => {
                storage.prune_files(&data.accounts);
                (data, None)
            }
            Err(error) => (Stored::default(), Some(error)),
        };
        if demo_mode {
            stored.accounts = vec![demo::account()];
            stored.pull_requests = demo::pull_requests();
            stored.synced_at = Some(now());
        } else {
            let mut unsupported = HashSet::new();
            for account in &mut stored.accounts {
                if !github::is_supported_host(&account.host) {
                    account.enabled = false;
                    unsupported.insert(account.id.clone());
                }
            }
            stored.pull_requests.retain(|pr| !unsupported.contains(&pr.account_id));
            stored.inbox_omissions.retain(|id, _| !unsupported.contains(id));
        }
        stored.apply_merge_requests();
        drop_redundant_follows(&mut stored.pull_requests);
        let demo_labels = if demo_mode {
            demo::label_catalog(&stored.pull_requests)
        } else {
            HashMap::new()
        };
        if let Some(app) = app.as_ref() {
            apply_appearance(app, &stored.preferences.appearance);
        }
        let linear_configured = !demo_mode
            && storage.read_error().is_none()
            && storage::secret(storage::LINEAR).is_some();
        Self(Arc::new(Core {
            state: Mutex::new(State {
                stored,
                error,
                syncing: false,
                offline: false,
                selected: None,
                recent_writes: HashMap::new(),
                selected_bucket: "needsMyReview".into(),
                open_pr: None,
                open_ticket: false,
                open_serial: 0,
                pending_links: vec![],
                refreshed: demo_mode,
                linear_configured,
                linear_epoch: 0,
                linear_quiet_until: None,
                linear_refs: HashMap::new(),
                path_search: false,
                paths_quiet_until: None,
                toast: None,
                held: HashMap::new(),
                sending_approvals: HashSet::new(),
                approval_waiters: HashMap::new(),
                approval_outcomes: HashMap::new(),
                demo_comments: HashMap::new(),
                demo_issue: demo_mode.then(demo::linear_issue),
                demo_labels,
                labels_changed_during_sync: HashMap::new(),
                assignees_changed_during_sync: HashMap::new(),
                fetches: if demo_mode { demo::fetches() } else { HashMap::new() },
                poll_failures: 0,
                low_budget: false,
                retried_mergeability: HashSet::new(),
                auto_requested: BTreeSet::new(),
                account_epochs: HashMap::new(),
                details: HashMap::new(),
                detail_serial: 0,
                commit_files: HashMap::new(),
                sync_epoch: 0,
                selection_epoch: 0,
                check_revisions: HashMap::new(),
                check_serial: 0,
            }),
            refresh_gate: Mutex::new(()),
            refreshed_from: std::sync::Mutex::default(),
            touched: std::sync::Mutex::default(),
            touched_from: std::sync::Mutex::default(),
            write_gate: Mutex::new(()),
            github_credentials: Credentials::default(),
            storage,
            linear_gate: Mutex::new(()),
            paths_gate: Mutex::new(()),
            app,
            demo: demo_mode,
            inactive_since: std::sync::Mutex::new(Some(tokio::time::Instant::now())),
            suspended: AtomicBool::new(false),
            low_power: AtomicBool::new(false),
            poll_wake: Notify::new(),
            conditional_restored: AtomicBool::new(false),
            checks_watch: std::sync::Mutex::default(),
            checks_due: std::sync::Mutex::default(),
        }))
    }

    pub fn start(&self) {
        if self.0.storage.read_error().is_some() {
            return;
        }
        if !self.0.demo {
            self.start_checks_watch();
        }
        let engine = self.clone();
        tauri::async_runtime::spawn(async move {
            {
                let state = engine.0.state.lock().await;
                engine.publish_account_configuration(&state);
                engine.publish_home_snapshot(&state);
            }
            engine
                .poll_inbox(|| async {
                    let _ = engine.refresh_polled().await;
                })
                .await;
        });
    }

    async fn poll_inbox<F, Tick>(&self, mut refresh: F)
    where
        F: FnMut() -> Tick,
        Tick: std::future::Future<Output = ()>,
    {
        loop {
            if !self.0.suspended.load(Ordering::Relaxed) {
                // UIKit may resume the app before the poll loop starts.
                let _ = self.0.poll_wake.notified().now_or_never();
                refresh().await;
            }
            let wait = {
                let state = self.0.state.lock().await;
                poll_interval(
                    &state.stored.preferences,
                    self.0
                        .inactive_since
                        .lock()
                        .unwrap()
                        .map(|since| since.elapsed())
                        .unwrap_or_default(),
                    state.poll_failures,
                    state.low_budget || self.0.low_power.load(Ordering::Relaxed),
                )
            };
            tokio::select! {
                _ = tokio::time::sleep(Duration::from_secs(wait)) => {}
                _ = self.0.poll_wake.notified() => {}
            }
        }
    }

    fn start_checks_watch(&self) {
        let mut watch = self.0.checks_watch.lock().unwrap();
        if watch.is_some() {
            return;
        }
        let engine = self.clone();
        *watch = Some(tauri::async_runtime::spawn(async move {
            loop {
                let low_power = engine.0.low_power.load(Ordering::Relaxed);
                tokio::time::sleep(CHECK_WATCH_INTERVAL * if low_power { 4 } else { 1 }).await;
                // Sleeping or long-idle app: skip the network call; the wake or
                // activation path refreshes instead.
                let idle = engine
                    .0
                    .inactive_since
                    .lock()
                    .unwrap()
                    .is_some_and(|since| since.elapsed() > Duration::from_secs(300));
                if engine.0.suspended.load(Ordering::Relaxed) || idle {
                    continue;
                }
                engine.refresh_selected_checks().await;
            }
        }));
    }

    pub fn stop_checks_watch(&self) {
        if let Some(watch) = self.0.checks_watch.lock().unwrap().take() {
            watch.abort();
        }
    }

    async fn refresh_selected_checks(&self) {
        let Some(request) = self.begin_check_request().await else {
            return;
        };
        let id = request.pr.id.clone();
        let node_id = request.pr.node_id.clone();
        let due = self.0.checks_due.lock().unwrap().clone();
        if due.is_some_and(|(due_id, at)| due_id == id && tokio::time::Instant::now() < at) {
            return;
        }
        let Ok(token) = self.account_token(&request.account, request.account_epoch).await else {
            return;
        };
        let checks = github::fetch_checks(&request.account, &token, &request.pr).await;
        let finished = self.finish_check_request(request, checks).await;
        let wait = {
            let state = self.0.state.lock().await;
            next_checks_wait(&state.stored.pull_requests, &id, now())
        };
        *self.0.checks_due.lock().unwrap() = Some((id, tokio::time::Instant::now() + wait));
        let Some((widget, notices, refresh)) = finished else {
            return;
        };
        if let Some(app) = self.0.app.as_ref() {
            platform::publish_widget(app, &widget);
            self.publish_tray().await;
            for notice in notices {
                platform::notify(app, &notice);
            }
        }
        if refresh {
            let _ = self.refresh_until(None, InboxLoad::Only([node_id].into())).await;
        }
    }

    async fn begin_check_request(&self) -> Option<CheckRequest> {
        let state = self.0.state.lock().await;
        if state.syncing {
            return None;
        }
        let id = state.selected.as_deref()?;
        let detail_checks_running = |pr: &PullRequest| {
            state.details.get(id).filter(|slot| slot.revision.same_file_revision(pr))
                .and_then(|slot| slot.data.as_ref())
                .is_some_and(|detail| detail["checksUnfinished"] == true
                    && detail["checkRevision"].as_u64() == Some(state.check_revision(id)))
        };
        let pr = state.stored.pull_requests.iter().find(|pr| {
            pr.id == id
                && pr.state == "open"
                && (triage::checks_running(pr) || detail_checks_running(pr))
                && !pr.updated_sha.is_empty()
                && !pr.node_id.is_empty()
        })?;
        let account = state
            .stored
            .accounts
            .iter()
            .find(|account| account.id == pr.account_id && account.enabled)?;
        if state
            .fetches
            .get(&account.id)
            .is_some_and(|status| status.paused(now()))
        {
            return None;
        }
        Some(CheckRequest {
            pr: pr.clone(),
            account: account.clone(),
            account_epoch: state.account_epoch(&account.id),
            sync_epoch: state.sync_epoch,
            selection_epoch: state.selection_epoch,
        })
    }

    async fn finish_check_request(
        &self,
        request: CheckRequest,
        result: Result<github::Checks, github::ProviderFailure>,
    ) -> Option<(Value, Vec<Value>, bool)> {
        let mut state = self.0.state.lock().await;
        if !state.has_account(&request.account, request.account_epoch) {
            return None;
        }
        let checks = match result {
            Ok(checks) => checks,
            Err(error) => {
                if error.retry_at.is_some() {
                    state
                        .fetches
                        .entry(request.account.id)
                        .or_default()
                        .update_limits(error.retry_at, error.rate_limit, now());
                }
                return None;
            }
        };
        let merged = checks.state.as_deref() == Some("merged");
        // A terminal state is useful even after the viewer moves on to another PR.
        if !merged
            && (state.syncing
                || state.sync_epoch != request.sync_epoch
                || state.selection_epoch != request.selection_epoch
                || state.selected.as_deref() != Some(&request.pr.id))
        {
            return None;
        }
        let mut candidate = state.stored.clone();
        let id = request.pr.id.clone();
        let refresh = if merged {
            if state.stored.knows_merge(&request.pr) {
                return None;
            }
            candidate.remember_merge(&request.pr);
            true
        } else {
            let target = candidate
                .pull_requests
                .iter_mut()
                .find(|pr| pr.same_file_revision(&request.pr))?;
            if !target.same_checks(&request.pr) {
                return None;
            }
            let mut updated = target.clone();
            if let Some(pr_state) = checks.state {
                updated.state = pr_state;
            }
            if checks.head_matches {
                updated.check_runs = checks.runs;
                updated.check_count = checks.count;
                updated.checks = checks.rollup.into();
                updated.checks_unfinished = checks.unfinished;
            }
            if updated.same_checks(target) {
                return None;
            }
            let refresh = !triage::checks_running(&updated)
                || triage::is_red(&updated.checks) && !triage::is_red(triage::check_rollup(target))
                || updated.state != "open";
            *target = updated;
            refresh
        };
        candidate.apply_merge_requests();
        let notices = notifications(&state.stored, &mut candidate, now());
        if let Err(error) = self.0.storage.save(&candidate) {
            state.error = Some(error);
        }
        state.stored = candidate;
        state.mark_checks_changed(id);
        reconcile(&mut state);
        Some((widget_snapshot(&state), notices, refresh))
    }

    #[cfg(any(target_os = "macos", target_os = "ios", test))]
    pub fn set_active(&self, active: bool) {
        let mut inactive_since = self.0.inactive_since.lock().unwrap();
        if active {
            *inactive_since = None;
        } else {
            inactive_since.get_or_insert_with(tokio::time::Instant::now);
        }
    }

    #[cfg(any(target_os = "macos", target_os = "ios", test))]
    pub fn set_low_power(&self, low_power: bool) {
        self.0.low_power.store(low_power, Ordering::Relaxed);
    }

    #[cfg(any(target_os = "macos", target_os = "ios", test))]
    pub fn set_suspended(&self, suspended: bool) {
        if self.0.suspended.swap(suspended, Ordering::Relaxed) && !suspended {
            self.0.poll_wake.notify_one();
        }
    }

    #[cfg(target_os = "ios")]
    pub(crate) fn announce_foreground(&self) {
        if let Some(app) = self.0.app.as_ref() {
            use tauri::Emitter;
            let _ = app.emit("ios://active", ());
        }
    }

    async fn clear_rate_limit_pauses(&self, account_id: Option<&str>) {
        let mut state = self.0.state.lock().await;
        github::clear_rate_limit_pauses(account_id);
        for (id, status) in &mut state.fetches {
            if account_id.is_none_or(|account_id| account_id == id) {
                status.clear_pause();
            }
        }
    }

    pub async fn refresh(&self) -> Result<(), String> {
        self.refresh_until(None, InboxLoad::Full).await
    }

    /// A timed poll: a light probe, then only the rows that changed.
    async fn refresh_polled(&self) -> Result<(), String> {
        self.refresh_until(None, InboxLoad::Changed).await
    }

    #[cfg(any(target_os = "ios", test))]
    pub(crate) async fn refresh_with_expiration(
        &self,
        expires: oneshot::Receiver<()>,
    ) -> Result<(), String> {
        self.refresh_until(Some(expires), InboxLoad::Full).await
    }

    async fn refresh_until(
        &self,
        mut expires: Option<oneshot::Receiver<()>>,
        mut load: InboxLoad,
    ) -> Result<(), String> {
        self.0.storage.ensure_writable()?;
        let background = load != InboxLoad::Full || expires.is_some();
        let asked = tokio::time::Instant::now();
        let _guard = tokio::select! {
            biased;
            _ = refresh_expired(&mut expires) => return Err("Background refresh expired.".into()),
            guard = self.0.refresh_gate.lock() => guard,
        };
        // Requests that queued behind one refresh share the next: it already saw what they
        // asked for, and GitHub limits how much query time an account may use a minute.
        if self.0.refreshed_from.lock().unwrap().is_some_and(|started| started > asked) {
            return Ok(());
        }
        let started = tokio::time::Instant::now();
        // Two full loads in a minute can use up GitHub's query time on their own.
        let recent = self.0.refreshed_from.lock().unwrap().is_some_and(|last| last.elapsed() < FULL_REFRESH_GAP);
        if load == InboxLoad::Full && recent {
            load = InboxLoad::Changed;
        }
        if self.0.demo {
            self.0.state.lock().await.stored.synced_at = Some(now());
            self.publish_tray().await;
            if load == InboxLoad::Full {
                *self.0.refreshed_from.lock().unwrap() = Some(started);
            }
            return Ok(());
        }
        self.restore_conditional().await;
        let (accounts, followed, attempts) = {
            let mut state = tokio::select! {
                biased;
                _ = refresh_expired(&mut expires) => return Err("Background refresh expired.".into()),
                guard = self.0.state.lock() => guard,
            };
            let epoch = now();
            let accounts = state
                .stored
                .accounts
                .iter()
                .filter(|account| {
                    account.enabled
                        && !state
                            .fetches
                            .get(&account.id)
                            .is_some_and(|status| status.paused(epoch))
                })
                .map(|account| (account.clone(), state.account_epoch(&account.id)))
                .collect::<Vec<_>>();
            state.syncing = !accounts.is_empty();
            if state.syncing {
                state.sync_epoch += 1;
            }
            (
                accounts,
                state.stored.preferences.followed_repos.clone(),
                state.stored.merge_requests.clone(),
            )
        };
        let mut tasks = tokio::task::JoinSet::new();
        let refresh = if expires.is_some() {
            github::InboxRefresh::Background
        } else {
            github::InboxRefresh::Foreground
        };
        for (account, account_epoch) in accounts {
            let followed = followed.clone();
            let attempts: Vec<_> = attempts
                .iter()
                .filter(|(_, a)| a.account_id == account.id && a.outcome.active())
                .map(|(id, a)| (id.clone(), a.clone()))
                .collect();
            let engine = self.clone();
            let load = load.clone();
            tasks.spawn(async move {
                let mut merge_updates = Vec::new();
                let result = match engine.account_token(&account, account_epoch).await {
                    Ok(token) => {
                        for (id, attempt) in attempts {
                            match github::poll_merge(&account, &token, &attempt).await {
                                Ok(Some(outcome)) if outcome != attempt.outcome => {
                                    merge_updates.push((id, attempt, outcome));
                                }
                                Err(error) => return ((account, account_epoch, Err(error)), merge_updates),
                                _ => {}
                            }
                        }
                        github::fetch_inbox(&account, &token, &followed, refresh, &load).await
                    }
                    Err(error) => Err(error.into()),
                };
                ((account, account_epoch, result), merge_updates)
            });
        }
        let mut results = Vec::new();
        loop {
            let result = tokio::select! {
                biased;
                _ = refresh_expired(&mut expires) => {
                    tasks.abort_all();
                    github::purge_forgotten();
                    return self.cancel_refresh().await;
                }
                result = tasks.join_next() => result,
            };
            let Some(result) = result else { break };
            if let Ok((result, updates)) = result {
                let mut state = self.0.state.lock().await;
                if state.has_account(&result.0, result.1) {
                    for (id, previous, outcome) in updates {
                        if state.stored.merge_requests.get(&id) == Some(&previous) {
                            apply_merge_outcome(&mut state, &id, outcome);
                        }
                    }
                }
                results.push(result);
            }
        }
        let finished = self.finish_refresh_until(results, expires, background).await;
        if finished.is_ok() && load == InboxLoad::Full {
            *self.0.refreshed_from.lock().unwrap() = Some(started);
        }
        github::purge_forgotten();
        if let Some(pages) = github::conditional_changes() {
            // A whole-file write: kept off the async workers.
            let core = self.0.clone();
            let saved = tokio::task::spawn_blocking(move || core.storage.save_conditional(&pages)).await;
            if !matches!(saved, Ok(Ok(()))) {
                github::conditional_unsaved();
            }
        }
        finished
    }

    async fn restore_conditional(&self) {
        if self.0.conditional_restored.swap(true, Ordering::AcqRel) || self.0.storage.read_error().is_some() {
            return;
        }
        let accounts: Vec<String> =
            self.0.state.lock().await.stored.accounts.iter().map(|account| account.id.clone()).collect();
        let core = self.0.clone();
        // A whole-file read: kept off the async workers.
        if let Ok(pages) = tokio::task::spawn_blocking(move || core.storage.load_conditional()).await {
            github::restore_conditional(pages, &accounts);
        }
    }

    async fn cancel_refresh(&self) -> Result<(), String> {
        let mut state = self.0.state.lock().await;
        state.syncing = false;
        state.labels_changed_during_sync.clear();
        state.assignees_changed_during_sync.clear();
        Err("Background refresh expired.".into())
    }

    #[cfg(test)]
    async fn finish_refresh(&self, results: Vec<InboxResult>) -> Result<(), String> {
        self.finish_refresh_until(results, None, false).await
    }

    async fn finish_refresh_until(
        &self,
        results: Vec<InboxResult>,
        mut expires: Option<oneshot::Receiver<()>>,
        background: bool,
    ) -> Result<(), String> {
        let mut errors = Vec::new();
        let mut hidden = 0;
        let (widget, notifications, pending_links, auto_requests, retry_mergeability) = {
            let mut state = tokio::select! {
                biased;
                _ = refresh_expired(&mut expires) => return self.cancel_refresh().await,
                guard = self.0.state.lock() => guard,
            };
            let mut candidate = state.stored.clone();
            let mut synced = false;
            let mut had_result = false;
            let mut only_offline_errors = true;
            let mut synced_accounts = BTreeSet::new();
            let mut omissions = BTreeMap::new();
            let epoch = now();
            // An error already on screen stays until a refresh succeeds.
            let may_hide = background && state.error.is_none() && candidate.synced_at.is_some();
            candidate.suppressed.retain(|_, until| *until > epoch);
            let enabled_ids: BTreeSet<String> = candidate
                .accounts
                .iter()
                .filter(|account| account.enabled)
                .map(|account| account.id.clone())
                .collect();
            state.fetches.retain(|id, _| enabled_ids.contains(id));
            candidate
                .inbox_omissions
                .retain(|id, _| enabled_ids.contains(id));
            candidate
                .pull_requests
                .retain(|pr| enabled_ids.contains(&pr.account_id));
            let mut failed_accounts = HashSet::new();
            let mut recent_labels = std::mem::take(&mut state.labels_changed_during_sync);
            let mut recent_assignees = std::mem::take(&mut state.assignees_changed_during_sync);
            for (account, account_epoch, result) in results {
                if !state.has_account(&account, account_epoch) {
                    continue;
                }
                had_result = true;
                match result {
                    Ok(inbox) if inbox.unchanged => {
                        synced = true;
                        synced_accounts.insert(account.id.clone());
                        let status = state.fetches.entry(account.id.clone()).or_default();
                        status.update_limits(None, inbox.rate_limit, epoch);
                        status.temporary_failures = 0;
                    }
                    Ok(inbox) => {
                        synced = true;
                        synced_accounts.insert(account.id.clone());
                        candidate.merged_pulls.extend(
                            inbox
                                .merged_nodes
                                .into_iter()
                                .map(|node| (account.host.to_ascii_lowercase(), node)),
                        );
                        if let Some(avatar_url) = inbox.avatar_url {
                            if let Some(saved) = candidate
                                .accounts
                                .iter_mut()
                                .find(|saved| saved.id == account.id)
                            {
                                saved.avatar_url = avatar_url;
                            }
                        }
                        let status = state.fetches.entry(account.id.clone()).or_default();
                        omissions.insert(account.id.clone(), inbox.omissions);
                        status.update_limits(None, inbox.rate_limit, epoch);
                        if let Some(error) = inbox.page_failure {
                            hidden += usize::from(status.hides(&error) && may_hide);
                            status.update_limits(error.retry_at, error.rate_limit, epoch);
                            errors.push(format!("{}: {}", account.login, error.message));
                        } else {
                            status.temporary_failures = 0;
                        }
                        let previous: HashMap<_, _> = candidate
                            .pull_requests
                            .iter()
                            .filter(|pr| pr.account_id == account.id)
                            .map(|pr| (pr.id.as_str(), pr))
                            .collect();
                        let mut updated = Vec::new();
                        for mut pr in inbox.pull_requests {
                            if candidate.suppressed.contains_key(&pr.id) {
                                continue;
                            }
                            if let Some(labels) = recent_labels.remove(&pr.id) {
                                pr.labels = labels;
                            }
                            if let Some(assignees) = recent_assignees.remove(&pr.id) {
                                set_pr_assignees(&mut pr, assignees);
                            }
                            if candidate
                                .reviewed
                                .get(&pr.id)
                                .is_some_and(|mark| mark.suppresses(&pr.updated_sha, epoch))
                            {
                                if let Some(old) = previous.get(pr.id.as_str()) {
                                    if pr.review_pending && old.updated_sha == pr.updated_sha {
                                        pr.viewer_review_state.clone_from(&old.viewer_review_state);
                                    }
                                }
                                pr.clear_review_obligation();
                            }
                            if let Some(old) = previous.get(pr.id.as_str()) {
                                pr.keep_changed_paths(old);
                                if !old.same_checks(&pr)
                                    || !old.same_file_revision(&pr)
                                    || old.in_merge_queue != pr.in_merge_queue
                                {
                                    state.mark_checks_changed(pr.id.clone());
                                }
                            }
                            updated.push(pr);
                        }
                        candidate
                            .pull_requests
                            .retain(|pr| pr.account_id != account.id);
                        candidate.pull_requests.extend(updated);
                    }
                    Err(error) => {
                        only_offline_errors &= error.offline;
                        let status = state.fetches.entry(account.id.clone()).or_default();
                        hidden += usize::from(status.hides(&error) && may_hide);
                        status.update_limits(error.retry_at, error.rate_limit, epoch);
                        // A temporary failure keeps the saved rows, as a rate-limit pause does.
                        if !error.temporary && error.retry_at.is_none() && !status.paused(epoch) {
                            failed_accounts.insert(account.id.clone());
                        }
                        errors.push(format!("{}: {}", account.login, error.message));
                    }
                }
            }
            let paused = state
                .fetches
                .iter()
                .any(|(id, status)| !synced_accounts.contains(id) && status.paused(epoch));
            if had_result {
                state.offline = !synced && only_offline_errors && !paused;
                state.low_budget = state
                    .fetches
                    .values()
                    .any(|status| status.rate_limit.is_some_and(|budget| budget.is_low(epoch)));
                state.poll_failures = if synced {
                    0
                } else {
                    state.poll_failures.saturating_add(1)
                };
            }
            if synced {
                if failed_accounts.is_empty()
                    || candidate
                        .pull_requests
                        .iter()
                        .any(|pr| synced_accounts.contains(&pr.account_id))
                {
                    candidate
                        .pull_requests
                        .retain(|pr| !failed_accounts.contains(&pr.account_id));
                    drop_redundant_follows(&mut candidate.pull_requests);
                    candidate.synced_at = Some(epoch);
                    candidate
                        .inbox_omissions
                        .retain(|id, _| !failed_accounts.contains(id));
                    candidate.inbox_omissions.extend(omissions);
                } else {
                    synced_accounts.clear();
                    candidate
                        .pull_requests
                        .clone_from(&state.stored.pull_requests);
                    candidate
                        .pull_requests
                        .retain(|pr| enabled_ids.contains(&pr.account_id));
                }
                candidate.reviewed.retain(|id, mark| {
                    candidate
                        .pull_requests
                        .iter()
                        .any(|pr| pr.id == *id && mark.suppresses(&pr.updated_sha, epoch))
                });
            }
            candidate.apply_merge_requests();
            let retry_mergeability = synced
                && mark_unknown_mergeability(
                    &mut state.retried_mergeability,
                    &candidate.pull_requests,
                );
            candidate.merge_requests.retain(|id, attempt| {
                attempt.outcome.active()
                    || !synced_accounts.contains(&attempt.account_id)
                    || candidate.pull_requests.iter().any(|pr| &pr.id == id)
            });
            let notifications = notifications(&state.stored, &mut candidate, epoch);
            // A sync that changed nothing but its own time writes nothing: a save rewrites the
            // whole inbox and waits for the disk. `flush` saves the time at exit.
            let synced_at = std::mem::replace(&mut candidate.synced_at, state.stored.synced_at);
            let changed = candidate != state.stored;
            candidate.synced_at = synced_at;
            // A failed save anywhere left the file behind, so this sync saves even when unchanged.
            let persist_result = if changed || self.0.storage.unsaved() {
                self.0.storage.save(&candidate)
            } else {
                Ok(())
            };
            state.stored = candidate;
            if let Err(error) = persist_result {
                errors.push(error);
            }
            state.syncing = false;
            state.refreshed = true;
            reconcile(&mut state);
            state.error = (!state.offline && errors.len() > hidden).then(|| errors.join(" · "));
            let auto_requests = plan_stale_requests(&mut state, &synced_accounts);
            (
                widget_snapshot(&state),
                notifications,
                std::mem::take(&mut state.pending_links),
                auto_requests,
                retry_mergeability,
            )
        };
        if let Some(app) = self.0.app.as_ref() {
            platform::publish_widget(app, &widget);
            self.publish_tray().await;
            for notice in notifications {
                platform::notify(app, &notice);
            }
        }
        for url in pending_links {
            self.resolve_link(url).await;
        }
        self.request_stale_reviews(auto_requests).await;
        if retry_mergeability && self.0.app.is_some() {
            self.queue_mergeability_refresh();
        }
        self.queue_linear_refs();
        self.queue_changed_paths();
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors.join(" · "))
        }
    }

    pub async fn resolve_link(&self, url: Url) {
        if !is_merge_right_link(&url) {
            return;
        }
        let mut state = self.0.state.lock().await;
        let configured = state.stored.accounts.iter().any(|account| account.enabled);
        if url.host_str() == Some("pr")
            && !self.0.demo
            && configured
            && !state.refreshed
            && state.stored.pull_requests.is_empty()
        {
            state.pending_links.push(url);
            return;
        }
        let rows = triage::rank(
            &state.stored.pull_requests,
            &state.stored.preferences,
            &state.stored.accounts,
            now(),
        );
        let mut browser = None;
        let mut open_ticket = false;
        let target = match url.host_str() {
            // One scheme carries two link shapes. The native app's links name the account and
            // node (`github|host|login#node`). This app's own links carry the pull request id.
            Some("pr") => legacy_pr_target(&url, &state.stored.accounts)
                .and_then(|(account_id, node_id)| {
                    rows.iter()
                        .find(|row| row.pr.account_id == account_id && row.pr.node_id == node_id)
                })
                .or_else(|| {
                    let id = url
                        .path_segments()
                        .and_then(|mut segments| segments.next())
                        .unwrap_or_default();
                    let id = percent_encoding::percent_decode_str(id).decode_utf8_lossy();
                    rows.iter().find(|row| row.pr.id == id)
                }),
            Some("open") => {
                let target = external_link_target(&url);
                #[cfg(any(target_os = "android", target_os = "linux", target_os = "windows"))]
                if !target.as_ref().is_some_and(is_supported_link_target) {
                    return;
                }
                let found = target.as_ref().and_then(|url| {
                    let Some((workspace, key)) = linear::url_issue_ref(url) else {
                        return rows.iter().find(|row| row.pr.matches_page(url));
                    };
                    open_ticket = true;
                    rows.iter()
                        .find(|row| {
                            state
                                .ticket_url(&row.pr.id, &row.pr.url)
                                .and_then(|url| Url::parse(url).ok())
                                .is_some_and(|linked| {
                                    linear::url_issue_ref(&linked).is_some_and(
                                        |(linked_workspace, linked_key)| {
                                            linked_workspace.eq_ignore_ascii_case(workspace)
                                                && linked_key == key
                                        },
                                    )
                                })
                        })
                        .or_else(|| {
                            rows.iter().find(|row| {
                                state.ticket_url(&row.pr.id, &row.pr.url).is_none()
                                    && linear::references_issue(row.pr, &key)
                            })
                        })
                });
                if found.is_none() {
                    browser = target;
                }
                found
            }
            _ => None,
        };
        if let Some(row) = target {
            let id = row.pr.id.clone();
            let bucket = row.bucket.to_owned();
            state.select(Some(id.clone()));
            state.selected_bucket = bucket;
            state.open_pr = Some(id);
            state.open_ticket = open_ticket;
            state.open_serial = state.open_serial.wrapping_add(1);
        } else if browser.is_none() {
            show(
                &mut state,
                "That pull request isn't in your inbox.".into(),
                None,
            );
        }
        let may_refresh = configured && !state.low_budget;
        drop(state);
        #[cfg(any(target_os = "linux", target_os = "windows"))]
        if browser.is_none() {
            if let Some(app) = self.0.app.as_ref() {
                platform::show_main_window(app);
            }
        }
        if let (Some(app), Some(url)) = (self.0.app.as_ref(), browser) {
            let _ = platform::open_url(app, &url);
            if may_refresh {
                self.queue_poll();
            }
        }
        #[cfg(any(mobile, target_os = "linux", target_os = "windows"))]
        if let Some(app) = self.0.app.as_ref() {
            use tauri::Emitter;
            let _ = app.emit("native://deep-link", ());
        }
    }

    pub async fn dispatch(&self, action: &str, payload: Value) -> Result<Value, String> {
        match action {
            // The UI polls this. An inbox it has already seen answers null, so an idle window
            // moves no list over IPC and redraws nothing.
            "snapshot" => {
                let mut snapshot = self.snapshot(&payload).await;
                let stamp = stamp(&snapshot);
                if payload["seen"].as_str() == Some(stamp.as_str()) {
                    return Ok(Value::Null);
                }
                snapshot["stamp"] = json!(stamp);
                Ok(snapshot)
            }
            "refresh" => self.refresh().await.map(|_| json!(true)),
            "retryRateLimit" => {
                if let Some(id) = payload["id"].as_str() {
                    // The detail pane loads this PR next; refreshing the inbox here could
                    // spend the available budget before that request goes out.
                    let pr = self.pull_request(Some(id)).await?;
                    self.clear_rate_limit_pauses(Some(&pr.account_id)).await;
                } else {
                    self.clear_rate_limit_pauses(None).await;
                    self.refresh().await?;
                }
                Ok(json!(true))
            }
            "select" => {
                let mut state = self.0.state.lock().await;
                if state.open_pr.is_some()
                    && payload["openSerial"]
                        .as_u64()
                        .is_some_and(|serial| serial != state.open_serial)
                {
                    return Ok(json!(false));
                }
                if let Some(bucket) = payload["bucket"]
                    .as_str()
                    .filter(|key| triage::BUCKETS.iter().any(|(id, _)| id == key))
                {
                    state.selected_bucket = bucket.into();
                }
                designate(&mut state, payload["id"].as_str().map(str::to_owned));
                state.open_pr = None;
                Ok(json!(true))
            }
            "toggleFilter" => {
                let id = field(&payload, "id")?;
                let query = payload["query"].as_str().unwrap_or_default();
                let state = self.0.state.lock().await;
                let next = saved_filters(&state.stored)
                    .into_iter()
                    .find(|filter| {
                        filter.id == id && !state.stored.hidden_builtin_filters.contains(id)
                    })
                    .map(|filter| triage::toggle_filter(query, filter.query));
                Ok(json!(next.as_deref().unwrap_or(query)))
            }
            "saveFilter" => self.save_filter(&payload).await,
            "moveFilter" => self.move_filter(&payload).await,
            "setBuiltinFilterHidden" => self.set_builtin_filter_hidden(&payload).await,
            "deleteFilter" => {
                let id = field(&payload, "id")?;
                let mut state = self.0.state.lock().await;
                let mut candidate = state.stored.clone();
                let index = filter_index(&candidate, id)?;
                candidate.saved_filters.remove(index);
                candidate.filter_order.retain(|ordered_id| ordered_id != id);
                self.commit(&mut state, candidate)?;
                Ok(json!(true))
            }
            "copyText" => {
                let app = self.0.app.as_ref().ok_or("Clipboard is unavailable.")?;
                platform::copy_text(app, field(&payload, "text")?)?;
                Ok(json!(true))
            }
            "deepLink" => {
                let url =
                    Url::parse(field(&payload, "url")?).map_err(|_| "Invalid MergeRight link.")?;
                self.resolve_link(url).await;
                Ok(json!(true))
            }
            "ackLink" => {
                let mut state = self.0.state.lock().await;
                if payload["serial"].as_u64() == Some(state.open_serial) {
                    state.open_pr = None;
                }
                Ok(json!(true))
            }
            "openURL" | "openBrowser" => {
                let url = if action == "openURL" {
                    field(&payload, "url")?.to_owned()
                } else {
                    self.pull_request(payload["id"].as_str()).await?.url
                };
                let url = Url::parse(&url).map_err(|_| "Invalid link.")?;
                if url.scheme() != "https" {
                    return Err("Only HTTPS links can be opened.".into());
                }
                let app = self
                    .0
                    .app
                    .as_ref()
                    .ok_or("No application window is available.")?;
                platform::open_url(app, &url)?;
                Ok(json!(true))
            }
            // "Explore with sample data" and the way back: the engine cannot change mode while
            // it runs, so the app starts again.
            #[cfg(desktop)]
            "relaunch" => {
                let app = self
                    .0
                    .app
                    .as_ref()
                    .ok_or("No application window is available.")?;
                platform::relaunch(app, payload["sampleData"].as_bool() == Some(true))?;
                Ok(json!(true))
            }
            "settings" => Ok(self.settings().await),
            "saveSettings" => self.save_settings(&payload).await,
            "compactSidebar" | "diffLayout" => {
                let mut state = self.0.state.lock().await;
                let mut candidate = state.stored.clone();
                if action == "compactSidebar" {
                    candidate.preferences.compact_sidebar = !candidate.preferences.compact_sidebar;
                } else {
                    candidate.preferences.diff_layout =
                        if candidate.preferences.diff_layout == "split" {
                            "unified"
                        } else {
                            "split"
                        }
                        .into();
                }
                self.commit(&mut state, candidate)?;
                Ok(json!(true))
            }
            "addAccount" => {
                self.add_account(field(&payload, "host")?, field(&payload, "token")?)
                    .await
            }
            "removeAccount" | "toggleAccount" => {
                self.account_change(action, &payload, storage::remove_secret)
                    .await
            }
            "configureLinear" => {
                self.configure_linear(payload["token"].as_str().unwrap_or_default())
                    .await
            }
            "deviceCode" => {
                self.real_mode()?;
                let client_id = github_credentials::client_id()
                    .ok_or("GitHub device flow is disabled in this build.")?;
                let host = payload["host"].as_str().unwrap_or("github.com");
                self.0.github_credentials.request_code(host, &client_id).await
            }
            "devicePoll" => {
                self.real_mode()?;
                let client_id = github_credentials::client_id()
                    .ok_or("GitHub device flow is disabled in this build.")?;
                let host = github::github_dot_com(payload["host"].as_str().unwrap_or("github.com"))?;
                match self.0.github_credentials
                    .poll_code(&host, &client_id, field(&payload, "deviceCode")?)
                    .await?
                {
                    DevicePoll::Authorized(credential) => {
                        self.store_github_account(host, &credential.access_token, &credential.encode()?)
                            .await?;
                        Ok(json!({"authorized":true}))
                    }
                    DevicePoll::Status(response) => Ok(response),
                }
            }
            "requestNotifications" => {
                if let Some(app) = self.0.app.as_ref().filter(|_| !self.0.demo) {
                    return Ok(json!(platform::request_notifications(app).await));
                }
                Ok(json!(true))
            }
            "notificationStatus" => {
                let status = match self.0.app.as_ref().filter(|_| !self.0.demo) {
                    Some(app) => platform::notification_status(app).await,
                    None => "notDetermined",
                };
                Ok(json!(status))
            }
            "notificationSettings" => {
                if let Some(app) = self.0.app.as_ref() {
                    platform::open_notification_settings(app)?;
                }
                Ok(json!(true))
            }
            #[cfg(target_os = "ios")]
            "pasteToken" => Ok(json!(platform::paste_token().await)),
            // The clipboard read is a blocking round trip to Kotlin, so it stays off the async workers.
            #[cfg(target_os = "android")]
            "pasteToken" => {
                let text = match self.0.app.clone() {
                    Some(app) => tokio::task::spawn_blocking(move || platform::paste_token(&app))
                        .await
                        .ok()
                        .flatten(),
                    None => None,
                };
                Ok(json!(text))
            }
            "detail" | "cachedDetail" => self.detail(&payload, action == "cachedDetail").await,
            "detailFiles" => self.detail_files(&payload).await,
            "detailTicket" => self.detail_ticket(&payload).await,
            "rebuiltPatch" => self.rebuilt_patch(&payload).await,
            "filePreview" => self.file_preview(&payload).await,
            "fileText" => self.file_text(&payload).await,
            "fileFailures" => self.file_failures(&payload).await,
            "baseChangedPaths" => self.base_changed_paths(&payload).await,
            "attachment" => self.attachment(&payload).await,
            "conversationPage" | "checkDiagnostics" | "queueDetail" | "mergeLaterOptions" => {
                let pr = self.pull_request(payload["id"].as_str()).await?;
                self.perform_write_unlocked(pr, action, payload).await
            }
            "bookmark" => self.toggle_bookmark(&payload).await,
            "muteRepo" | "muteAuthor" => self.mute(action, &payload).await,
            "mergePreview" => {
                let pr = self.pull_request(payload["id"].as_str()).await?;
                if self.0.demo {
                    return Ok(json!({"stack":null, "queue":false, "mergeStatus":triage::merge_status(&pr)}));
                }
                let (account, token) = self.credentials(&pr).await?;
                let preview = github::merge_preview(&account, &token, &pr).await?;
                if preview["merged"] == true {
                    let mut state = self.0.state.lock().await;
                    self.confirm_merged(&mut state, &pr);
                    return Ok(preview);
                }
                let current = self.pull_request(Some(&pr.id)).await?;
                if !current.same_file_revision(&pr) {
                    return Err(github::REVISION_CHANGED.into());
                }
                Ok(preview)
            }
            "searchUsers" => {
                let pr = self.pull_request(payload["id"].as_str()).await?;
                self.perform_write_unlocked(pr, "searchUsers", payload)
                    .await
            }
            "write" => self.write(payload).await,
            "awaitApproval" => self.await_approval(payload["approval"].as_str()).await,
            "toastAction" => self.undo(payload["toast"].as_str()).await,
            "whatsNew" => Ok(json!(crate::whats_new::bundled())),
            "takeWhatsNew" => self.take_whats_new(crate::whats_new::bundle()).await,
            "keyboardShortcuts" => Ok(json!(include_str!("../../docs/keyboard.md"))),
            "acknowledgements" => Ok(json!(concat!(
                include_str!("../../LICENSE"),
                "\n\n",
                include_str!("../../THIRD_PARTY_NOTICES.md")
            ))),
            _ => Err("Unknown MergeRight command.".into()),
        }
    }

    async fn take_whats_new(
        &self,
        bundle: Option<&crate::whats_new::Bundle>,
    ) -> Result<Value, String> {
        // Sample data keeps no record of an earlier version, so every launch would count as an
        // update, and someone trying the app for the first time would be told what changed in it.
        let Some(bundle) = bundle.filter(|_| !self.0.demo) else {
            return Ok(json!([]));
        };
        let mut state = self.0.state.lock().await;
        let seen = state.stored.whats_new_seen_build.as_deref();
        if seen == Some(bundle.build.as_str()) {
            return Ok(json!([]));
        }
        let notes = bundle.unseen(seen);
        let mut candidate = state.stored.clone();
        candidate.whats_new_seen_build = Some(bundle.build.clone());
        self.0.storage.save(&candidate)?;
        state.stored = candidate;
        Ok(json!(notes))
    }

    async fn snapshot(&self, payload: &Value) -> Value {
        let mut state = self.0.state.lock().await;
        let phone = payload["phone"] == true;
        let query = payload["query"].as_str().unwrap_or_default();
        let query_match = triage::Query::new(query);
        if query_match.needs_paths() && !state.path_search {
            state.path_search = true;
            self.queue_changed_paths();
        }
        let scope = payload["scope"].as_str().unwrap_or("all");
        let when = now();
        let rows = triage::rank(
            &state.stored.pull_requests,
            &state.stored.preferences,
            &state.stored.accounts,
            when,
        );
        let held = held_approvals(&state);
        let mut sections = Map::new();
        let counts = triage::BUCKETS
            .iter()
            .map(|(id, title)| {
                // Keep rows from the tab's main bucket ahead of merged buckets within a section.
                let all = rows
                    .iter()
                    .filter(|row| row.bucket == *id && (!phone || row.phone_tab() == *id))
                    .chain(
                        rows.iter()
                            .filter(|row| phone && row.bucket != *id && row.phone_tab() == *id),
                    )
                    // Phone shows Following inside Watching, where an approved row stays.
                    .filter(|row| {
                        !(row.bucket == *id
                            && matches!(*id, "needsMyReview" | "following")
                            && held.contains(row.pr.id.as_str()))
                    });
                let counted = |row: &&triage::Rank<'_>| *id != "needsMyReview" || row.waiting_on_viewer();
                let total = all.clone().filter(counted).count();
                let scoped = all.filter(|row| triage::owner_admits(row.pr, scope));
                let scoped_total = scoped.clone().count();
                let matched = scoped.filter(|row| {
                    query_match.admits(row, when, state.ticket_url(&row.pr.id, &row.pr.url))
                });
                let shown = matched.clone().filter(counted).count();
                sections.insert((*id).to_owned(), triage::sections(matched));
                json!({"id":id,"title":title,"total":total,"shown":shown,"scopedTotal":scoped_total})
            })
            .collect::<Vec<_>>();
        for section in sections
            .values_mut()
            .filter_map(Value::as_array_mut)
            .flatten()
        {
            if let Some(pulls) = section["rows"].as_array_mut() {
                for pull in pulls {
                    let id = pull["id"].as_str().unwrap_or_default();
                    let pr_url = pull["url"].as_str().unwrap_or_default();
                    if let Some(url) = state.ticket_url(id, pr_url) {
                        pull["ticketUrl"] = json!(url);
                    } else if state.linear_configured
                        && linear::mentions_issue(
                            pull["title"].as_str().unwrap_or_default(),
                            pull["headRef"].as_str().unwrap_or_default(),
                        )
                    {
                        pull["ticketExpected"] = json!(true);
                    }
                }
            }
        }
        let owners = triage::owner_options(&rows, scope);
        let ready = rows.iter().filter(|row| row.ready).count();
        let tray = tray_snapshot(&rows, &state);
        let selection = state
            .selected
            .as_ref()
            .and_then(|id| rows.iter().find(|row| row.pr.id == *id));
        let open_pr_scope_mismatch = selection.is_some_and(|row| {
            state.open_pr.as_deref() == Some(row.pr.id.as_str())
                && !triage::owner_admits(row.pr, scope)
        });
        let next_selection = selection.and_then(|row| {
            if phone
                || triage::owner_admits(row.pr, scope)
                || state.open_pr.as_ref() == state.selected.as_ref()
            {
                None
            } else {
                Some(
                    sections
                        .get(row.bucket)
                        .and_then(|groups| groups[0]["rows"][0]["id"].as_str())
                        .map(str::to_owned),
                )
            }
        });
        let selected_row = selection.filter(|_| phone).map(|row| {
            let mut summary = row.to_json();
            if let Some(url) = state.ticket_url(&row.pr.id, &row.pr.url) {
                summary["ticketUrl"] = json!(url);
            } else if state.linear_configured
                && linear::mentions_issue(&row.pr.title, &row.pr.head_ref)
            {
                summary["ticketExpected"] = json!(true);
            }
            summary["phoneTab"] = json!(row.phone_tab());
            summary
        });
        let selected_checks = next_selection.as_ref().unwrap_or(&state.selected)
            .as_ref()
            .and_then(|id| state.stored.pull_requests.iter().find(|pr| pr.id == *id))
            .and_then(|pr| {
                let revision = state.check_revision(&pr.id);
                (revision > 0).then(|| json!({
                    "id":pr.id,"headSha":pr.updated_sha,"baseRef":pr.base_ref,"checks":pr.check_runs,
                    "rollup":triage::check_rollup(pr),"state":pr.state,"count":pr.check_count,"revision":revision,
                }))
            });
        let mut result = json!({
            "accounts":state.stored.accounts.len(),
            "accountRows":state.stored.accounts.iter().map(|account| {
                let mut row = json!(account);
                row["rateLimit"] = json!(state.fetches.get(&account.id).and_then(|status| status.rate_limit));
                row
            }).collect::<Vec<_>>(),
            "enabledAccounts":state.stored.accounts.iter().filter(|account| account.enabled).count(),
            "owners":owners,"buckets":counts,"sections":sections,
            "searchValues":triage::search_values(&rows, scope),
            "selected":next_selection.as_ref().unwrap_or(&state.selected),
            "selectedRow":selected_row,
            "recentWrites":state.recent_writes.iter()
                .filter(|(_, until)| **until > when).map(|(id, _)| id).collect::<Vec<_>>(),
            "selectedChecks":selected_checks,
            "selectedBucket":state.selected_bucket,
            "readyCount":ready,"openPR":state.open_pr,"openSerial":state.open_serial,
            "openPRScopeMismatch":open_pr_scope_mismatch,
            "storageError":self.0.storage.read_error(),
            "syncError":state.error,
            "syncEpoch":state.sync_epoch,
            "banner":inbox_notices(&state),
            "reviewOmitted":state.stored.inbox_omissions.values().map(|counts| counts.review).sum::<u64>(),
            "authoredOmitted":state.stored.inbox_omissions.values().map(|counts| counts.authored).sum::<u64>(),
            "teamSearchLimited":state.stored.inbox_omissions.values().any(|counts| counts.team_search_limited),
            "syncing":state.syncing,"offline":state.offline,"demo":self.0.demo,"syncedAt":state.stored.synced_at,
            "compactSidebar":state.stored.preferences.compact_sidebar,
            "sidebarShelf":state.stored.preferences.sidebar_shelf,
            "shelfDelayMs":state.stored.preferences.shelf_delay_ms,
            "diffLayout":state.stored.preferences.diff_layout,
            "diffPreferences":{
                "diffLayout":state.stored.preferences.diff_layout,
                "diffFontSize":state.stored.preferences.diff_font_size,
                "fileListWidth":state.stored.preferences.file_list_width,
                "wrapLongLines":state.stored.preferences.wrap_long_lines,
                "syntaxHighlightingEnabled":state.stored.preferences.syntax_highlighting_enabled,
                "showWhitespaceChanges":state.stored.preferences.show_whitespace_changes,
                "hideTestFiles":state.stored.preferences.hide_test_files,
                // The phone draws a PR's header at this zoom while its detail loads.
                "conversationZoom":state.stored.preferences.conversation_zoom,
                "ticketZoom":state.stored.preferences.ticket_zoom
            },
            "filters":saved_filters(&state.stored).into_iter().map(|filter| json!({
                "id":filter.id,"name":filter.name,"query":filter.query,"icon":filter.icon,
                "editable":!filter.id.starts_with("builtin."),
                "hidden":state.stored.hidden_builtin_filters.contains(filter.id),
                "active":query_match.contains_filter(filter.query)
            })).collect::<Vec<_>>(),
            "tray":tray,
            "toast":state.toast.as_ref().filter(|toast| toast.expires > tokio::time::Instant::now()).map(|toast|
                json!({"id":toast.id,"text":toast.text,"action":toast.undo.as_ref().map(|_| "Undo")})),
        });
        result["heldApprovals"] = json!(held);
        // Set here because the literal above is at the json! macro's recursion limit.
        result["sampleData"] = json!(self.0.demo && crate::sample_data_session());
        result["openTicket"] = json!(state.open_pr.is_some() && state.open_ticket);
        if let Some(next_selection) = next_selection {
            state.select(next_selection);
        }
        result
    }

    async fn save_filter(&self, payload: &Value) -> Result<Value, String> {
        let name = field(payload, "name")?.trim();
        let query = field(payload, "query")?.trim();
        if name.is_empty() {
            return Err("Enter a filter name.".into());
        }
        triage::validate_filter_query(query)?;
        let mut state = self.0.state.lock().await;
        let mut candidate = state.stored.clone();
        let index = payload["id"]
            .as_str()
            .map(|id| filter_index(&candidate, id))
            .transpose()?;
        let filter = SavedFilter {
            id: index.map_or_else(
                || uuid::Uuid::new_v4().to_string(),
                |index| candidate.saved_filters[index].id.clone(),
            ),
            name: name.into(),
            query: query.into(),
            icon: match payload.get("icon") {
                Some(value) => {
                    let icon = value.as_str().ok_or("Choose a filter icon.")?;
                    (icon != "bookmark").then(|| icon.to_owned())
                }
                None => index.and_then(|index| candidate.saved_filters[index].icon.clone()),
            },
        };
        if let Some(index) = index {
            candidate.saved_filters[index] = filter;
        } else {
            candidate.saved_filters.push(filter);
        }
        self.commit(&mut state, candidate)?;
        Ok(json!(true))
    }

    async fn set_builtin_filter_hidden(&self, payload: &Value) -> Result<Value, String> {
        let id = field(payload, "id")?;
        if !triage::BUILTIN_FILTERS.iter().any(|filter| filter.id == id) {
            return Err("That filter is not a built-in saved filter.".into());
        }
        let hidden = payload["hidden"]
            .as_bool()
            .ok_or("Choose whether to hide the filter.")?;
        let mut state = self.0.state.lock().await;
        let mut candidate = state.stored.clone();
        let changed = if hidden {
            candidate.hidden_builtin_filters.insert(id.to_owned())
        } else {
            candidate.hidden_builtin_filters.remove(id)
        };
        if changed {
            self.commit(&mut state, candidate)?;
        }
        Ok(json!(changed))
    }

    async fn move_filter(&self, payload: &Value) -> Result<Value, String> {
        let id = field(payload, "id")?;
        let target_id = field(payload, "targetId")?;
        let mut state = self.0.state.lock().await;
        let mut order: Vec<_> = saved_filters(&state.stored)
            .into_iter()
            .map(|filter| filter.id.to_owned())
            .collect();
        let index = order
            .iter()
            .position(|filter_id| filter_id == id)
            .ok_or("That saved filter no longer exists.")?;
        let destination = order
            .iter()
            .position(|filter_id| filter_id == target_id)
            .ok_or("The destination filter no longer exists.")?;
        if index == destination {
            return Ok(json!(false));
        }
        let moved = order.remove(index);
        order.insert(destination, moved);
        let mut candidate = state.stored.clone();
        candidate.filter_order = order;
        self.commit(&mut state, candidate)?;
        Ok(json!(true))
    }

    async fn settings(&self) -> Value {
        let state = self.0.state.lock().await;
        let credential_missing = if self.0.demo {
            Vec::new()
        } else {
            state
                .stored
                .accounts
                .iter()
                .filter(|account| github::is_supported_host(&account.host) && storage::secret(&account.id).is_none())
                .map(|account| account.id.clone())
                .collect()
        };
        let rate_limits: Map<String, Value> = state
            .fetches
            .iter()
            .filter_map(|(id, status)| status.rate_limit.map(|budget| (id.clone(), json!(budget))))
            .collect();
        json!({
            "accounts":state.stored.accounts,
            "preferences":state.stored.preferences,
            "demo":self.0.demo,
            "linearConfigured":state.linear_configured,
            "oauthAvailable":github_credentials::client_id().is_some(),
            "whatsNewAvailable":!crate::whats_new::bundled().is_empty(),
            "appVersion":app_version(self.0.app.as_ref()),
            "syncedAt":state.stored.synced_at,
            "syncError":state.error,
            "credentialMissing":credential_missing,
            "rateLimits":rate_limits,
        })
    }

    async fn save_settings(&self, payload: &Value) -> Result<Value, String> {
        self.save_settings_with_login_item(payload, platform::set_login_item)
            .await
    }

    async fn save_settings_with_login_item(
        &self,
        payload: &Value,
        set_login_item: impl Fn(bool) -> Result<(), String>,
    ) -> Result<Value, String> {
        self.0.storage.ensure_writable()?;
        let patch = payload["preferences"]
            .as_object()
            .ok_or("Preferences are required.")?;
        let should_refresh = {
            let mut state = self.0.state.lock().await;
            let mut candidate = state.stored.clone();
            let mut preferences =
                serde_json::to_value(&candidate.preferences).map_err(|error| error.to_string())?;
            let fields = preferences.as_object_mut().expect("preference fields");
            fields.extend(patch.clone());
            let mut preferences: Preferences =
                serde_json::from_value(preferences).map_err(|error| error.to_string())?;
            preferences.normalize();
            let refresh = candidate.preferences.followed_repos != preferences.followed_repos;
            let appearance = (candidate.preferences.appearance != preferences.appearance)
                .then(|| preferences.appearance.clone());
            let previous_login = candidate.preferences.launch_at_login;
            let changed_login = previous_login != preferences.launch_at_login && !self.0.demo;
            if changed_login {
                set_login_item(preferences.launch_at_login)?;
            }
            candidate.preferences = preferences;
            if let Err(error) = self.commit(&mut state, candidate) {
                if changed_login {
                    // SMAppService refuses changes that would leave registration unchanged.
                    set_login_item(previous_login).map_err(|recovery| {
                        format!("{error}. Could not restore the macOS login item: {recovery}")
                    })?;
                }
                return Err(error);
            }
            if let (Some(app), Some(appearance)) = (self.0.app.as_ref(), appearance) {
                apply_appearance(app, &appearance);
            }
            refresh
        };
        if should_refresh {
            self.queue_refresh();
        }
        self.queue_changed_paths();
        self.publish_home_count().await;
        self.publish_tray().await;
        Ok(self.settings().await)
    }

    async fn request_stale_reviews(&self, pending: Vec<(PullRequest, Vec<String>)>) {
        for (pr, reviewers) in pending {
            let _guard = self.0.write_gate.lock().await;
            {
                let state = self.0.state.lock().await;
                if !state.stored.preferences.re_request_stale_reviews
                    || !state
                        .stored
                        .pull_requests
                        .iter()
                        .any(|current| current.id == pr.id && current.updated_sha == pr.updated_sha)
                {
                    continue;
                }
            }
            if let Ok((account, token)) = self.credentials(&pr).await {
                if github::request_stale_reviews(&account, &token, &pr, &reviewers).await.is_ok() {
                    self.queue_action_refresh(&pr);
                }
            }
        }
    }

    async fn add_account(&self, host: &str, token: &str) -> Result<Value, String> {
        self.real_mode()?;
        let token = token.trim();
        if token.is_empty() {
            return Err("Enter a GitHub token.".into());
        }
        let host = github::github_dot_com(host)?;
        self.store_github_account(host, token, token).await
    }

    async fn store_github_account(
        &self,
        host: String,
        token: &str,
        saved: &str,
    ) -> Result<Value, String> {
        let profile = github::account(&host, token).await?;
        let account = {
            let _guard = self.0.write_gate.lock().await;
            let id = self.0.state.lock().await.stored.accounts.iter()
                .find(|account| {
                    github::is_supported_host(&account.host)
                        && account.login.eq_ignore_ascii_case(&profile.login)
                })
                .map(|account| account.id.clone())
                .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
            let mut credential = self.0.github_credentials.lock(&id).await;
            let mut state = self.0.state.lock().await;
            let mut candidate = state.stored.clone();
            let existing = candidate.accounts.iter_mut().find(|account| account.id == id);
            let account = if let Some(existing) = existing {
                existing.enabled = true;
                existing.host = host;
                existing.display_name = profile.display_name;
                existing.avatar_url = profile.avatar_url;
                existing.clone()
            } else {
                let added = Account {
                    id,
                    host,
                    login: profile.login,
                    display_name: profile.display_name,
                    avatar_url: profile.avatar_url,
                    enabled: true,
                };
                candidate.accounts.push(added.clone());
                added
            };
            candidate.had_accounts = true;
            let old = storage::secret(&account.id);
            storage::save_secret(&account.id, saved)?;
            if let Err(error) = self.commit(&mut state, candidate) {
                if let Some(old) = old {
                    let _ = storage::save_secret(&account.id, &old);
                } else {
                    let _ = storage::remove_secret(&account.id);
                }
                return Err(error);
            }
            credential.clear_pending();
            state.invalidate_account(&account.id);
            self.publish_account_configuration(&state);
            account
        };
        #[cfg(target_os = "ios")]
        {
            if let Some(app) = self.0.app.as_ref() {
                use tauri::Emitter;
                let _ = app.emit("ios://accounts-changed", ());
            }
            let _ = self.refresh().await;
        }
        #[cfg(not(target_os = "ios"))]
        self.queue_refresh();
        Ok(json!(account))
    }

    async fn account_change(
        &self,
        action: &str,
        payload: &Value,
        remove_credential: impl FnOnce(&str) -> Result<(), String>,
    ) -> Result<Value, String> {
        self.real_mode()?;
        self.persist_account_change(action, payload, remove_credential)
            .await?;
        self.queue_refresh();
        Ok(self.settings().await)
    }

    async fn persist_account_change(
        &self,
        action: &str,
        payload: &Value,
        remove_credential: impl FnOnce(&str) -> Result<(), String>,
    ) -> Result<(), String> {
        let id = field(payload, "id")?;
        {
            let _guard = self.0.write_gate.lock().await;
            let mut credential = if action == "removeAccount" {
                Some(self.0.github_credentials.lock(id).await)
            } else {
                None
            };
            let mut state = self.0.state.lock().await;
            let mut candidate = state.stored.clone();
            let account = candidate
                .accounts
                .iter()
                .find(|account| account.id == id)
                .cloned()
                .ok_or("Account unavailable.")?;
            if action == "removeAccount" {
                let pr_ids: BTreeSet<_> = candidate
                    .pull_requests
                    .iter()
                    .filter(|pr| pr.account_id == id)
                    .map(|pr| pr.id.clone())
                    .collect();
                // Paused and aged-out PRs can still have account-owned records on disk.
                let prefix = format!("{id}#");
                let belongs = |key: &str| key.starts_with(&prefix) || pr_ids.contains(key);
                candidate.accounts.retain(|account| account.id != id);
                candidate.pull_requests.retain(|pr| pr.account_id != id);
                candidate.inbox_omissions.remove(id);
                candidate.bookmarks.retain(|key, _| !belongs(key));
                candidate.reviewed.retain(|key, _| !belongs(key));
                candidate
                    .merge_requests
                    .retain(|_, attempt| attempt.account_id != id);
                candidate.suppressed.retain(|key, _| !belongs(key));
                candidate.notified.retain(|key| {
                    let pr_id = key.split_once('|').map_or(key.as_str(), |(pr_id, _)| pr_id);
                    !belongs(pr_id)
                });
            } else {
                let account = candidate
                    .accounts
                    .iter_mut()
                    .find(|account| account.id == id)
                    .ok_or("Account unavailable.")?;
                if !github::is_supported_host(&account.host) {
                    return Err("MergeRight supports accounts on GitHub.com only.".into());
                }
                account.enabled = payload["enabled"]
                    .as_bool()
                    .ok_or("Account status is required.")?;
                if !account.enabled {
                    candidate.inbox_omissions.remove(id);
                    candidate.pull_requests.retain(|pr| pr.account_id != id);
                }
            }
            if candidate.accounts.iter().all(|account| !account.enabled) {
                candidate.synced_at = None;
            }
            if let Some(credential) = credential.as_mut() {
                // Keep the account available for retry if Keychain or cache cleanup fails.
                remove_credential(id)?;
                credential.clear_pending();
                self.0.storage.remove_files(&account)?;
            }
            self.commit(&mut state, candidate)?;
            if action == "removeAccount" {
                // Only once the removal is saved: a failed one keeps the account and its cache.
                // The sync queued after this change writes the cache file without it.
                github::forget_account(id);
            }
            state.invalidate_account(id);
            self.publish_account_configuration(&state);
            self.publish_home_snapshot(&state);
        }
        Ok(())
    }

    async fn configure_linear(&self, token: &str) -> Result<Value, String> {
        self.real_mode()?;
        linear::forget_team_choices();
        let token = token.trim();
        if !token.is_empty() {
            linear::verify(token).await?;
        }
        let mut state = self.0.state.lock().await;
        if token.is_empty() {
            storage::remove_secret(storage::LINEAR)?;
        } else {
            storage::save_secret(storage::LINEAR, token)?;
        }
        state.linear_configured = !token.is_empty();
        state.linear_epoch += 1;
        state.linear_quiet_until = None;
        state.linear_refs.clear();
        drop(state);
        self.queue_linear_refs();
        Ok(json!(true))
    }

    fn queue_linear_refs(&self) {
        if self.0.demo || self.0.app.is_none() {
            return;
        }
        let engine = self.clone();
        tauri::async_runtime::spawn(async move { engine.refresh_linear_refs().await });
    }

    fn queue_changed_paths(&self) {
        if self.0.demo || self.0.app.is_none() {
            return;
        }
        let engine = self.clone();
        tauri::async_runtime::spawn(async move { engine.load_changed_paths().await });
    }

    /// Reads the changed paths that path rules and `path:` searches need and rows lack. After a
    /// failure it waits 5 minutes, so a pull request GitHub cannot list does not cost a
    /// request on every poll.
    async fn load_changed_paths(&self) {
        let _guard = self.0.paths_gate.lock().await;
        let wanted = {
            let state = self.0.state.lock().await;
            if state.low_budget || state.paths_quiet_until.is_some_and(|until| until > Instant::now()) {
                return;
            }
            paths_wanted(&state, now())
        };
        let mut failed = false;
        for (account, epoch, pulls) in wanted {
            let Ok(token) = self.account_token(&account, epoch).await else {
                failed = true;
                continue;
            };
            for batch in pulls.chunks(github::PATH_BATCH) {
                let lists = match github::changed_paths(&account, &token, batch).await {
                    Ok((budget, lists)) => {
                        let mut state = self.0.state.lock().await;
                        if !state.has_account(&account, epoch) {
                            break;
                        }
                        let status = state.fetches.entry(account.id.clone()).or_default();
                        status.update_limits(None, budget, now());
                        lists
                    }
                    Err(error) => {
                        failed = true;
                        let mut state = self.0.state.lock().await;
                        if state.has_account(&account, epoch) {
                            let status = state.fetches.entry(account.id.clone()).or_default();
                            status.update_limits(error.retry_at, error.rate_limit, now());
                        }
                        break;
                    }
                };
                let mut known = Vec::new();
                let mut unlisted = Vec::new();
                for (pr, list) in batch.iter().zip(lists) {
                    match list {
                        github::PathList::Known(paths) => known.push((pr.clone(), paths)),
                        github::PathList::NeedsFiles => unlisted.push(pr.clone()),
                        github::PathList::Moved => {}
                        github::PathList::Unavailable => failed = true,
                    }
                }
                let mut reads = futures_util::stream::iter(unlisted)
                    .map(|pr| {
                        let (engine, account, token) = (self.clone(), account.clone(), token.clone());
                        async move {
                            let files = match engine.cached_files(&pr).await {
                                Some(files) => Ok(files),
                                None => github::files(&account, &token, &pr).await,
                            };
                            (pr, files)
                        }
                    })
                    .buffered(3);
                while let Some((pr, files)) = reads.next().await {
                    match files {
                        Ok(files) if accepts_files(&files, &pr) => {
                            let paths = github::paths_of(&files, &pr);
                            known.push((pr, paths));
                        }
                        Err(error) if error == github::REVISION_CHANGED => {}
                        _ => failed = true,
                    }
                }
                self.save_changed_paths(&account, epoch, known).await;
            }
        }
        if failed {
            self.0.state.lock().await.paths_quiet_until = Some(Instant::now() + Duration::from_secs(300));
        }
    }

    async fn save_changed_paths(&self, account: &Account, epoch: u64, known: Vec<(PullRequest, ChangedPaths)>) {
        let mut state = self.0.state.lock().await;
        if known.is_empty() || !state.has_account(account, epoch) {
            return;
        }
        let mut candidate = state.stored.clone();
        for (loaded, paths) in known {
            if let Some(pr) = candidate.pull_requests.iter_mut().find(|pr| pr.same_file_revision(&loaded)) {
                pr.changed_paths = Some(paths);
            }
        }
        // A failed save keeps the old rows, and the next sync asks again.
        let _ = self.commit(&mut state, candidate);
    }

    async fn refresh_linear_refs(&self) {
        let _guard = self.0.linear_gate.lock().await;
        let (generation, pulls) = {
            let mut state = self.0.state.lock().await;
            let now = Instant::now();
            if !state.linear_configured || state.linear_quiet_until.is_some_and(|until| until > now)
            {
                return;
            }
            let state = &mut *state;
            let wanted: HashSet<&str> = state.stored.pull_requests.iter().map(|pr| pr.url.as_str()).collect();
            state.linear_refs.retain(|url, _| wanted.contains(url.as_str()));
            // Clone only the rows that need a lookup, not the whole inbox.
            let mut missing: Vec<_> = state
                .stored
                .pull_requests
                .iter()
                .filter(|pr| {
                    state
                        .linear_refs
                        .get(&pr.url)
                        .is_none_or(|entry| now >= entry.expires)
                })
                .cloned()
                .collect();
            missing.sort_by(|left, right| left.url.cmp(&right.url));
            missing.dedup_by(|left, right| left.url == right.url);
            (state.linear_epoch, missing)
        };
        if pulls.is_empty() {
            return;
        }
        let Some(token) = storage::secret(storage::LINEAR) else {
            return;
        };
        // Up to three chunks in flight; results still apply in order, and a failure stops
        // the rest (dropping the stream cancels them).
        let chunks: Vec<Vec<PullRequest>> = pulls.chunks(10).map(<[_]>::to_vec).collect();
        let mut lookups = futures_util::stream::iter(chunks)
            .map(|chunk| {
                let token = token.clone();
                async move {
                    let result = linear::lookup_references(&token, &chunk).await;
                    (chunk, result)
                }
            })
            .buffered(3);
        while let Some((chunk, result)) = lookups.next().await {
            let mut state = self.0.state.lock().await;
            if state.linear_epoch != generation {
                return;
            }
            let now = Instant::now();
            let Ok(references) = result else {
                state.linear_quiet_until = Some(now + Duration::from_secs(300));
                return;
            };
            for (pr, reference) in chunk.iter().zip(references) {
                let (url, ttl) = match reference {
                    Ok(Some(url)) => (Some(url), 900),
                    Ok(None) => (None, 900),
                    Err(()) => (
                        state
                            .linear_refs
                            .get(&pr.url)
                            .and_then(|entry| entry.url.clone()),
                        300,
                    ),
                };
                state.linear_refs.insert(
                    pr.url.clone(),
                    TicketReference {
                        url,
                        expires: now + Duration::from_secs(ttl),
                    },
                );
            }
        }
    }

    async fn pull_request(&self, id: Option<&str>) -> Result<PullRequest, String> {
        let state = self.0.state.lock().await;
        let id = id
            .or(state.selected.as_deref())
            .ok_or("Choose a pull request first.")?;
        state
            .stored
            .pull_requests
            .iter()
            .find(|pr| pr.id == id)
            .cloned()
            .ok_or_else(|| "That pull request has left the inbox.".into())
    }

    async fn detail(&self, payload: &Value, cache_only: bool) -> Result<Value, String> {
        let mut pr = match self.pull_request(payload["id"].as_str()).await {
            Ok(pr) => pr,
            Err(_) if cache_only => return Ok(Value::Null),
            Err(error) => return Err(error),
        };
        let (bookmarks, comments, preferences, linear_configured) = {
            let state = self.0.state.lock().await;
            (
                state
                    .stored
                    .bookmarks
                    .get(&pr.id)
                    .cloned()
                    .unwrap_or_default(),
                state.demo_comments.get(&pr.id).cloned().unwrap_or_default(),
                state.stored.preferences.clone(),
                state.linear_configured,
            )
        };
        let (mut detail, ticket) = if cache_only {
            match self.cached_detail(&pr).await {
                Some(detail) => (detail, Ok(Value::Null)),
                None => return Ok(Value::Null),
            }
        } else if self.0.demo {
            let issue = if pr.number == 101 {
                self.0.state.lock().await.demo_issue.clone()
            } else {
                None
            };
            (
                demo::detail(&pr, &comments),
                issue.map(Ok).unwrap_or(Ok(Value::Null)),
            )
        } else {
            let (detail, ticket, live) = self.live_detail(&pr).await?;
            if detail.is_null() {
                return Ok(Value::Null);
            }
            pr = live;
            (detail, ticket)
        };
        // Ranked after the live load, which can sync the inbox first (see live_detail).
        let (ranked, stack) = {
            let state = self.0.state.lock().await;
            if state.stored.knows_merge(&pr) {
                return Ok(Value::Null);
            }
            let rank = triage::rank(
                &state.stored.pull_requests,
                &state.stored.preferences,
                &state.stored.accounts,
                now(),
            );
            let entry = rank.iter().find(|entry| entry.pr.id == pr.id);
            let stack = entry
                .map(|entry| {
                    if entry.stack.len() < 2 && pr.native_stack.is_none() {
                        vec![]
                    } else {
                        entry.stack.iter().map(|pr| json!({
                            "id":pr.id,"title":pr.title,"number":pr.number,"repo":pr.repo,
                            "headRef":pr.head_ref,"baseRef":pr.base_ref,"position":pr.native_stack.as_ref().map(|s| s.position)
                        })).collect::<Vec<_>>()
                    }
                })
                .unwrap_or_default();
            let ranked = entry.map(|entry| {
                let mut summary = entry.to_json();
                if let Some(url) = state.ticket_url(&pr.id, &pr.url) {
                    summary["ticketUrl"] = json!(url);
                }
                summary
            });
            (ranked, stack)
        };
        let displayed_for_ticket = pr.clone();
        let mut displayed = pr;
        if let Some(rollup) = detail["checkRollup"].as_str() {
            displayed.checks = rollup.to_owned();
            displayed.check_runs = detail["checks"].as_array().cloned().unwrap_or_default();
            displayed.check_count = detail["checkCount"].as_u64().and_then(|count| count.try_into().ok());
            displayed.checks_unfinished = detail["checksUnfinished"] == true;
            if let Some(state) = detail["state"].as_str() {
                displayed.state = state.to_owned();
            }
        }
        // The ranked row carries the matches; the raw paths stay in the engine.
        displayed.changed_paths = None;
        let mut summary = serde_json::to_value(&displayed).map_err(|error| error.to_string())?;
        summary["checks"] = json!(triage::check_rollup(&displayed));
        summary["mergeStatus"] = triage::merge_status(&displayed);
        let fields = detail
            .as_object_mut()
            .ok_or("GitHub returned an invalid review response.")?;
        fields.extend([
            ("pr".into(), summary),
            ("ranked".into(), json!(ranked)),
            ("stack".into(), json!(stack)),
            ("bookmarks".into(), json!(bookmarks)),
            ("preferences".into(), json!(preferences)),
        ]);
        // The cached and live responses both leave the ticket to `detailTicket`; saying so on
        // the cached one too keeps the Linear tab on "Loading ticket…" instead of "none" first.
        if linear_configured && !self.0.demo {
            fields.insert("ticketPending".into(), json!(true));
            // A known link or an issue key in the title or branch: the UI shows the Linear tab
            // from the first render instead of popping it in when the lookup lands.
            let expected = ranked.as_ref().is_some_and(|row| row["ticketUrl"].is_string())
                || linear::mentions_issue(&displayed_for_ticket.title, &displayed_for_ticket.head_ref);
            fields.insert("ticketExpected".into(), json!(expected));
        }
        match ticket {
            Ok(ticket) => {
                fields.insert("linear".into(), ticket);
            }
            Err(error) => {
                fields.insert("linearError".into(), json!(error));
            }
        }
        Ok(detail)
    }

    async fn cached_detail(&self, pr: &PullRequest) -> Option<Value> {
        let state = self.0.state.lock().await;
        let account = state
            .stored
            .accounts
            .iter()
            .find(|account| account.enabled && account.id == pr.account_id)?;
        let current = ensure_file_revision(&state.stored, pr).ok()?;
        let slot = state
            .details
            .get(&pr.id)
            .filter(|slot| slot.revision.same_file_revision(pr));
        if slot.is_some_and(|slot| slot.revision_rejected) {
            return None;
        }
        let files = self.revision_files(slot, account, current);
        let mut detail = match slot.and_then(|slot| slot.data.clone()) {
            Some(detail) => detail,
            None if files.is_some() => inbox_detail(current),
            None => return None,
        };
        detail["files"] = json!(files);
        detail["labels"] = json!(current.labels);
        if let Some(assignees) = &current.assignees {
            detail["assignees"] = json!(assignees);
        }
        let check_revision = state.check_revision(&pr.id);
        if check_revision > detail["checkRevision"].as_u64().unwrap_or_default()
            || detail["checks"].is_null()
        {
            apply_check_snapshot(&mut detail, current, check_revision);
        }
        detail["errors"]["detail"] = json!("Showing saved pull request data while GitHub updates.");
        Some(detail)
    }

    fn file_revision<'a>(
        state: &'a State,
        payload: &Value,
    ) -> Result<(PullRequest, Account, u64, Option<&'a DetailSlot>), String> {
        let id = field(payload, "id")?;
        let head = field(payload, "headSha")?;
        let base = field(payload, "baseRef")?;
        let pr = state
            .stored
            .pull_requests
            .iter()
            .find(|pr| pr.id == id && pr.updated_sha == head && pr.base_ref == base)
            .cloned()
            .ok_or(github::REVISION_CHANGED)?;
        let account = state
            .stored
            .accounts
            .iter()
            .find(|account| account.id == pr.account_id && account.enabled)
            .cloned()
            .ok_or("The GitHub account is disabled or unavailable.")?;
        let account_epoch = state.account_epoch(&account.id);
        let slot = state
            .details
            .get(id)
            .filter(|slot| slot.revision.same_file_revision(&pr));
        if slot.is_some_and(|slot| slot.revision_rejected) {
            return Err(github::REVISION_CHANGED.into());
        }
        Ok((pr, account, account_epoch, slot))
    }

    async fn file_request(
        &self,
        payload: &Value,
        commit: Option<&str>,
    ) -> Result<Option<FileRequest>, String> {
        let path = field(payload, "path")?;
        let state = self.0.state.lock().await;
        let (pr, account, account_epoch, slot) = Self::file_revision(&state, payload)?;
        let matches = |file: &Value| file["path"].as_str() == Some(path);
        let file = if self.0.demo {
            demo::fixture_files(&pr).into_iter().find(matches)
        } else if let Some(sha) = commit {
            let announced = slot
                .and_then(|slot| slot.data.as_ref())
                .and_then(|data| data["commits"].as_array())
                .is_some_and(|commits| {
                    commits.iter().any(|entry| {
                        entry["oid"].as_str().or_else(|| entry["sha"].as_str()) == Some(sha)
                    })
                });
            if !announced {
                return Ok(None);
            }
            state
                .commit_files
                .get(&(account.id.clone(), sha.to_ascii_lowercase()))
                .and_then(Value::as_array)
                .and_then(|files| files.iter().find(|file| matches(file)))
                .cloned()
        } else if let Some(files) = slot.and_then(|slot| slot.files.as_ref()) {
            files.iter().find(|file| matches(file)).cloned()
        } else {
            self.0
                .storage
                .load_files(&account, &pr)
                .and_then(|files| files.into_iter().find(matches))
        };
        Ok(file.map(|file| FileRequest {
            pr,
            account,
            account_epoch,
            file,
        }))
    }

    async fn read_file_revisions(
        &self,
        request: &FileRequest,
        revisions: rebuilt_patch::FileRevisions<'_>,
    ) -> Result<(github::RevisionContents, github::RevisionContents), String> {
        if self.0.demo {
            let load = |revision: Option<rebuilt_patch::FileRevision<'_>>, at_head| match revision {
                Some(revision) => demo::fixture_file_contents(revision.path, at_head)
                    .map(Some)
                    .ok_or_else(|| "The demo does not contain this file revision.".into()),
                None => Ok(None),
            };
            return Ok((load(revisions.before, false), load(revisions.after, true)));
        }
        let token = self.account_token(&request.account, request.account_epoch).await?;
        github::file_revisions(&request.account, &token, &request.pr, revisions).await
    }

    async fn validate_file_request(&self, request: &FileRequest) -> Result<(), String> {
        let state = self.0.state.lock().await;
        Self::validate_file_revision(&state, &request.pr, &request.account, request.account_epoch)?;
        Ok(())
    }

    fn validate_file_revision<'a>(
        state: &'a State,
        pr: &PullRequest,
        account: &Account,
        epoch: u64,
    ) -> Result<&'a PullRequest, String> {
        if !state.has_account(account, epoch) {
            return Err("The GitHub account changed while loading this file.".into());
        }
        let current = ensure_file_revision(&state.stored, pr)?;
        if state
            .details
            .get(&pr.id)
            .is_some_and(|slot| slot.revision.same_file_revision(pr) && slot.revision_rejected)
        {
            return Err(github::REVISION_CHANGED.into());
        }
        Ok(current)
    }

    async fn rebuilt_patch(&self, payload: &Value) -> Result<Value, String> {
        let Some(request) = self.file_request(payload, None).await? else {
            return Ok(json!({"patch": null}));
        };
        let Some(revisions) = rebuilt_patch::withheld_file_revisions(&request.pr, &request.file)
        else {
            return Ok(json!({"patch": null}));
        };
        let (before, after) = self.read_file_revisions(&request, revisions).await?;
        let patch = match (before, after) {
            (Ok(before), Ok(after)) => tokio::task::spawn_blocking(move || {
                rebuilt_patch::unified_patch(before.as_deref(), after.as_deref())
            })
            .await
            .map_err(|_| "Could not rebuild the file patch.")?,
            (Err(error), _) | (_, Err(error))
                if self.0.demo || error == github::DOWNLOAD_LIMIT_ERROR =>
            {
                None
            }
            (Err(error), _) | (_, Err(error)) => return Err(error),
        };
        self.validate_file_request(&request).await?;
        Ok(json!({"patch":patch}))
    }

    async fn attachment(&self, payload: &Value) -> Result<Value, String> {
        let url =
            attachment::https(field(payload, "url")?).ok_or("Use an HTTPS attachment URL.")?;
        let video = match field(payload, "kind")? {
            "image" => false,
            "video" => true,
            _ => return Err("Unknown attachment type.".into()),
        };
        let pr = self.pull_request(Some(field(payload, "id")?)).await?;
        let (account, epoch) = {
            let state = self.0.state.lock().await;
            let account = state
                .stored
                .accounts
                .iter()
                .find(|account| account.id == pr.account_id && account.enabled)
                .cloned()
                .ok_or("The GitHub account is disabled or unavailable.")?;
            let epoch = state.account_epoch(&account.id);
            (account, epoch)
        };
        let authorization = if self.0.demo {
            None
        } else {
            let github_token = if github::is_supported_host(&account.host)
                && attachment::https(&account.host)
                    .is_some_and(|host| attachment::same_origin(&url, &host))
            {
                self.optional_account_token(&account, epoch).await?
            } else {
                None
            };
            attachment::authorization(
                &url,
                &account.host,
                || github_token,
                || storage::secret(storage::LINEAR),
            )?
        };
        let result = attachment::load(url, authorization, video).await?;
        if !self.0.state.lock().await.has_account(&account, epoch) {
            return Err("The GitHub account changed while loading this attachment.".into());
        }
        Ok(result)
    }

    async fn file_preview(&self, payload: &Value) -> Result<Value, String> {
        let Some(request) = self.file_request(payload, None).await? else {
            return Ok(Value::Null);
        };
        let Some(kind) = file_preview::Kind::for_file(&request.file) else {
            return Ok(Value::Null);
        };
        let Some(revisions) = rebuilt_patch::file_revisions(&request.pr, &request.file) else {
            return Ok(Value::Null);
        };
        let (before, after) = self.read_file_revisions(&request, revisions).await?;
        let preview = tokio::task::spawn_blocking(move || kind.preview(before, after))
            .await
            .map_err(|_| "Could not prepare the file preview.")?;
        self.validate_file_request(&request).await?;
        Ok(preview)
    }

    async fn file_text(&self, payload: &Value) -> Result<Value, String> {
        let commit = payload["commit"].as_str().filter(|sha| !sha.is_empty());
        let Some(request) = self.file_request(payload, commit).await? else {
            return Ok(Value::Null);
        };
        if request.file["binary"] == true {
            return Ok(Value::Null);
        }
        let Some(mut after) =
            rebuilt_patch::file_revisions(&request.pr, &request.file).and_then(|pair| pair.after)
        else {
            return Ok(Value::Null);
        };
        if let Some(sha) = commit {
            after.reference = sha;
        }
        let revisions = rebuilt_patch::FileRevisions {
            before: None,
            after: Some(after),
        };
        let (_, after) = self.read_file_revisions(&request, revisions).await?;
        self.validate_file_request(&request).await?;
        let bytes = after?;
        Ok(json!(bytes.as_deref().and_then(rebuilt_patch::text)))
    }

    async fn file_failures(&self, payload: &Value) -> Result<Value, String> {
        let (pr, account, epoch, revision, checks) = {
            let state = self.0.state.lock().await;
            let (pr, account, epoch, slot) = Self::file_revision(&state, payload)?;
            let revision = state.check_revision(&pr.id);
            let fixture;
            let checks = if self.0.demo {
                fixture = demo::checks(&pr);
                &fixture
            } else {
                slot.and_then(|slot| slot.data.as_ref())
                    .filter(|detail| detail["checkRevision"].as_u64() == Some(revision))
                    .and_then(|detail| detail["checks"].as_array())
                    .unwrap_or(&pr.check_runs)
            };
            let failing = checks
                .iter()
                .filter(|check| {
                    matches!(
                        check["state"].as_str(),
                        Some("failure" | "error" | "timed_out" | "action_required")
                    )
                })
                .cloned()
                .collect::<Vec<_>>();
            (pr, account, epoch, revision, failing)
        };
        if checks.is_empty() {
            return Ok(json!([]));
        }
        let reports = if self.0.demo {
            let mut reports = checks
                .iter()
                .map(|check| github::failure_report(check, &demo::check_report(&pr, check)))
                .collect::<Vec<_>>();
            github::sort_failure_reports(&mut reports);
            reports
        } else {
            let token = self.account_token(&account, epoch).await?;
            github::failure_excerpts(&account, &token, &pr, &checks).await?
        };
        let state = self.0.state.lock().await;
        Self::validate_file_revision(&state, &pr, &account, epoch)?;
        if state.check_revision(&pr.id) != revision {
            return Err("The pull request checks changed while reading the logs.".into());
        }
        Ok(json!(reports))
    }

    async fn base_changed_paths(&self, payload: &Value) -> Result<Value, String> {
        let (pr, account, epoch) = {
            let state = self.0.state.lock().await;
            let (pr, account, epoch, _) = Self::file_revision(&state, payload)?;
            (pr, account, epoch)
        };
        if !pr.conflicted {
            return Ok(json!([]));
        }
        let paths = if self.0.demo {
            demo::base_changed_paths(&pr)
        } else {
            let token = self.account_token(&account, epoch).await?;
            github::base_changed_paths(&account, &token, &pr).await?
        };
        let state = self.0.state.lock().await;
        let current = Self::validate_file_revision(&state, &pr, &account, epoch)?;
        if !current.conflicted {
            return Ok(json!([]));
        }
        Ok(json!(paths))
    }

    async fn begin_detail(
        &self,
        pr: &PullRequest,
    ) -> Result<(DetailRequest, Option<Vec<Value>>), String> {
        let mut state = self.0.state.lock().await;
        let account = state
            .stored
            .accounts
            .iter()
            .find(|account| account.id == pr.account_id && account.enabled)
            .cloned()
            .ok_or("The GitHub account is disabled or unavailable.")?;
        ensure_file_revision(&state.stored, pr)?;
        state.detail_serial += 1;
        let request = DetailRequest {
            account_epoch: state.account_epoch(&account.id),
            serial: state.detail_serial,
            check_revision: state.check_revision(&pr.id),
            account,
        };
        let slot = state.details.entry(pr.id.clone()).or_default();
        if !slot.revision.same_file_revision(pr) {
            *slot = DetailSlot {
                account_id: pr.account_id.clone(),
                revision: pr.clone(),
                ..DetailSlot::default()
            };
        }
        slot.serial = request.serial;
        let files = self.revision_files(Some(slot), &request.account, pr);
        if files.is_some() {
            slot.files = files.clone();
        }
        // Each slot holds a full detail and its patches; the disk cache serves older pull requests.
        while state.details.len() > MAX_DETAILS {
            let Some(oldest) = state.details.iter().min_by_key(|(_, slot)| slot.serial).map(|(id, _)| id.clone()) else { break };
            state.details.remove(&oldest);
        }
        Ok((request, files))
    }

    // The conversation, the file list and the Linear ticket load separately, so the pane
    // never waits on the slowest of the three. Files not cached yet come from `detailFiles`, the ticket from
    // `detailTicket`; the response marks each with `filesPending` / `ticketPending`.
    /// Also returns the row the detail belongs to. When GitHub is ahead of the inbox row, one
    /// sync brings the row there and the detail loads again for it: rows change only in syncs,
    /// and the view never shows a revision the inbox does not hold.
    async fn live_detail(
        &self,
        pr: &PullRequest,
    ) -> Result<(Value, Result<Value, String>, PullRequest), String> {
        let mut pr = pr.clone();
        let mut synced = false;
        loop {
            let (request, cached_files) = self.begin_detail(&pr).await?;
            let pending = cached_files.is_none();
            let (remote, files) = match self.account_token(&request.account, request.account_epoch).await
            {
                Ok(token) => (
                    github::detail(&request.account, &token, &pr).await,
                    cached_files.ok_or_else(|| FILES_PENDING.to_owned()),
                ),
                Err(error) => (Err(error.clone()), cached_files.ok_or(error)),
            };
            if !synced
                && remote.as_ref().is_err_and(|error| error == github::REVISION_CHANGED)
                && self.claim_resync(&pr).await
            {
                synced = true;
                let _ = self.refresh_until(None, InboxLoad::Only([pr.node_id.clone()].into())).await;
                // A row that left the inbox meanwhile keeps the inline REVISION_CHANGED error.
                if let Ok(current) = self.pull_request(Some(&pr.id)).await {
                    if !current.same_file_revision(&pr) {
                        pr = current;
                        continue;
                    }
                }
            }
            let mut detail = self.finish_detail(&pr, request, remote, files, false).await?;
            if pending && detail["errors"]["files"] == FILES_PENDING {
                detail["errors"].as_object_mut().map(|errors| errors.remove("files"));
                detail["filesPending"] = json!(true);
            }
            return Ok((detail, Ok(Value::Null), pr));
        }
    }

    /// One forced sync per revision per half minute. GitHub's search can lag a push, so a sync
    /// may leave the row where it was; the UI's reload and a quick Retry then show the error
    /// rather than syncing every account again.
    async fn claim_resync(&self, pr: &PullRequest) -> bool {
        let mut state = self.0.state.lock().await;
        let Some(slot) = state.details.get_mut(&pr.id).filter(|slot| slot.revision.same_file_revision(pr)) else {
            return true;
        };
        if slot.resynced_at.is_some_and(|at| at.elapsed() < Duration::from_secs(30)) {
            return false;
        }
        slot.resynced_at = Some(Instant::now());
        true
    }

    async fn detail_files(&self, payload: &Value) -> Result<Value, String> {
        let pr = self.pull_request(payload["id"].as_str()).await?;
        // Never serve one revision's files for another: the view names the one it shows.
        let wanted = payload["headSha"].as_str().zip(payload["baseRef"].as_str());
        if wanted.is_some_and(|(head, base)| pr.updated_sha != head || pr.base_ref != base) {
            return Err(github::REVISION_CHANGED.into());
        }
        // The UI asks for files alongside the conversation, so answer from this revision's
        // cache without a request when it has them.
        // `onlyMissing` (the request sent alongside the conversation) gets null instead: the
        // detail reply already carries cached files.
        if let Some(files) = self.cached_files(&pr).await {
            return Ok(if payload["onlyMissing"] == true { Value::Null } else { json!(files) });
        }
        let (account, token, epoch) = self.credentials_for(&pr).await?;
        let files = github::files(&account, &token, &pr).await;
        let mut state = self.0.state.lock().await;
        if !state.has_account(&account, epoch) {
            return Err("The GitHub account changed while loading this pull request.".into());
        }
        let current = ensure_file_revision(&state.stored, &pr).is_ok();
        let slot = state
            .details
            .get_mut(&pr.id)
            .filter(|slot| current && slot.revision.same_file_revision(&pr));
        match files {
            Err(error) if error == github::REVISION_CHANGED => {
                if let Some(slot) = slot {
                    slot.revision_rejected = true;
                    slot.data = None;
                    slot.files = None;
                    self.0.storage.remove_revision(&account, &pr);
                }
                Err(error)
            }
            Err(error) => Err(error),
            Ok(files) => {
                if let Some(slot) = slot.filter(|_| accepts_files(&files, &pr)) {
                    slot.revision_rejected = false;
                    self.0.storage.save_files(&account, &pr, &files);
                    slot.files = Some(files.clone());
                }
                Ok(json!(files))
            }
        }
    }

    async fn cached_files(&self, pr: &PullRequest) -> Option<Vec<Value>> {
        let state = self.0.state.lock().await;
        let slot = state
            .details
            .get(&pr.id)
            .filter(|slot| slot.revision.same_file_revision(pr));
        let account = state
            .stored
            .accounts
            .iter()
            .find(|account| account.id == pr.account_id && account.enabled)?;
        self.revision_files(slot, account, pr)
    }

    /// This revision's files from its detail slot or the disk cache, unless GitHub rejected
    /// the revision. `slot` must already belong to `pr`'s revision.
    fn revision_files(
        &self,
        slot: Option<&DetailSlot>,
        account: &Account,
        pr: &PullRequest,
    ) -> Option<Vec<Value>> {
        if slot.is_some_and(|slot| slot.revision_rejected) {
            return None;
        }
        slot.and_then(|slot| slot.files.clone())
            .or_else(|| self.0.storage.load_files(account, pr))
            .filter(|files| accepts_files(files, pr))
    }

    async fn detail_ticket(&self, payload: &Value) -> Result<Value, String> {
        let pr = self.pull_request(payload["id"].as_str()).await?;
        if self.0.demo || !self.0.state.lock().await.linear_configured {
            return Ok(Value::Null);
        }
        match storage::secret(storage::LINEAR) {
            Some(key) => linear::lookup(&key, &pr).await,
            None => Ok(Value::Null),
        }
    }

    async fn finish_detail(
        &self,
        pr: &PullRequest,
        request: DetailRequest,
        remote: Result<Value, String>,
        files: Result<Vec<Value>, String>,
        checked_files: bool,
    ) -> Result<Value, String> {
        let mut state = self.0.state.lock().await;
        if !state.has_account(&request.account, request.account_epoch) {
            return Err("The GitHub account changed while loading this pull request.".into());
        }
        if remote.as_ref().is_ok_and(|detail| detail["state"] == "merged") {
            self.confirm_merged(&mut state, pr);
            return Ok(Value::Null);
        }
        if state.stored.knows_merge(pr) {
            return Ok(Value::Null);
        }
        let current = ensure_file_revision(&state.stored, pr)?;
        let still_current = current.updated == pr.updated
            && current.unresolved_threads == pr.unresolved_threads
            && current.labels == pr.labels
            && current.assignees == pr.assignees;
        let local_assignees = current.assignees.clone();
        let local_labels = json!(current.labels);
        let check_revision = state.check_revision(&pr.id);
        let current_checks =
            (request.check_revision != check_revision || remote.is_err()).then(|| current.clone());
        let slot = state
            .details
            .get_mut(&pr.id)
            .ok_or("The pull request changed while loading.")?;
        let latest = slot.serial == request.serial;
        if remote
            .as_ref()
            .err()
            .is_some_and(|error| error == github::REVISION_CHANGED)
            || files
                .as_ref()
                .err()
                .is_some_and(|error| error == github::REVISION_CHANGED)
        {
            if latest {
                slot.revision_rejected = true;
                slot.data = None;
                slot.files = None;
                self.0.storage.remove_revision(&request.account, pr);
            }
            let mut detail = inbox_detail(pr);
            detail["errors"]["detail"] = json!(github::REVISION_CHANGED);
            detail["errors"]["files"] = json!(github::REVISION_CHANGED);
            return Ok(detail);
        }
        if latest && (remote.is_ok() || checked_files && files.is_ok()) {
            slot.revision_rejected = false;
        }
        let mut detail = match remote {
            Ok(mut detail) => {
                if let Some(current) = &current_checks {
                    apply_check_snapshot(&mut detail, current, check_revision);
                }
                detail["checkRevision"] = json!(check_revision);
                if latest && still_current {
                    slot.data = Some(detail.clone());
                }
                detail
            }
            Err(error) => {
                let mut detail = match &slot.data {
                    Some(detail) => detail.clone(),
                    None if files.is_ok() => inbox_detail(pr),
                    None => return Err(error),
                };
                detail["errors"]["detail"] = json!(error);
                detail
            }
        };
        if !still_current || detail["errors"]["detail"].is_string() {
            detail["labels"] = local_labels;
            if let Some(assignees) = local_assignees {
                detail["assignees"] = json!(assignees);
            }
        }
        if let Some(current) = &current_checks {
            if check_revision > detail["checkRevision"].as_u64().unwrap_or_default()
                || detail["checks"].is_null()
            {
                apply_check_snapshot(&mut detail, current, check_revision);
            }
        }
        match files {
            Ok(files) => {
                if latest && checked_files && accepts_files(&files, pr) {
                    self.0.storage.save_files(&request.account, pr, &files);
                    slot.files = Some(files.clone());
                }
                detail["files"] = json!(files);
            }
            Err(error) => {
                detail["files"] = json!(slot.files);
                detail["errors"]["files"] = json!(error);
            }
        }
        Ok(detail)
    }

    async fn credentials(&self, pr: &PullRequest) -> Result<(Account, String), String> {
        let (account, token, _) = self.credentials_for(pr).await?;
        Ok((account, token))
    }

    async fn credentials_for(&self, pr: &PullRequest) -> Result<(Account, String, u64), String> {
        let (account, epoch) = {
            let state = self.0.state.lock().await;
            let account = state
                .stored
                .accounts
                .iter()
                .find(|account| account.id == pr.account_id && account.enabled)
                .cloned()
                .ok_or("The GitHub account is disabled or unavailable.")?;
            let epoch = state.account_epoch(&account.id);
            (account, epoch)
        };
        let token = self.account_token(&account, epoch).await?;
        Ok((account, token, epoch))
    }

    async fn account_token(&self, account: &Account, epoch: u64) -> Result<String, String> {
        self.optional_account_token(account, epoch).await?
            .ok_or_else(|| "Reconnect this GitHub account in Settings.".into())
    }

    async fn optional_account_token(
        &self,
        account: &Account,
        epoch: u64,
    ) -> Result<Option<String>, String> {
        let token = self.0.github_credentials.token(account).await?;
        if !self.0.state.lock().await.has_account(account, epoch) {
            return Err("The GitHub account changed while loading its credentials.".into());
        }
        Ok(token)
    }

    async fn toggle_bookmark(&self, payload: &Value) -> Result<Value, String> {
        let pr = self.pull_request(payload["id"].as_str()).await?;
        let path = field(payload, "path")?;
        let mut state = self.0.state.lock().await;
        let mut candidate = state.stored.clone();
        let paths = candidate.bookmarks.entry(pr.id).or_default();
        let bookmarked = if paths.contains(path) {
            paths.remove(path);
            false
        } else {
            paths.insert(path.to_owned());
            true
        };
        self.commit(&mut state, candidate)?;
        Ok(json!(bookmarked))
    }

    async fn mute(&self, action: &str, payload: &Value) -> Result<Value, String> {
        let pr = self.pull_request(payload["id"].as_str()).await?;
        let repo = action == "muteRepo";
        let muted = if repo { pr.repo } else { pr.author };
        let key = muted.to_lowercase();
        let mut state = self.0.state.lock().await;
        let mut candidate = state.stored.clone();
        let list = if repo {
            &mut candidate.preferences.muted_repos
        } else {
            &mut candidate.preferences.muted_authors
        };
        if !list.iter().any(|item| item.to_lowercase() == key) {
            list.push(key.clone());
            self.commit(&mut state, candidate)?;
            show(
                &mut state,
                format!("Muted {muted}"),
                Some(Undo::Mute(key, repo)),
            );
            self.publish_home_snapshot(&state);
        }
        Ok(json!(true))
    }

    /// `shown` is the toast id the UI displayed. A newer toast may have replaced it since,
    /// and Undo must not act on one the user never saw.
    async fn undo(&self, shown: Option<&str>) -> Result<Value, String> {
        let mut state = self.0.state.lock().await;
        if shown.is_some_and(|id| state.toast.as_ref().is_none_or(|toast| toast.id != id)) {
            return Ok(json!(false));
        }
        let undo = state
            .toast
            .take()
            .filter(|toast| toast.expires > tokio::time::Instant::now())
            .and_then(|toast| toast.undo);
        match undo {
            Some(Undo::Approval(id)) => {
                if state.held.remove(&id).is_some() {
                    resolve_approval(&mut state, &id, "cancelled");
                    show(
                        &mut state,
                        "Approval cancelled — nothing was sent".into(),
                        None,
                    );
                }
            }
            Some(Undo::Mute(value, repo)) => {
                let mut candidate = state.stored.clone();
                let list = if repo {
                    &mut candidate.preferences.muted_repos
                } else {
                    &mut candidate.preferences.muted_authors
                };
                list.retain(|item| item != &value);
                self.commit(&mut state, candidate)?;
                show(&mut state, format!("Unmuted {value}"), None);
                self.publish_home_snapshot(&state);
            }
            None => {}
        }
        Ok(json!(true))
    }

    async fn write(&self, mut payload: Value) -> Result<Value, String> {
        let pr = self.pull_request(payload["id"].as_str()).await?;
        let mut kind = field(&payload, "kind")?.to_owned();
        let event = payload["event"].as_str().unwrap_or_default();
        if kind == "requestChanges"
            || (kind == "review"
                && (event.eq_ignore_ascii_case("REQUEST_CHANGES")
                    || event.eq_ignore_ascii_case("REQUESTCHANGES")))
        {
            let has_threads = payload["threads"]
                .as_array()
                .or_else(|| payload["comments"].as_array())
                .is_some_and(|threads| !threads.is_empty());
            github::require_change_content(
                payload["body"].as_str().unwrap_or_default(),
                has_threads,
            )?;
            kind = "review".into();
            payload["kind"] = json!("review");
            payload["event"] = json!("REQUEST_CHANGES");
        }
        let approving = kind == "approve"
            || (kind == "review"
                && payload["event"]
                    .as_str()
                    .is_some_and(|event| event.eq_ignore_ascii_case("approve")));
        if approving {
            if pr.mine || pr.draft || pr.state != "open" {
                return Err("This pull request cannot be approved.".into());
            }
            if payload["head"]
                .as_str()
                .is_some_and(|head| head != pr.updated_sha)
            {
                return Err("The pull request changed. Reload it before approving.".into());
            }
            payload["kind"] = json!("review");
            payload["event"] = json!("APPROVE");
            let id = uuid::Uuid::new_v4().to_string();
            let warning = if pr.checks == "failure" {
                " — checks are failing"
            } else {
                ""
            };
            let repo = pr.repo.rsplit('/').next().unwrap_or(&pr.repo);
            let summary = format!("Approving {repo} #{}{warning}", pr.number);
            let deadline = {
                let mut state = self.0.state.lock().await;
                if state.sending_approvals.contains(&pr.id)
                    || state.held.values().any(|approval| approval.id == pr.id)
                {
                    return Err("An approval is already queued for this pull request.".into());
                }
                state.approval_waiters.insert(id.clone(), Vec::new());
                state.held.insert(
                    id.clone(),
                    Approval {
                        id: pr.id,
                        head: pr.updated_sha,
                        fields: payload,
                    },
                );
                show(&mut state, summary, Some(Undo::Approval(id.clone())))
            };
            let engine = self.clone();
            let hold = id.clone();
            tokio::spawn(async move {
                tokio::time::sleep_until(deadline).await;
                engine.send_approval(&hold).await;
            });
            return Ok(json!({"queued":true,"approval":id}));
        }
        self.perform_write(pr, &kind, payload).await
    }

    /// Resolves when the held approval `hold` is sent, cancelled or fails, so the UI keeps the
    /// review draft until then. An unknown hold reports "unknown".
    async fn await_approval(&self, hold: Option<&str>) -> Result<Value, String> {
        let hold = hold.ok_or("Missing approval.")?;
        let outcome = {
            let mut state = self.0.state.lock().await;
            if let Some(outcome) = state.approval_outcomes.get(hold) {
                return Ok(json!(outcome));
            }
            let Some(waiters) = state.approval_waiters.get_mut(hold) else {
                return Ok(json!("unknown"));
            };
            let (sender, receiver) = tokio::sync::oneshot::channel();
            waiters.push(sender);
            receiver
        };
        Ok(json!(outcome.await.unwrap_or("unknown")))
    }

    async fn send_approval(&self, id: &str) {
        let _guard = self.0.write_gate.lock().await;
        let approval = {
            let mut state = self.0.state.lock().await;
            let Some(approval) = state.held.remove(id) else {
                return;
            };
            state.sending_approvals.insert(approval.id.clone());
            approval
        };
        let result = match self.pull_request(Some(&approval.id)).await {
            Ok(pr) if pr.updated_sha == approval.head => {
                self.perform_write_unlocked(pr, "review", approval.fields)
                    .await
            }
            Ok(_) => Err("The pull request changed before your approval was sent.".into()),
            Err(error) => Err(error),
        };
        let mut state = self.0.state.lock().await;
        state.sending_approvals.remove(&approval.id);
        resolve_approval(&mut state, id, if result.is_ok() { "sent" } else { "failed" });
        if let Err(error) = result {
            show(&mut state, error, None);
        }
    }

    pub async fn flush(&self) {
        let keys: Vec<_> = self.0.state.lock().await.held.keys().cloned().collect();
        for id in keys {
            self.send_approval(&id).await;
        }
        let _in_flight = self.0.write_gate.lock().await;
        // Syncs that changed nothing skipped their save, so the file can hold an older sync time.
        let _ = self.0.storage.save(&self.0.state.lock().await.stored);
    }

    async fn perform_write(
        &self,
        pr: PullRequest,
        kind: &str,
        payload: Value,
    ) -> Result<Value, String> {
        if matches!(kind, "searchReviewers" | "searchAssignees") {
            return self.perform_write_unlocked(pr, kind, payload).await;
        }
        let _guard = self.0.write_gate.lock().await;
        self.perform_write_unlocked(pr, kind, payload).await
    }

    async fn perform_write_unlocked(
        &self,
        pr: PullRequest,
        kind: &str,
        payload: Value,
    ) -> Result<Value, String> {
        let pr = if kind == "merge" {
            let current = self.pull_request(Some(&pr.id)).await?;
            if payload["head"]
                .as_str()
                .is_some_and(|head| head != current.updated_sha)
                || payload["base"]
                    .as_str()
                    .is_some_and(|base| base != current.base_ref)
            {
                return Err("The pull request changed. Reload it before merging.".into());
            }
            if let Some(outcome) = current.merge_request.as_ref().filter(|r| r.active()) {
                return Ok(json!(outcome));
            }
            if self.0.demo {
                triage::check_merge(&current, &payload)?;
            }
            current
        } else if matches!(kind, "review" | "inlineComment" | "conversationPage" | "checkDiagnostics"
            | "rerunVerifiedJob" | "queueDetail" | "mergeLaterOptions" | "updateBranch" | "autoMerge") {
            let current = self.pull_request(Some(&pr.id)).await?;
            if !current.same_file_revision(&pr)
                || payload["head"]
                    .as_str()
                    .is_some_and(|head| head != current.updated_sha)
                || payload["base"]
                    .as_str()
                    .is_some_and(|base| base != current.base_ref)
            {
                return Err(github::REVISION_CHANGED.into());
            }
            current
        } else {
            pr
        };
        let read = matches!(
            kind,
            "checkLog"
                | "labelChoices"
                | "fileContents"
                | "searchReviewers"
                | "searchAssignees"
                | "searchUsers"
                | "basePaths"
                | "reviewChanges"
                | "commitFiles"
                | "conversationPage"
                | "checkDiagnostics"
                | "queueDetail"
                | "mergeLaterOptions"
        );
        let can_move_inbox_selection = matches!(
            kind,
            "review"
                | "comment"
                | "reply"
                | "resolve"
                | "resolveThread"
                | "unresolve"
                | "unresolveThread"
                | "merge"
                | "close"
                | "requestReview"
                | "setAssignee"
                | "draft"
                | "ready"
        );
        let linear_action = match kind {
            "updateLinear" | "linearUpdate" => Some("update"),
            "linearComment" | "commentLinear" => Some("comment"),
            _ => kind.strip_prefix("linear:"),
        };
        if self.0.demo {
            let mut state = self.0.state.lock().await;
            if let Some(name) = linear_action {
                if pr.number != 101 {
                    return Err("No linked Linear issue.".into());
                }
                return demo::linear_action(
                    state.demo_issue.as_mut().ok_or("No demo Linear issue.")?,
                    name,
                    &payload,
                );
            }
            if matches!(kind, "labelChoices" | "setLabel" | "createAndApplyLabel") {
                let State {
                    stored,
                    demo_labels,
                    demo_comments,
                    ..
                } = &mut *state;
                let target = stored
                    .pull_requests
                    .iter_mut()
                    .find(|target| target.id == pr.id)
                    .ok_or("Pull request unavailable.")?;
                let labels = demo_labels
                    .get_mut(&target.repo)
                    .ok_or("Repository unavailable.")?;
                let choices = demo::label_action(
                    target,
                    labels,
                    demo_comments.entry(pr.id).or_default(),
                    kind,
                    &payload,
                )?;
                if !read {
                    reconcile(&mut state);
                }
                return Ok(choices);
            }
            if can_move_inbox_selection {
                record_recent_write(&mut state, &pr.id);
            }
            let mut conversation = state.demo_comments.remove(&pr.id).unwrap_or_default();
            let target = state
                .stored
                .pull_requests
                .iter_mut()
                .find(|target| target.id == pr.id)
                .ok_or("Pull request unavailable.")?;
            let result = if kind == "requestReview" {
                demo::request_review(target, &mut conversation, &payload)
            } else if kind == "setAssignee" {
                demo::set_assignee(target, &mut conversation, &payload)
            } else {
                Ok(demo::write(target, &mut conversation, kind, &payload))
            };
            state.demo_comments.insert(pr.id.clone(), conversation);
            let value = result?;
            if !read {
                if matches!(kind, "close" | "merge") {
                    state.stored.pull_requests.retain(|item| item.id != pr.id);
                }
                reconcile(&mut state);
                show(&mut state, success(kind, &payload).into(), None);
            }
            self.review_feedback(kind);
            return Ok(value);
        }
        if let Some(name) = linear_action {
            let token =
                storage::secret(storage::LINEAR).ok_or("Connect Linear in Settings first.")?;
            let id = payload["ticketId"]
                .as_str()
                .or_else(|| payload["issueId"].as_str())
                .ok_or("Choose a Linear ticket first.")?;
            return linear::action(&token, id, name, payload.clone()).await;
        }
        let commit_key = if kind == "commitFiles" {
            payload["sha"]
                .as_str()
                .filter(|sha| sha.len() == 40 && sha.bytes().all(|byte| byte.is_ascii_hexdigit()))
                .map(|sha| (pr.account_id.clone(), sha.to_ascii_lowercase()))
        } else {
            None
        };
        if let Some(key) = &commit_key {
            let state = self.0.state.lock().await;
            if state
                .stored
                .accounts
                .iter()
                .any(|account| account.id == pr.account_id && account.enabled)
            {
                if let Some(files) = state.commit_files.get(key) {
                    return Ok(files.clone());
                }
            }
        }
        let (account, token, account_epoch) = self.credentials_for(&pr).await?;
        if can_move_inbox_selection {
            let mut state = self.0.state.lock().await;
            record_recent_write(&mut state, &pr.id);
        }
        if kind == "merge" {
            let merge = github::prepare_merge(&account, &token, &pr, &payload).await?;
            let attempt_id = {
                // Save before sending so a crash or lost response cannot trigger a second submission.
                let mut state = self.0.state.lock().await;
                if state.stored.knows_merge(&pr) {
                    return Ok(json!(MergeOutcome::Merged));
                }
                let mut candidate = state.stored.clone();
                let affected = payload["stack"]["pulls"].as_array().map_or_else(
                    || vec![pr.number],
                    |pulls| {
                        pulls
                            .iter()
                            .filter_map(|p| p["number"].as_u64()?.try_into().ok())
                            .collect()
                    },
                );
                let attempt = MergeAttempt {
                    attempt_id: uuid::Uuid::new_v4().to_string(),
                    host: account.host.clone(),
                    account_id: pr.account_id.clone(),
                    repo: pr.repo.clone(),
                    number: pr.number,
                    node_id: pr.node_id.clone(),
                    head: pr.updated_sha.clone(),
                    outcome: MergeOutcome::Unknown,
                    affected,
                };
                if let Some(other) = candidate
                    .merge_requests
                    .values()
                    .find(|other| other.overlaps(&attempt))
                {
                    return Err(format!(
                        "A merge request for #{} already includes one of these pull requests.",
                        other.number
                    ));
                }
                let attempt_id = attempt.attempt_id.clone();
                candidate.merge_requests.insert(pr.id.clone(), attempt);
                self.commit(&mut state, candidate)?;
                attempt_id
            };
            let outcome = merge.submit().await;
            let mut state = self.0.state.lock().await;
            if state.stored.knows_merge(&pr) {
                return Ok(json!(MergeOutcome::Merged));
            }
            if !state
                .stored
                .merge_requests
                .get(&pr.id)
                .is_some_and(|attempt| attempt.attempt_id == attempt_id)
            {
                return Ok(json!(outcome));
            }
            if outcome == MergeOutcome::Merged {
                state.stored.remember_merge(&pr);
            }
            apply_merge_outcome(&mut state, &pr.id, outcome.clone());
            self.0.storage.save(&state.stored)?;
            self.publish_home_snapshot(&state);
            drop(state);
            if matches!(outcome, MergeOutcome::Merged | MergeOutcome::Enqueued | MergeOutcome::Pending { .. }) {
                self.review_feedback(kind);
            }
            self.queue_action_refresh(&pr);
            return Ok(json!(outcome));
        }
        let result = match kind {
            "checkDiagnostics" => github::check_diagnostics(&account, &token, &pr, &payload).await,
            "rerunVerifiedJob" => github::rerun_verified_job(&account, &token, &pr, &payload).await,
            "queueDetail" => github::queue_detail(&account, &token, &pr).await,
            "mergeLaterOptions" => github::merge_later_options(&account, &token, &pr).await,
            "updateBranch" | "autoMerge" => github::merge_later_action(&account, &token, &pr, kind, &payload).await,
            _ => github::action(&account, &token, &pr, kind, payload.clone()).await,
        }?;
        if matches!(kind, "checkDiagnostics" | "conversationPage" | "queueDetail" | "mergeLaterOptions") {
            let state = self.0.state.lock().await;
            if !state.has_account(&account, account_epoch) {
                return Err("The GitHub account changed while loading this pull request.".into());
            }
            ensure_file_revision(&state.stored, &pr)?;
        }
        if let Some(key) = commit_key {
            if result.as_array().is_some_and(|files| !files.is_empty()) {
                let mut state = self.0.state.lock().await;
                if state.commit_files.len() >= COMMIT_FILES_CAP {
                    state.commit_files.clear();
                }
                state.commit_files.insert(key, result.clone());
            }
        }
        if matches!(kind, "labelChoices" | "setLabel" | "createAndApplyLabel") {
            let choices = result.as_array().ok_or("Expected updated label choices.")?;
            let labels = choices
                .iter()
                .filter(|choice| choice["applied"] == true)
                .map(|choice| {
                    serde_json::from_value(choice.clone()).map_err(|error| error.to_string())
                })
                .collect::<Result<Vec<Label>, _>>()?;
            let mut state = self.0.state.lock().await;
            if state.syncing {
                state
                    .labels_changed_during_sync
                    .insert(pr.id.clone(), labels.clone());
            }
            if let Some(row) = state
                .stored
                .pull_requests
                .iter_mut()
                .find(|item| item.id == pr.id)
            {
                if row.labels != labels {
                    row.labels = labels;
                    reconcile(&mut state);
                    if let Err(error) = self.0.storage.save(&state.stored) {
                        state.error = Some(error);
                    }
                    self.publish_home_snapshot(&state);
                }
            }
            return Ok(result);
        }
        if kind == "setAssignee" {
            let assignees: Vec<Assignee> =
                serde_json::from_value(result.clone()).map_err(|error| error.to_string())?;
            let mut state = self.0.state.lock().await;
            if state.syncing {
                state
                    .assignees_changed_during_sync
                    .insert(pr.id.clone(), assignees.clone());
            }
            if let Some(row) = state
                .stored
                .pull_requests
                .iter_mut()
                .find(|item| item.id == pr.id)
            {
                if row.assignees.as_ref() != Some(&assignees) {
                    set_pr_assignees(row, assignees);
                    reconcile(&mut state);
                    if let Err(error) = self.0.storage.save(&state.stored) {
                        state.error = Some(error);
                    }
                    self.publish_home_snapshot(&state);
                }
            }
            let message = success(kind, &payload).to_owned();
            show(&mut state, message, None);
            drop(state);
            self.review_feedback(kind);
            self.queue_action_refresh(&pr);
            return Ok(result);
        }
        if !read {
            let mut state = self.0.state.lock().await;
            let mut candidate = state.stored.clone();
            let removed = kind == "close";
            if removed {
                candidate
                    .suppressed
                    .insert(pr.id.clone(), now() + SEARCH_INDEX_GRACE);
                candidate.pull_requests.retain(|item| item.id != pr.id);
            }
            let event = payload["event"].as_str().unwrap_or_default();
            let reviewed = kind == "review" && matches!(event, "APPROVE" | "REQUEST_CHANGES");
            if reviewed {
                candidate.reviewed.insert(
                    pr.id.clone(),
                    ReviewMark::Recent {
                        head: pr.updated_sha.clone(),
                        until: now() + SEARCH_INDEX_GRACE,
                    },
                );
                if let Some(item) = candidate
                    .pull_requests
                    .iter_mut()
                    .find(|item| item.id == pr.id && item.updated_sha == pr.updated_sha)
                {
                    item.finish_review(event == "APPROVE");
                }
            }
            let result = self.commit(&mut state, candidate);
            let message = match result {
                Ok(()) => {
                    if removed || reviewed {
                        self.publish_home_snapshot(&state);
                    }
                    success(kind, &payload).to_owned()
                }
                Err(error) => format!("{} · {error}", success(kind, &payload)),
            };
            show(&mut state, message, None);
            drop(state);
            // A reply changes nothing the inbox shows. Everything else here can move counts,
            // activity, mergeability or triage order.
            if kind != "reply" {
                self.queue_action_refresh(&pr);
            }
        }
        self.review_feedback(kind);
        Ok(result)
    }

    fn review_feedback(&self, kind: &str) {
        if self.0.app.is_some()
            && matches!(
                kind,
                "review"
                    | "requestChanges"
                    | "comment"
                    | "inlineComment"
                    | "reply"
                    | "resolve"
                    | "resolveThread"
                    | "unresolve"
                    | "unresolveThread"
                    | "requestReview"
                    | "setAssignee"
                    | "merge"
                    | "close"
                    | "ready"
                    | "draft"
            )
        {
            platform::review_feedback();
        }
    }

    fn publish_account_configuration(&self, state: &State) {
        if !self.0.demo && self.0.app.is_some() {
            platform::configure_background_refresh(
                state.stored.accounts.iter().any(|account| account.enabled),
            );
        }
    }

    async fn publish_home_count(&self) {
        let state = self.0.state.lock().await;
        self.publish_home_snapshot(&state);
    }

    fn publish_home_snapshot(&self, state: &State) {
        if self.0.demo {
            return;
        }
        if let Some(app) = self.0.app.as_ref() {
            platform::publish_widget(app, &widget_snapshot(state));
        }
    }

    fn confirm_merged(&self, state: &mut State, pr: &PullRequest) {
        state.stored.remember_merge(pr);
        reconcile(state);
        if let Err(error) = self.0.storage.save(&state.stored) {
            state.error = Some(error);
        }
        self.publish_home_snapshot(state);
        if self.0.app.is_some() {
            self.queue_action_refresh(pr);
        }
    }

    async fn publish_tray(&self) {
        #[cfg(target_os = "macos")]
        {
            let (tray, selection) = {
                let state = self.0.state.lock().await;
                let rows = triage::rank(
                    &state.stored.pull_requests,
                    &state.stored.preferences,
                    &state.stored.accounts,
                    now(),
                );
                (tray_snapshot(&rows, &state), state.selected.is_some())
            };
            if let Some(app) = self.0.app.as_ref() {
                platform::publish_tray(app, tray, selection);
            }
        }
    }

    fn queue_mergeability_refresh(&self) {
        let core = Arc::downgrade(&self.0);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(2)).await;
            if let Some(core) = core.upgrade() {
                // The probe reads merge status, so only the rows GitHub has worked out reload.
                let _ = Engine(core).refresh_polled().await;
            }
        });
    }

    /// Reloads the pull request an action changed. Actions close together share one refresh:
    /// each runs every search, and GitHub limits query time per minute.
    fn queue_action_refresh(&self, pr: &PullRequest) {
        {
            let mut touched = self.0.touched.lock().unwrap();
            let scheduled = !touched.is_empty();
            touched.insert(pr.node_id.clone());
            if scheduled {
                return;
            }
        }
        let engine = self.clone();
        tauri::async_runtime::spawn(async move {
            let last = *engine.0.touched_from.lock().unwrap();
            if let Some(last) = last {
                tokio::time::sleep_until(last + ACTION_REFRESH_GAP).await;
            }
            *engine.0.touched_from.lock().unwrap() = Some(tokio::time::Instant::now());
            let touched = std::mem::take(&mut *engine.0.touched.lock().unwrap());
            let _ = engine.refresh_until(None, InboxLoad::Only(touched)).await;
        });
    }

    fn queue_poll(&self) {
        let engine = self.clone();
        tauri::async_runtime::spawn(async move {
            let _ = engine.refresh_polled().await;
        });
    }

    fn queue_refresh(&self) {
        let engine = self.clone();
        tauri::async_runtime::spawn(async move {
            let _ = engine.refresh().await;
        });
    }

    fn commit(&self, state: &mut State, candidate: Stored) -> Result<(), String> {
        self.0.storage.save(&candidate)?;
        state.stored = candidate;
        reconcile(state);
        Ok(())
    }

    fn real_mode(&self) -> Result<(), String> {
        if self.0.demo {
            Err("Account credentials are unavailable in demo mode.".into())
        } else {
            self.0.storage.ensure_writable()
        }
    }
}

fn field<'a>(payload: &'a Value, name: &str) -> Result<&'a str, String> {
    payload[name]
        .as_str()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| format!("{name} is required."))
}

/// A hash of the value's JSON, taken without building the text.
fn stamp(value: &Value) -> String {
    struct Feed(std::hash::DefaultHasher);
    impl std::io::Write for Feed {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            std::hash::Hasher::write(&mut self.0, bytes);
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut feed = Feed(std::hash::DefaultHasher::new());
    let _ = serde_json::to_writer(&mut feed, value);
    format!("{:x}", std::hash::Hasher::finish(&feed.0))
}

async fn refresh_expired(expires: &mut Option<oneshot::Receiver<()>>) {
    if let Some(expires) = expires {
        let _ = expires.await;
    } else {
        std::future::pending().await
    }
}

pub(crate) fn account_host(host: &str) -> Result<String, String> {
    let host = host.trim();
    let value = if host.contains("://") {
        host.to_owned()
    } else {
        format!("https://{host}")
    };
    let parsed = Url::parse(&value).map_err(|_| "Enter a valid GitHub host.")?;
    if parsed.scheme() != "https"
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || parsed.path() != "/"
    {
        return Err("Enter an HTTPS GitHub host without a path or credentials.".into());
    }
    Ok(parsed.origin().ascii_serialization())
}

fn resolve_approval(state: &mut State, hold: &str, outcome: &'static str) {
    state.approval_outcomes.insert(hold.to_string(), outcome);
    for waiter in state.approval_waiters.remove(hold).unwrap_or_default() {
        let _ = waiter.send(outcome);
    }
}

fn show(state: &mut State, text: String, undo: Option<Undo>) -> tokio::time::Instant {
    let expires = tokio::time::Instant::now()
        + if undo.is_some() {
            HOLD
        } else {
            Duration::from_secs(4)
        };
    state.toast = Some(Toast {
        id: uuid::Uuid::new_v4().to_string(),
        text,
        undo,
        expires,
        active_merge: None,
    });
    expires
}

fn designate(state: &mut State, id: Option<String>) {
    state.select(id);
    reconcile(state);
}

fn record_recent_write(state: &mut State, id: &str) {
    let when = now();
    state.recent_writes.retain(|_, until| *until > when);
    state.recent_writes.insert(id.to_owned(), when + 120);
}

fn ensure_file_revision<'a>(
    stored: &'a Stored,
    pr: &PullRequest,
) -> Result<&'a PullRequest, String> {
    stored
        .pull_requests
        .iter()
        .find(|current| current.same_file_revision(pr))
        .ok_or_else(|| {
            "The pull request changed while loading. Reopen it to see the current revision.".into()
        })
}

/// How long the checks watch waits before asking about the selected PR again. A check rarely
/// finishes early, so the wait is half the time left until the soonest running check reaches
/// its usual duration: long at first, every 15 s near the end. The usual duration comes from
/// finished runs of the same check name in the same repository, already in the inbox.
fn next_checks_wait(rows: &[PullRequest], id: &str, now: i64) -> Duration {
    const NEAR: i64 = 15;
    const FAR: i64 = 120;
    const UNKNOWN: i64 = 45;
    let Some(selected) = rows.iter().find(|pr| pr.id == id) else {
        return Duration::from_secs(NEAR as u64);
    };
    let at = |run: &Value, key: &str| run[key].is_string().then(|| github::time(&run[key]));
    let mut usual = HashMap::<&str, i64>::new();
    for run in rows
        .iter()
        .filter(|pr| pr.repo == selected.repo)
        .flat_map(|pr| &pr.check_runs)
    {
        if let (Some(name), Some(started), Some(completed)) =
            (run["name"].as_str(), at(run, "startedAt"), at(run, "completedAt"))
        {
            if completed > started && run["state"] != "pending" {
                let longest = usual.entry(name).or_default();
                *longest = (*longest).max(completed - started);
            }
        }
    }
    let running = selected
        .check_runs
        .iter()
        .filter(|run| run["completedAt"].is_null() || run["state"] == "pending");
    let wait = running
        .map(|run| {
            match (run["name"].as_str().and_then(|name| usual.get(name)), at(run, "startedAt")) {
                (Some(usual), Some(started)) => ((started + usual - now) / 2).clamp(NEAR, FAR),
                _ => UNKNOWN,
            }
        })
        .min()
        .unwrap_or(NEAR);
    Duration::from_secs(wait as u64)
}

fn poll_interval(
    prefs: &Preferences,
    inactive_for: Duration,
    failures: u32,
    low_budget: bool,
) -> u64 {
    let idle = inactive_for > Duration::from_secs(300);
    let base = if idle {
        prefs
            .poll_interval_seconds
            .max(prefs.idle_poll_interval_seconds)
    } else {
        prefs.poll_interval_seconds
    };
    let rate_multiplier = if low_budget { 4 } else { 1 };
    base.saturating_mul(rate_multiplier << failures.min(3))
        .clamp(5, 1800)
}

fn drop_redundant_follows(prs: &mut Vec<PullRequest>) {
    // Several accounts can follow the same PR. An involved copy takes precedence;
    // otherwise the lowest account ID supplies a stable identity across refreshes.
    let mut owners = HashMap::<String, Option<String>>::new();
    for pr in prs.iter().filter(|pr| !pr.url.is_empty()) {
        let current = owners
            .entry(pr.url.clone())
            .or_insert_with(|| Some(pr.account_id.clone()));
        if !pr.followed {
            *current = None;
        } else if let Some(account) = current {
            if pr.account_id < *account {
                *account = pr.account_id.clone();
            }
        }
    }
    prs.retain(|pr| {
        !pr.followed || pr.url.is_empty() || owners[&pr.url].as_ref() == Some(&pr.account_id)
    });
}

fn accepts_files(files: &[Value], pr: &PullRequest) -> bool {
    (!files.is_empty() || pr.changed_files == 0)
        && files
            .iter()
            .all(|file| file["path"].as_str().is_some_and(|path| !path.is_empty()))
}

fn apply_check_snapshot(detail: &mut Value, pr: &PullRequest, revision: u64) {
    detail["checks"] = json!(pr.check_runs);
    detail["checkCount"] = json!(pr.check_count);
    detail["checkRollup"] = json!(triage::check_rollup(pr));
    detail["checksUnfinished"] = json!(pr.checks_unfinished);
    detail["checkRevision"] = json!(revision);
    detail["state"] = json!(pr.state);
    if let Some(errors) = detail.get_mut("errors").and_then(Value::as_object_mut) {
        errors.remove("checks");
    }
}

/// Not an error: `live_detail` uses it for "files come from `detailFiles`".
const FILES_PENDING: &str = "files pending";

fn inbox_detail(pr: &PullRequest) -> Value {
    json!({
        "body": pr.body, "author": pr.author, "authorAvatar": pr.author_avatar_url,
        "state": pr.state, "draft": pr.draft, "canUpdate": false, "number": pr.number,
        "additions": pr.additions, "deletions": pr.deletions, "baseRef": pr.base_ref,
        "headRef": pr.head_ref, "reviewDecision": pr.review_decision,
        "mergeable": false, "labels": pr.labels, "errors": {}
    })
}

/// Pull requests whose changed paths a rule or a `path:` search needs, by account.
fn paths_wanted(state: &State, epoch: i64) -> Vec<(Account, u64, Vec<PullRequest>)> {
    let rules = &state.stored.preferences.path_rules;
    let accounts = state.stored.accounts.iter().filter(|account| {
        account.enabled && !state.fetches.get(&account.id).is_some_and(|status| status.paused(epoch))
    });
    accounts
        .map(|account| {
            let pulls = state.stored.pull_requests.iter().filter(|pr| {
                pr.account_id == account.id
                    && pr.changed_paths.is_none()
                    && !pr.node_id.is_empty()
                    && (state.path_search || rules.iter().any(|rule| path_rules::covers(rule, &pr.repo)))
            });
            (account.clone(), state.account_epoch(&account.id), pulls.cloned().collect::<Vec<_>>())
        })
        .filter(|(_, _, pulls)| !pulls.is_empty())
        .collect()
}

fn apply_merge_outcome(state: &mut State, id: &str, outcome: MergeOutcome) {
    let number = state
        .stored
        .merge_requests
        .get(id)
        .map(|attempt| attempt.number);
    if outcome == MergeOutcome::Merged {
        record_recent_write(state, id);
        if let Some(pr) = state
            .stored
            .pull_requests
            .iter()
            .find(|pr| pr.id == id)
            .cloned()
        {
            state.stored.remember_merge(&pr);
        }
        if let Some(attempt) = state.stored.merge_requests.remove(id) {
            if !attempt.node_id.is_empty() {
                state
                    .stored
                    .merged_pulls
                    .insert((attempt.host.to_ascii_lowercase(), attempt.node_id));
            }
        }
    } else if let Some(request) = state.stored.merge_requests.get_mut(id) {
        if matches!(outcome, MergeOutcome::Existing { .. }) {
            request.affected = vec![request.number];
        }
        request.outcome = outcome.clone();
    }
    state.mark_checks_changed(id.to_string());
    let message = match number {
        Some(number) => format!("#{number} · {}", outcome.message()),
        None => outcome.message(),
    };
    show(state, message, None);
    if let Some(toast) = state.toast.as_mut().filter(|_| outcome.active()) {
        toast.active_merge = Some(id.to_owned());
    }
    reconcile(state);
}

fn reconcile(state: &mut State) {
    state.stored.apply_merge_requests();
    if state
        .toast
        .as_ref()
        .and_then(|toast| toast.active_merge.as_ref())
        .is_some_and(|id| !state.stored.merge_requests.contains_key(id))
    {
        state.toast = None;
    }
    if state.open_pr.as_ref().is_some_and(|id| {
        !state.stored.pull_requests.iter().any(|pr| &pr.id == id)
    }) {
        state.open_pr = None;
    }
    state
        .details
        .retain(|_, slot| ensure_file_revision(&state.stored, &slot.revision).is_ok());
    state
        .check_revisions
        .retain(|id, _| state.stored.pull_requests.iter().any(|pr| pr.id == *id));
    let Some(id) = state.selected.as_deref() else {
        return;
    };
    if let Some(row) = triage::rank(
        &state.stored.pull_requests,
        &state.stored.preferences,
        &state.stored.accounts,
        now(),
    )
    .into_iter()
    .find(|row| row.pr.id == id)
    {
        state.selected_bucket = row.bucket.into();
    } else {
        state.select(None);
    }
}

pub(crate) const URL_SCHEME: &str = "mergeright";

pub(crate) fn is_merge_right_link(link: &Url) -> bool {
    link.scheme() == URL_SCHEME
        && match link.host_str() {
            Some("pr") => true,
            // Windows ShellExecute adds a slash to links with an empty path.
            Some("open") => matches!(link.path(), "" | "/"),
            _ => false,
        }
}

fn legacy_pr_target(link: &Url, accounts: &[Account]) -> Option<(String, String)> {
    let path = link.path().strip_prefix('/')?;
    let decoded = percent_encoding::percent_decode_str(path)
        .decode_utf8()
        .ok()?;
    let (account_ref, node_id) = decoded.split_once('#')?;
    let (host, login) = account_ref.strip_prefix("github|")?.split_once('|')?;
    if host.is_empty() || login.is_empty() || node_id.is_empty() {
        return None;
    }

    // The link's account identifier omits the port. Refuse to guess between accounts.
    let mut matching = accounts.iter().filter(|account| {
        account.login.eq_ignore_ascii_case(login)
            && Url::parse(&account.host).is_ok_and(|url| match url.host() {
                Some(url::Host::Domain(name)) => name.eq_ignore_ascii_case(host),
                Some(url::Host::Ipv4(address)) => host.parse().ok() == Some(address),
                Some(url::Host::Ipv6(address)) => host.parse().ok() == Some(address),
                None => false,
            })
    });
    let account = matching.next()?;
    if !account.enabled || matching.next().is_some() {
        return None;
    }
    Some((account.id.clone(), node_id.to_owned()))
}

fn external_link_target(link: &Url) -> Option<Url> {
    // A literal plus sign in the query is a plus, not a space.
    let query = link.query()?.replace('+', "%2B");
    url::form_urlencoded::parse(query.as_bytes())
        .find(|(key, _)| key == "url")
        .and_then(|(_, value)| Url::parse(&value).ok())
        .filter(|url| url.scheme() == "https")
}

#[cfg(any(
    target_os = "android",
    target_os = "linux",
    target_os = "windows",
    test
))]
fn is_supported_link_target(url: &Url) -> bool {
    if url.host_str() == Some("linear.app") {
        return linear::url_issue_ref(url).is_some();
    }
    if url.port().is_some() || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let Some(segments) = url.path_segments() else {
        return false;
    };
    let mut segments: Vec<_> = segments.collect();
    if segments.last() == Some(&"") {
        segments.pop();
    }
    let numeric = |part: &str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
    match (url.host_str(), segments.as_slice()) {
        (Some("github.com"), [owner, repo, "pull", number]) => {
            !owner.is_empty()
                && owner
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                && !repo.is_empty()
                && repo
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
                && numeric(number)
        }
        _ => false,
    }
}

/// Pull requests whose approval waits behind Undo or is being sent. They leave Needs my review
/// and Following at once; Undo or a failed send brings them back.
fn held_approvals(state: &State) -> HashSet<&str> {
    state
        .held
        .values()
        .map(|approval| approval.id.as_str())
        .chain(state.sending_approvals.iter().map(String::as_str))
        .collect()
}

fn tray_snapshot(rows: &[triage::Rank<'_>], state: &State) -> Value {
    let held = held_approvals(state);
    let tray_row = |row: &triage::Rank<'_>| {
        let review = row.bucket == "needsMyReview";
        let attention = [
            (review && row.tier != 2 && triage::is_red(triage::check_rollup(row.pr))).then_some("failure"),
            (review && row.tier != 1 && row.pr.conflicted).then_some("conflict"),
            (review && row.tier != 4 && row.pr.review_decision == "changes_requested")
                .then_some("changes"),
            (review && row.tier != 9 && row.pr.draft).then_some("draft"),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
        let updated =
            (review && row.tier == 9).then_some(row.pr.last_activity_at.unwrap_or(row.pr.updated));
        json!({
            "id":row.pr.id,"title":row.pr.title,"repo":row.pr.repo.rsplit('/').next().unwrap_or(&row.pr.repo),
            "number":row.pr.number,"tier":row.tier,"reason":row.reason,"attention":attention,"updated":updated
        })
    };
    let needs_review = |row: &&triage::Rank<'_>| {
        row.bucket == "needsMyReview" && !held.contains(row.pr.id.as_str())
    };
    let mine =
        |row: &&triage::Rank<'_>| row.bucket == "mine" && (row.ready || triage::check_rollup(row.pr) == "failure");
    let needs_review_total = rows.iter().filter(needs_review).count();
    let mine_total = rows.iter().filter(mine).count();
    let needs_review: Vec<_> = rows
        .iter()
        .filter(needs_review)
        .take(8)
        .map(tray_row)
        .collect();
    let mine: Vec<_> = rows.iter().filter(mine).take(5).map(tray_row).collect();
    json!({
        "visible":state.stored.preferences.show_menu_bar_extra,
        "showsCount":state.stored.preferences.menu_bar_shows_count,
        "attentionCount":rows.iter()
            .filter(|row| row.waiting_on_viewer() && !held.contains(row.pr.id.as_str())).count(),
        "needsReview":needs_review,
        "mine":mine,
        "needsReviewTotal":needs_review_total,
        "mineTotal":mine_total,
        "syncedAt":state.stored.synced_at,
        "syncing":state.syncing,
    })
}

fn plan_stale_requests(
    state: &mut State,
    synced_accounts: &BTreeSet<String>,
) -> Vec<(PullRequest, Vec<String>)> {
    if !state.stored.preferences.re_request_stale_reviews {
        return vec![];
    }
    state
        .stored
        .pull_requests
        .iter()
        .filter(|pr| {
            pr.mine
                && !pr.draft
                && pr.state == "open"
                && !pr.updated_sha.is_empty()
                && synced_accounts.contains(&pr.account_id)
        })
        .filter_map(|pr| {
            let logins: Vec<String> = pr
                .stale_reviewers
                .iter()
                .filter(|login| {
                    state.auto_requested.insert((
                        pr.id.clone(),
                        pr.updated_sha.clone(),
                        login.to_ascii_lowercase(),
                    ))
                })
                .cloned()
                .collect();
            (!logins.is_empty()).then(|| (pr.clone(), logins))
        })
        .collect()
}

fn mark_unknown_mergeability(previous: &mut HashSet<String>, prs: &[PullRequest]) -> bool {
    let unknown = prs
        .iter()
        .filter(|pr| {
            pr.state == "open"
                && !pr.draft
                && !pr.followed
                && !pr.conflicted
                && !pr.mergeable
                && pr.mergeability.is_none()
                && !triage::is_red(triage::check_rollup(pr))
                && !matches!(
                    pr.review_decision.as_str(),
                    "review_required" | "changes_requested"
                )
                && !(pr.unresolved_threads > 0 && pr.requires_resolving_threads == Some(true))
        })
        .map(|pr| pr.id.clone())
        .collect::<HashSet<_>>();
    let retry = !unknown.is_subset(previous);
    *previous = unknown;
    retry
}

fn inbox_notices(state: &State) -> Vec<String> {
    let mut notices = Vec::new();
    let epoch = now();
    for account in state
        .stored
        .accounts
        .iter()
        .filter(|account| account.enabled)
    {
        if state
            .fetches
            .get(&account.id)
            .is_some_and(|status| status.paused(epoch))
        {
            notices.push(format!(
                "Rate limited: {}. Waiting for the budget to reset.",
                account.login
            ));
        }
    }
    notices
}

fn widget_snapshot(state: &State) -> Value {
    if state.stored.accounts.iter().all(|account| !account.enabled) {
        return Value::Null;
    }
    let Some(updated_at) = state.stored.synced_at else {
        return Value::Null;
    };
    let rows = triage::rank(
        &state.stored.pull_requests,
        &state.stored.preferences,
        &state.stored.accounts,
        now(),
    );
    let waiting = rows.iter().filter(|row| row.waiting_on_viewer());
    let ready = rows
        .iter()
        .filter(|row| row.bucket == "mine" && row.tier == 0 && row.ready);
    let home = waiting.clone().chain(ready.clone()).take(3).map(|row| json!({
        "id":row.pr.id,"title":row.pr.title,"repo":row.pr.repo.rsplit('/').next().unwrap_or(&row.pr.repo),
        "number":row.pr.number,"tier":row.tier
    })).collect::<Vec<_>>();
    json!({"waiting":waiting.count() + ready.clone().count(),"readyToMerge":ready.count(),
        "rows":home,"updatedAt":updated_at})
}

fn notifications(previous: &Stored, candidate: &mut Stored, epoch: i64) -> Vec<Value> {
    if previous.pull_requests.is_empty() {
        return Vec::new();
    }
    let viewers: HashSet<_> = candidate
        .accounts
        .iter()
        .filter(|account| account.enabled)
        .map(|account| account.login.to_lowercase())
        .collect();
    let old: HashMap<_, _> = previous
        .pull_requests
        .iter()
        .map(|pr| (pr.id.as_str(), pr))
        .collect();
    let was_stacked = triage::stacks(&previous.pull_requests.iter().collect::<Vec<_>>());
    let is_stacked = triage::stacks(&candidate.pull_requests.iter().collect::<Vec<_>>());
    let stacked = |pr: &PullRequest, stacks: &HashMap<&str, Vec<&PullRequest>>| {
        triage::stacked_on_open(pr, stacks.get(pr.id.as_str()).map_or(&[], Vec::as_slice))
    };
    let mut seen: HashSet<_> = candidate.notified.iter().cloned().collect();
    let mut notices = Vec::new();
    let since = previous
        .synced_at
        .filter(|since| epoch.saturating_sub(*since) >= 600);
    let mut ids = BTreeSet::new();
    for pr in &candidate.pull_requests {
        let Some(&prior) = old.get(pr.id.as_str()) else {
            continue;
        };
        let authored = pr.mine || viewers.contains(&pr.author.to_lowercase());
        let assigned = triage::is_assigned_to(pr, &viewers);
        let mine = authored || (assigned && !triage::obligation(pr));
        let was_ready = triage::is_ready(prior) && !stacked(prior, &was_stacked);
        let ready = triage::is_ready(pr) && !stacked(pr, &is_stacked);
        for (kind, signature, title) in notification_events(
            prior,
            pr,
            &candidate.preferences,
            &viewers,
            mine,
            ready && !was_ready,
            epoch,
        ) {
            let key = format!("{}|{kind}|{signature}", pr.id);
            if seen.insert(key.clone()) {
                ids.insert(pr.id.as_str());
                notices.push(json!({
                    "id": pr.id, "key": key, "thread": pr.id, "since": since, "title": title,
                    "body": format!("{} #{} · {}", pr.repo, pr.number, pr.title),
                }));
                candidate.notified.push(key);
            }
        }
    }
    let excess = candidate.notified.len().saturating_sub(500);
    candidate.notified.drain(..excess);

    if notices.len() > 4 {
        let count = ids.len();
        let id = (count == 1).then(|| *ids.first().unwrap());
        let noun = if count == 1 { "request" } else { "requests" };
        let titles: Vec<_> = notices
            .iter()
            .take(3)
            .filter_map(|notice| notice["title"].as_str())
            .collect();
        return vec![json!({
            "id": id, "key": format!("summary-{epoch}"), "thread": id.unwrap_or("MergeRight.summary"),
            "since": since, "title": format!("{count} pull {noun} need your attention"),
            "body": titles.join(" · "),
        })];
    }
    notices
}

fn notification_events(
    old: &PullRequest,
    pr: &PullRequest,
    prefs: &Preferences,
    viewers: &HashSet<String>,
    mine: bool,
    became_ready: bool,
    epoch: i64,
) -> Vec<(&'static str, String, String)> {
    let mut events = Vec::new();
    let blocked = |item: &PullRequest| item.conflicted || triage::is_red(triage::check_rollup(item))
        || triage::checks_running(item);
    let requests = |item: &PullRequest| {
        let mut result: HashSet<_> = item
            .requested_logins
            .iter()
            .map(|login| login.to_lowercase())
            .filter(|login| viewers.contains(login))
            .collect();
        if result.is_empty() && item.requested {
            result.insert(String::new());
        }
        result
    };
    if !mine && !blocked(pr) {
        if prefs.notify_on_new_review_request {
            let prior = if blocked(old) {
                HashSet::new()
            } else {
                requests(old)
            };
            if !requests(pr).is_subset(&prior) {
                events.push((
                    "reviewRequest",
                    pr.updated_sha.clone(),
                    "Review requested".into(),
                ));
            }
        }
        if pr.rerequested && (!old.rerequested || blocked(old)) {
            events.push((
                "reReview",
                pr.updated_sha.clone(),
                "Re-review requested".into(),
            ));
        }
    }
    // A missing list predates assignee tracking. Establish a baseline on the first sync.
    if prefs.notify_on_assigned && old.assignees.is_some() {
        let added = pr.assignees().iter().any(|person| {
            viewers.contains(&person.login.to_lowercase())
                && !old.assignees().iter().any(|prior| prior.login.eq_ignore_ascii_case(&person.login))
        });
        if added {
            // Assignment can recur without a new commit. Identify the observed transition.
            events.push(("assigned", epoch.to_string(), "Assigned to you".into()));
        }
    }
    if mine {
        let added = pr
            .comment_count
            .saturating_sub(old.comment_count)
            .max(pr.unresolved_threads.saturating_sub(old.unresolved_threads));
        if prefs.notify_on_new_comment && added > 0 {
            let noun = if added == 1 { "comment" } else { "comments" };
            events.push((
                "comment",
                format!("{}/{}", pr.comment_count, pr.unresolved_threads),
                format!("{added} new {noun}"),
            ));
        }
        if prefs.notify_on_ci_failure && triage::is_red(triage::check_rollup(pr)) && !triage::is_red(triage::check_rollup(old))
        {
            let failing: Vec<_> = pr
                .check_runs
                .iter()
                .filter(|check| {
                    matches!(
                        check["state"].as_str(),
                        Some("failure" | "timed_out" | "action_required")
                    )
                })
                .filter_map(|check| check["name"].as_str())
                .collect();
            let mut names = failing
                .iter()
                .take(3)
                .copied()
                .collect::<Vec<_>>()
                .join(", ");
            if failing.is_empty() {
                names = format!("{} #{} · {}", pr.repo, pr.number, pr.title);
            } else if failing.len() > 3 {
                names.push_str(&format!(" +{} more", failing.len() - 3));
            }
            events.push((
                "ciFailure",
                pr.updated_sha.clone(),
                format!("CI failed: {names}"),
            ));
        }
        if prefs.notify_on_approval && triage::approved(pr) && !triage::approved(old) {
            let title = if pr.approver_names.is_empty() {
                "Approved".into()
            } else {
                format!("Approved by {}", pr.approver_names.join(", "))
            };
            events.push(("approval", pr.updated_sha.clone(), title));
        }
        let rules_newly_read = old.approvals_required.is_none() && pr.approvals_required.is_some();
        if prefs.notify_on_mergeable && !rules_newly_read && became_ready {
            events.push(("mergeable", pr.updated_sha.clone(), "Ready to merge".into()));
        }
    }
    events
}

fn set_pr_assignees(pr: &mut PullRequest, assignees: Vec<Assignee>) {
    let old_assignees: HashSet<String> = pr
        .assignees()
        .iter()
        .map(|assignee| assignee.login.to_lowercase())
        .collect();
    let requested: HashSet<String> = pr
        .requested_logins
        .iter()
        .map(|login| login.to_lowercase())
        .collect();
    pr.involved_logins.retain(|login| {
        let lower = login.to_lowercase();
        !old_assignees.contains(&lower) || requested.contains(&lower)
    });
    for assignee in &assignees {
        if !pr
            .involved_logins
            .iter()
            .any(|login| login.eq_ignore_ascii_case(&assignee.login))
        {
            pr.involved_logins.push(assignee.login.clone());
        }
    }
    pr.assignees = Some(assignees);
}

fn success(kind: &str, payload: &Value) -> &'static str {
    match kind {
        "review" => match payload["event"].as_str() {
            Some("APPROVE") => "Approved pull request",
            Some("REQUEST_CHANGES") => "Requested changes",
            _ => "Submitted review",
        },
        "merge" => "Merged pull request",
        "close" => "Closed pull request",
        "draft" => "Converted to draft",
        "ready" => "Marked ready for review",
        "comment" | "reply" => "Posted comment",
        "resolve" | "resolveThread" => "Resolved thread",
        "unresolve" | "unresolveThread" => "Reopened thread",
        "requestReview" => "Requested review",
        "setAssignee" => {
            if payload["assigned"] == false {
                "Removed assignee"
            } else {
                "Updated assignees"
            }
        }
        "updateBranch" => "GitHub accepted the branch update",
        "autoMerge" => "GitHub auto-merge enabled",
        "rerunVerifiedJob" => "GitHub accepted the job re-run",
        _ => "Updated pull request",
    }
}

/// Forces every window, and each webview's `prefers-color-scheme`, to the chosen appearance.
/// `None` follows the system again. Windows opened later (Settings) inherit it.
fn apply_appearance(_app: &AppHandle, _appearance: &str) {
    #[cfg(desktop)]
    _app.set_theme(match _appearance {
        "light" => Some(tauri::Theme::Light),
        "dark" => Some(tauri::Theme::Dark),
        _ => None,
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn checks_wait_long_early_and_short_near_a_checks_usual_duration() {
        let start = 1_000_000;
        let iso = |at: i64| chrono::DateTime::from_timestamp(at, 0).unwrap().to_rfc3339();
        let done = |name: &str, took: i64| json!({"name": name, "state": "success",
            "startedAt": iso(start - 5_000), "completedAt": iso(start - 5_000 + took)});
        let running = |name: &str| json!({"name": name, "state": "in_progress",
            "startedAt": iso(start), "completedAt": null});
        let pr = |id: &str, repo: &str, runs: Vec<Value>| PullRequest {
            id: id.into(), repo: repo.into(), check_runs: runs, ..PullRequest::default()
        };
        let history = pr("old", "acme/app", vec![done("build", 600), done("lint", 60)]);
        let elsewhere = pr("other", "acme/site", vec![done("e2e", 40)]);
        let rows = |runs| vec![history.clone(), elsewhere.clone(), pr("sel", "acme/app", runs)];
        let wait = |runs, at| next_checks_wait(&rows(runs), "sel", at).as_secs();
        // Ten minutes to go: the longest wait.
        assert_eq!(wait(vec![running("build")], start + 60), 120);
        // A minute to go: half of it.
        assert_eq!(wait(vec![running("build")], start + 540), 30);
        // Past its usual duration: every 15 s.
        assert_eq!(wait(vec![running("build")], start + 700), 15);
        // The soonest check sets the pace.
        assert_eq!(wait(vec![running("build"), running("lint")], start + 20), 20);
        // No history in this repository: a middle wait.
        assert_eq!(wait(vec![running("e2e")], start), 45);
        // Nothing running: the watch's base tick.
        assert_eq!(wait(vec![done("build", 600)], start), 15);
    }

    #[tokio::test]
    async fn an_unchanged_probe_keeps_the_rows_and_records_its_budget() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        let account = fixture.account.clone();
        let rows = engine.0.state.lock().await.stored.pull_requests.clone();
        assert!(!rows.is_empty());
        let budget = github::RateLimit { limit: 5000, remaining: 4321, cost: 1, reset_at: now() + 900 };
        let unchanged = github::Inbox {
            merged_nodes: Default::default(),
            pull_requests: vec![],
            avatar_url: None,
            omissions: Default::default(),
            page_failure: None,
            rate_limit: Some(budget),
            unchanged: true,
        };
        engine.finish_refresh(vec![(account.clone(), 0, Ok(unchanged))]).await.unwrap();
        let state = engine.0.state.lock().await;
        assert_eq!(state.stored.pull_requests, rows);
        assert_eq!(state.fetches[&account.id].rate_limit, Some(budget));
    }

    #[tokio::test]
    async fn a_background_poll_shows_a_temporary_failure_only_after_three_in_a_row() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        let second = Account { id: "second-account".into(), login: "other".into(), enabled: true, ..fixture.account.clone() };
        let saved = {
            let mut state = engine.0.state.lock().await;
            state.stored.accounts.push(second.clone());
            state.stored.synced_at = Some(5_000);
            state.stored.pull_requests.clone()
        };
        let failure = |temporary| Err(github::ProviderFailure {
            temporary,
            ..String::from("Resource limits for this query exceeded.").into()
        });
        let unchanged = || Ok(github::Inbox::unchanged(None));
        let refresh = |account: &Account, result, background| {
            let results = vec![(account.clone(), 0, result)];
            async move {
                let _ = engine.finish_refresh_until(results, None, background).await;
                engine.0.state.lock().await.error.is_some()
            }
        };
        let first = &fixture.account;

        assert!(!refresh(first, failure(true), true).await);
        assert!(!refresh(first, failure(true), true).await);
        // Another account's success does not end this account's run of failures.
        assert!(!refresh(&second, unchanged(), true).await);
        assert!(refresh(first, failure(true), true).await);
        assert!(!refresh(first, unchanged(), true).await);
        assert!(!refresh(first, failure(true), true).await, "a success restarts the count");

        // A refresh the user asked for reports at once, and later polls do not clear it.
        assert!(!refresh(first, unchanged(), true).await);
        assert!(refresh(first, failure(true), false).await);
        assert!(refresh(first, failure(true), true).await);

        // While the other account syncs, the failed one keeps its saved rows.
        assert!(!refresh(first, unchanged(), true).await);
        let both = vec![(first.clone(), 0, failure(true)), (second.clone(), 0, unchanged())];
        assert!(engine.finish_refresh_until(both, None, true).await.is_err());
        {
            let state = engine.0.state.lock().await;
            assert!(state.error.is_none());
            assert_eq!(state.stored.pull_requests, saved);
        }

        // Only the user can fix other failures, so they show at once.
        assert!(refresh(first, failure(false), true).await);
    }

    #[tokio::test]
    async fn partial_refresh_uses_successful_rows_and_total_failure_keeps_the_snapshot() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        let first = fixture.account.clone();
        let second = Account {
            id: "second-account".into(),
            host: "forge.example.test".into(),
            login: "other".into(),
            enabled: true,
            ..Account::default()
        };
        let old = fixture.pr.clone();
        let cached = PullRequest {
            id: "second-pr".into(),
            account_id: second.id.clone(),
            ..old.clone()
        };
        {
            let mut state = engine.0.state.lock().await;
            state.stored.accounts.push(second.clone());
            state.stored.pull_requests.push(cached.clone());
        }
        let budget = github::RateLimit {
            limit: 5000,
            remaining: 745,
            cost: 1,
            reset_at: now() + 90,
        };
        let avatar_url = "https://avatars.example.test/account.png";
        let inbox = |rows| github::Inbox {
            merged_nodes: Default::default(),
            pull_requests: rows,
            avatar_url: Some(avatar_url.into()),
            omissions: crate::model::InboxOmissions {
                review: 7,
                authored: 3,
                team_search_limited: false,
            },
            page_failure: None,
            rate_limit: Some(budget),
            unchanged: false,
        };
        let denied = || {
            Err(
                "Open Settings and reconnect this account to restore Keychain access."
                    .to_owned()
                    .into(),
            )
        };
        assert!(engine
            .finish_refresh(vec![
                (first.clone(), 0, Ok(inbox(vec![]))),
                (second.clone(), 0, denied()),
            ])
            .await
            .is_err());
        let snapshot = invoke(engine, "snapshot", json!({})).await;
        assert_eq!(engine.0.state.lock().await.stored.pull_requests.len(), 2);
        assert_eq!(snapshot["reviewOmitted"], 0);
        assert_eq!(snapshot["authoredOmitted"], 0);
        let reopened = Engine::new(None, &fixture.root, false);
        assert_eq!(
            reopened.settings().await["accounts"][0]["avatarUrl"],
            avatar_url
        );

        let pr = PullRequest {
            title: "Fresh".into(),
            ..old
        };
        assert!(engine
            .finish_refresh(vec![
                (first.clone(), 0, Ok(inbox(vec![pr.clone()]))),
                (second.clone(), 0, denied()),
            ])
            .await
            .is_err());
        {
            let state = engine.0.state.lock().await;
            assert_eq!(state.stored.pull_requests, [pr.clone()]);
            assert!(state.low_budget);
            assert!(!state.offline);
        }
        let snapshot = invoke(engine, "snapshot", json!({})).await;
        assert_eq!(snapshot["accountRows"][0]["id"], first.id);
        assert_eq!(snapshot["accountRows"][0]["rateLimit"], json!(budget));
        assert_eq!(snapshot["accountRows"][1]["id"], second.id);
        assert!(snapshot["accountRows"][1]["rateLimit"].is_null());
        assert_eq!(
            snapshot["syncError"],
            "other: Open Settings and reconnect this account to restore Keychain access."
        );
        assert_eq!(snapshot["reviewOmitted"], 7);
        assert_eq!(snapshot["authoredOmitted"], 3);

        let offline = || {
            Err(github::ProviderFailure {
                message: "Could not connect to GitHub".into(),
                offline: true,
                temporary: false,
                retry_at: None,
                rate_limit: None,
            })
        };
        assert!(engine
            .finish_refresh(vec![
                (first.clone(), 0, offline()),
                (second.clone(), 0, offline()),
            ])
            .await
            .is_err());
        assert!(engine.0.state.lock().await.offline);
        let retry_at = now() + 300;
        let throttled = github::ProviderFailure {
            message: "Throttled".into(),
            offline: false,
            temporary: false,
            retry_at: Some(retry_at),
            rate_limit: None,
        };
        assert!(engine
            .finish_refresh(vec![
                (first.clone(), 0, Err(throttled)),
                (second.clone(), 0, Ok(inbox(vec![cached.clone()]))),
            ])
            .await
            .is_err());
        {
            let state = engine.0.state.lock().await;
            assert_eq!(state.stored.pull_requests, [pr.clone(), cached]);
            assert!(!state.fetches[&second.id].paused(now()));
        }
        // The next poll skips the throttled account. The other inbox is now empty.
        engine
            .finish_refresh(vec![(second, 0, Ok(inbox(vec![])))])
            .await
            .unwrap();
        let state = engine.0.state.lock().await;
        assert_eq!(engine.0.storage.load().unwrap().pull_requests, [pr.clone()]);
        assert_eq!(state.stored.pull_requests, [pr]);
        assert_eq!(state.stored.inbox_omissions[&first.id].review, 7);
        assert_eq!(state.stored.inbox_omissions[&first.id].authored, 3);
        assert!(!state.offline);
        assert_eq!(state.fetches[&first.id].rate_limit, Some(budget));
        assert!(state.fetches[&first.id].paused(retry_at - 1));
        assert!(!state.fetches[&first.id].paused(retry_at));
    }

    #[test]
    fn clearing_a_pause_ends_a_retry_at_and_an_exhausted_budget() {
        let mut status = FetchStatus::with_budget(github::RateLimit {
            limit: 5000,
            remaining: 0,
            cost: 0,
            reset_at: now() + 300,
        });
        status.update_limits(Some(now() + 300), None, now());
        assert!(status.paused(now()));
        status.clear_pause();
        assert!(!status.paused(now()));
    }

    #[tokio::test]
    async fn retrying_a_pull_request_unpauses_only_its_account_without_syncing() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        let epoch = now();
        let budget = github::RateLimit {
            limit: 5000,
            remaining: 4700,
            cost: 0,
            reset_at: epoch + 300,
        };
        let synced_at = {
            let mut state = engine.0.state.lock().await;
            for id in [fixture.account.id.as_str(), "another-account"] {
                let mut status = FetchStatus::with_budget(budget);
                status.update_limits(Some(epoch + 60), None, epoch);
                state.fetches.insert(id.into(), status);
            }
            state.stored.synced_at
        };

        engine
            .dispatch("retryRateLimit", json!({"id": fixture.pr.id}))
            .await
            .unwrap();

        let state = engine.0.state.lock().await;
        let status = &state.fetches[&fixture.account.id];
        assert!(!status.paused(epoch));
        assert_eq!(status.rate_limit, Some(budget));
        assert!(state.fetches["another-account"].paused(epoch));
        assert_eq!(state.stored.synced_at, synced_at);
    }

    #[tokio::test]
    async fn partial_page_failure_saves_fresh_rows_and_their_counts_together() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        let account = &fixture.account;
        let fresh = PullRequest {
            title: "Updated on page one".into(),
            ..fixture.pr.clone()
        };
        let extra = PullRequest {
            id: format!("{}#second", account.id),
            ..fresh.clone()
        };
        let retry_at = now() + 60;
        let inbox = github::Inbox {
            merged_nodes: Default::default(),
            pull_requests: vec![fresh.clone(), extra.clone()],
            avatar_url: None,
            omissions: crate::model::InboxOmissions {
                review: 22,
                authored: 3,
                team_search_limited: true,
            },
            rate_limit: None,
            unchanged: false,
            page_failure: Some(github::ProviderFailure {
                message: "throttled".into(),
                retry_at: Some(retry_at),
                offline: false,
                temporary: false,
                rate_limit: None,
            }),
        };
        let result = engine
            .finish_refresh(vec![(account.clone(), 0, Ok(inbox))])
            .await;
        assert!(result.unwrap_err().contains("throttled"));
        assert!(engine.0.state.lock().await.fetches[&account.id].paused(retry_at - 1));

        let reopened = Engine::new(None, &fixture.root, false);
        let snapshot = invoke(&reopened, "snapshot", json!({})).await;
        assert_eq!(snapshot["reviewOmitted"], 22);
        assert_eq!(snapshot["authoredOmitted"], 3);
        assert_eq!(snapshot["teamSearchLimited"], true);
        assert_eq!(
            reopened.0.state.lock().await.stored.pull_requests,
            [fresh, extra]
        );
    }

    #[test]
    fn unknown_mergeability_retries_once_and_rearms_after_a_resolved_snapshot() {
        let mut pr = PullRequest {
            id: "one".into(),
            state: "open".into(),
            checks: "pending".into(),
            ..PullRequest::default()
        };
        let mut asked = HashSet::new();
        let mut update =
            |pr: &PullRequest| mark_unknown_mergeability(&mut asked, std::slice::from_ref(pr));
        assert!(update(&pr));
        assert!(!update(&pr));
        pr.mergeable = true;
        assert!(!update(&pr));
        pr.mergeable = false;
        assert!(update(&pr));
        pr.followed = true;
        assert!(!update(&pr));
    }

    #[test]
    fn notification_deltas_are_independent_and_persisted_by_pr_event_and_signature() {
        let pr = PullRequest {
            id: "first#1".into(),
            repo: "example/widgets".into(),
            number: 1,
            title: "Change".into(),
            updated_sha: "old-head".into(),
            state: "open".into(),
            checks: "success".into(),
            mergeable: true,
            mine: true,
            ..PullRequest::default()
        };
        let old = Stored {
            synced_at: Some(1000),
            pull_requests: vec![pr.clone()],
            ..Stored::default()
        };
        let mut candidate = old.clone();
        candidate.pull_requests[0].unresolved_threads = 2;
        candidate.pull_requests[0].review_decision = "approved".into();
        candidate.pull_requests[0].approver_names = vec!["Ada".into()];
        let notices = notifications(&old, &mut candidate, 1600);
        let titles: Vec<_> = notices
            .iter()
            .map(|notice| notice["title"].as_str().unwrap())
            .collect();
        assert_eq!(
            titles,
            ["2 new comments", "Approved by Ada", "Ready to merge"]
        );
        assert!(notices
            .iter()
            .all(|notice| notice["thread"] == "first#1" && notice["since"] == 1000));

        let mut restarted: Stored =
            serde_json::from_value(serde_json::to_value(&candidate).unwrap()).unwrap();
        assert!(notifications(&old, &mut restarted, 1700).is_empty());

        let mut red = candidate.clone();
        red.pull_requests[0].checks = "failure".into();
        red.pull_requests[0].check_runs = ["Build", "Lint", "Tests", "Types"]
            .iter()
            .map(|name| json!({"state": "failure", "name": name}))
            .collect();
        assert_eq!(
            notifications(&candidate, &mut red, 1599)[0]["title"],
            "CI failed: Build, Lint, Tests +1 more"
        );
        let mut green = candidate.clone();
        green.notified = red.notified.clone();
        assert!(notifications(&red, &mut green, 1599).is_empty());
        let mut again = red.clone();
        assert!(notifications(&green, &mut again, 1599).is_empty());
        again.pull_requests[0].updated_sha = "next-head".into();
        let next = notifications(&green, &mut again, 1599);
        assert_eq!(next[0]["key"], "first#1|ciFailure|next-head");
        assert!(next[0]["since"].is_null());
    }

    #[tokio::test]
    async fn notification_settings_select_each_category_and_keep_re_review_independent() {
        let pr = |number: u32, mine| PullRequest {
            id: format!("fixture:{number}"),
            number,
            repo: "example/widgets".into(),
            title: format!("Change {number}"),
            mine,
            state: "open".into(),
            checks: "success".into(),
            mergeable: true,
            approvals_required: Some(true),
            updated_sha: format!("head-{number}"),
            ..PullRequest::default()
        };
        let mut blocked = pr(4, true);
        blocked.review_decision = "approved".into();
        blocked.checks = "failure".into();
        blocked.required_checks = Some("failure".into());
        let since = 1_766_709_300;
        let previous = Stored {
            synced_at: Some(since),
            pull_requests: vec![pr(1, false), pr(2, false), pr(3, true), blocked],
            ..Stored::default()
        };
        let mut next = previous.clone();
        next.pull_requests[0].requested = true;
        next.pull_requests[1].rerequested = true;
        next.pull_requests[2].comment_count = 1;
        next.pull_requests[2].checks = "failure".into();
        next.pull_requests[2].required_checks = Some("failure".into());
        next.pull_requests[2].check_runs = vec![json!({"state":"failure","name":"Unit"})];
        next.pull_requests[2].review_decision = "approved".into();
        next.pull_requests[2].approver_names = vec!["Ada".into()];
        next.pull_requests[3].checks = "success".into();
        next.pull_requests[3].required_checks = None;

        let engine = fixture();
        let categories = [
            ("notifyOnNewReviewRequest", "Review requested", 1),
            ("notifyOnNewComment", "1 new comment", 3),
            ("notifyOnCiFailure", "CI failed: Unit", 3),
            ("notifyOnApproval", "Approved by Ada", 3),
            ("notifyOnMergeable", "Ready to merge", 4),
        ];
        for (active, title, number) in categories {
            let preferences: Map<String, Value> = categories
                .iter()
                .map(|(key, ..)| ((*key).to_owned(), json!(*key == active)))
                .collect();
            let settings =
                invoke(&engine, "saveSettings", json!({"preferences":preferences})).await;
            let preferences: Preferences =
                serde_json::from_value(settings["preferences"].clone()).unwrap();
            for elapsed in [599, 600, 2400] {
                let mut candidate = next.clone();
                candidate.preferences = preferences.clone();
                let notices = notifications(&previous, &mut candidate, since + elapsed);
                assert_eq!(notices.len(), 2);
                let notice = notices
                    .iter()
                    .find(|notice| notice["title"] == title)
                    .unwrap();
                assert_eq!(notice["id"], format!("fixture:{number}"));
                assert_eq!(
                    notice["body"],
                    format!("example/widgets #{number} · Change {number}")
                );
                assert!(notices
                    .iter()
                    .any(|notice| notice["title"] == "Re-review requested"));
                assert_eq!(notice["since"], json!((elapsed >= 600).then_some(since)));

                #[cfg(target_os = "macos")]
                {
                    use objc2_foundation::{
                        NSDate, NSDateFormatter, NSDateFormatterStyle, NSString,
                    };
                    let request = crate::desktop_notifications::request(notice).unwrap();
                    let content = request.content();
                    assert_eq!(
                        request.identifier().to_string(),
                        notice["key"].as_str().unwrap()
                    );
                    assert!(request.trigger().is_none());
                    assert_eq!(content.title().to_string(), title);
                    assert_eq!(content.body().to_string(), notice["body"].as_str().unwrap());
                    assert_eq!(
                        content.threadIdentifier().to_string(),
                        format!("fixture:{number}")
                    );
                    assert!(content.sound().is_some());
                    let id = content
                        .userInfo()
                        .objectForKey(&NSString::from_str("pullRequest"));
                    assert_eq!(
                        id.unwrap().downcast::<NSString>().unwrap().to_string(),
                        format!("fixture:{number}")
                    );
                    let expected = if elapsed >= 600 {
                        let time = NSDateFormatter::localizedStringFromDate_dateStyle_timeStyle(
                            &NSDate::dateWithTimeIntervalSince1970(since as f64),
                            NSDateFormatterStyle::NoStyle,
                            NSDateFormatterStyle::ShortStyle,
                        );
                        format!("Happened after {time}")
                    } else {
                        String::new()
                    };
                    // UserNotifications can return nil here when no subtitle was set.
                    let subtitle: Option<objc2::rc::Retained<NSString>> =
                        unsafe { objc2::msg_send![&*content, subtitle] };
                    assert_eq!(
                        subtitle.map(|text| text.to_string()).unwrap_or_default(),
                        expected
                    );
                }
            }
        }
    }

    #[test]
    fn notification_bursts_summarize_by_pr_and_bound_the_persisted_ledger() {
        let pr = |id: &str| PullRequest {
            id: id.into(),
            mine: true,
            state: "open".into(),
            mergeable: true,
            checks: "success".into(),
            updated_sha: "head".into(),
            ..PullRequest::default()
        };
        let old = Stored {
            pull_requests: vec![pr("first"), pr("second")],
            notified: (0..499).map(|index| format!("past-{index}")).collect(),
            ..Stored::default()
        };
        let mut updated = old.clone();
        for pr in &mut updated.pull_requests {
            pr.review_decision = "approved".into();
            pr.checks = "failure".into();
            pr.required_checks = Some("failure".into());
            pr.comment_count = 1;
        }
        assert!(notifications(&Stored::default(), &mut updated, 100).is_empty());
        let notices = notifications(&old, &mut updated, 100);
        assert_eq!(notices.len(), 1);
        assert_eq!(notices[0]["title"], "2 pull requests need your attention");
        assert_eq!(notices[0]["thread"], "MergeRight.summary");
        assert!(notices[0]["id"].is_null());
        assert_eq!(updated.notified.len(), 500);
        assert_eq!(updated.notified[0], "past-5");
        assert!(notifications(&old, &mut updated, 200).is_empty());
    }

    #[test]
    fn notification_requests_defer_for_red_checks_and_stack_removal_can_make_a_pr_ready() {
        let base = PullRequest {
            id: "base".into(),
            repo: "example/widgets".into(),
            head_ref: "base".into(),
            base_ref: "main".into(),
            state: "open".into(),
            ..PullRequest::default()
        };
        let top = PullRequest {
            id: "top".into(),
            head_ref: "top".into(),
            base_ref: "base".into(),
            mine: true,
            mergeable: true,
            review_decision: "approved".into(),
            ..base.clone()
        };
        let requested = PullRequest {
            id: "review".into(),
            repo: "example/other".into(),
            head_ref: "review".into(),
            requested: true,
            rerequested: true,
            checks: "failure".into(),
            ..base.clone()
        };
        let old = Stored {
            pull_requests: vec![base, top.clone(), requested.clone()],
            ..Stored::default()
        };
        let mut updated = old.clone();
        updated.pull_requests.remove(0);
        updated.pull_requests[1].checks = "success".into();
        updated.preferences.notify_on_new_review_request = false;
        let notices = notifications(&old, &mut updated, 100);
        assert_eq!(notices.len(), 2);
        assert_eq!(notices[0]["title"], "Ready to merge");
        assert_eq!(notices[1]["title"], "Re-review requested");

        let native = |id: &str, base: &str, position| PullRequest {
            id: id.into(),
            head_ref: id.into(),
            base_ref: base.into(),
            native_stack: Some(crate::model::NativeStack {
                id: "stack".into(),
                position,
                size: 3,
                base_ref: "main".into(),
            }),
            ..top.clone()
        };
        let old = Stored {
            pull_requests: vec![native("first", "main", 1), native("second", "first", 2), native("third", "second", 3)],
            ..Stored::default()
        };
        let mut merged = old.clone();
        merged.pull_requests = vec![native("second", "main", 2), native("third", "second", 3)];
        let notices = notifications(&old, &mut merged, 100);
        assert_eq!(notices.len(), 1);
        assert_eq!((&notices[0]["id"], &notices[0]["title"]), (&json!("second"), &json!("Ready to merge")));

        let mut newly_read = Stored {
            pull_requests: vec![PullRequest {
                review_decision: String::new(),
                ..top.clone()
            }],
            ..Stored::default()
        };
        let prior = newly_read.clone();
        newly_read.pull_requests[0].approvals_required = Some(false);
        assert!(notifications(&prior, &mut newly_read, 100).is_empty());
    }

    #[test]
    fn assignment_notices_follow_transitions_even_on_the_same_commit() {
        let account = |login: &str| Account {
            login: login.into(),
            enabled: true,
            ..Account::default()
        };
        let assignee = |login: &str| Assignee { login: login.into(), ..Assignee::default() };
        let old = Stored {
            accounts: vec![account("ada"), account("sam")],
            pull_requests: vec![PullRequest {
                id: "bot-assigned".into(),
                author: "dependabot[bot]".into(),
                bot: true,
                state: "open".into(),
                checks: "success".into(),
                updated_sha: "bot-sha".into(),
                assignees: Some(vec![]),
                ..PullRequest::default()
            }],
            ..Stored::default()
        };
        let mut assigned = old.clone();
        assigned.pull_requests[0].assignees = Some(vec![assignee("Ada")]);
        assigned.pull_requests[0].checks = "failure".into();
        let notices = notifications(&old, &mut assigned, 200);
        assert_eq!(notices[0]["title"], "Assigned to you");
        assert!(notices[1]["title"].as_str().unwrap().starts_with("CI failed:"));
        assert!(notifications(&assigned, &mut assigned.clone(), 260).is_empty());

        let mut removed = assigned.clone();
        removed.pull_requests[0].assignees = Some(vec![]);
        assert!(notifications(&assigned, &mut removed, 300).is_empty());
        let mut again = removed.clone();
        again.pull_requests[0].assignees = Some(vec![assignee("ada")]);
        let repeated = notifications(&removed, &mut again, 400);
        assert_eq!(repeated.len(), 1);
        assert_eq!(repeated[0]["title"], "Assigned to you");
        assert_ne!(repeated[0]["key"], notices[0]["key"]);

        let mut both = again.clone();
        both.pull_requests[0].assignees = Some(vec![assignee("Ada"), assignee("Sam")]);
        both.preferences.notify_on_assigned = false;
        assert!(notifications(&again, &mut both, 500).is_empty());
        both.preferences.notify_on_assigned = true;
        assert_eq!(notifications(&again, &mut both, 500)[0]["title"], "Assigned to you");

        let mut legacy = json!(old);
        legacy["pullRequests"][0].as_object_mut().unwrap().remove("assignees");
        let legacy: Stored = serde_json::from_value(legacy).unwrap();
        let mut baseline = old.clone();
        baseline.pull_requests[0].assignees = Some(vec![assignee("ada")]);
        assert!(notifications(&legacy, &mut baseline, 600).is_empty());
    }

    #[test]
    fn review_notifications_wait_for_running_checks() {
        let old = PullRequest { state: "open".into(), checks: "pending".into(), ..PullRequest::default() };
        let requested = PullRequest { requested: true, rerequested: true, ..old.clone() };
        let prefs = Preferences { notify_on_new_review_request: true, ..Preferences::default() };
        let viewers = HashSet::new();
        assert!(notification_events(&old, &requested, &prefs, &viewers, false, false, 100).is_empty());
        let finished = PullRequest { checks: "success".into(), ..requested.clone() };
        let events = notification_events(&requested, &finished, &prefs, &viewers, false, false, 200);
        assert!(events.iter().any(|event| event.0 == "reviewRequest"));
        assert!(events.iter().any(|event| event.0 == "reReview"));
    }

    use super::*;
    use std::{fs, path::PathBuf};

    struct OfflineFixture {
        root: PathBuf,
        account: Account,
        pr: PullRequest,
        engine: Engine,
    }

    #[tokio::test]
    async fn existing_non_public_accounts_are_paused_without_consuming_their_identity() {
        let fixture = OfflineFixture::new();
        let mut stored = fixture.engine.0.storage.load().unwrap();
        let old = Account {
            id: "github|git.example.test|reviewer".into(),
            host: "https://git.example.test".into(),
            login: fixture.account.login.clone(),
            enabled: true,
            ..Account::default()
        };
        stored.accounts.push(old.clone());
        stored.pull_requests.push(PullRequest {
            id: "enterprise-pull".into(),
            account_id: old.id.clone(),
            ..PullRequest::default()
        });
        fixture.engine.0.storage.save(&stored).unwrap();
        let reopened = Engine::new(None, &fixture.root, false);
        let state = reopened.0.state.lock().await;
        assert_eq!(state.stored.accounts, [fixture.account.clone(), Account { enabled: false, ..old.clone() }]);
        assert_eq!(state.stored.pull_requests, [fixture.pr.clone()]);
        drop(state);
        assert!(reopened.persist_account_change("toggleAccount", &json!({"id":old.id,"enabled":true}),
            |_| panic!("Pausing an unsupported account must not touch its credential")).await.is_err());
        assert_eq!(reopened.0.storage.load().unwrap().accounts[1], old);
    }

    #[tokio::test]
    async fn release_launch_notes_record_once_and_survive_storage_reopen() {
        const MARKDOWN: &str =
            "# build-1297\n* Current\n# build-1100\n* Skipped\n# build-910\n* Older";
        let fixture = OfflineFixture::new();
        let first = crate::whats_new::Bundle::from_markdown(MARKDOWN, "910".into()).unwrap();
        let next = crate::whats_new::Bundle::from_markdown(MARKDOWN, "1297".into()).unwrap();
        let original = fs::read(fixture.root.join("inbox.json")).unwrap();
        assert_eq!(
            fixture.engine.take_whats_new(None).await.unwrap(),
            json!([])
        );
        assert_eq!(fs::read(fixture.root.join("inbox.json")).unwrap(), original);
        let opened = fixture.engine.take_whats_new(Some(&first)).await.unwrap();
        assert_eq!(opened.as_array().unwrap().len(), 1);
        assert_eq!(opened[0]["build"], "910");
        let reopened = Engine::new(None, &fixture.root, false);
        assert_eq!(
            reopened.take_whats_new(Some(&first)).await.unwrap(),
            json!([])
        );
        let (opened, duplicate) = tokio::join!(
            reopened.take_whats_new(Some(&next)),
            reopened.take_whats_new(Some(&next))
        );
        let opened = opened.unwrap();
        assert_eq!(
            [opened[0]["build"].as_str(), opened[1]["build"].as_str()],
            [Some("1297"), Some("1100")]
        );
        assert_eq!(duplicate.unwrap(), json!([]));
        let saved = reopened.0.storage.load().unwrap();
        assert_eq!(saved.whats_new_seen_build.as_deref(), Some("1297"));
        assert_eq!(saved.accounts, [fixture.account.clone()]);
        assert_eq!(saved.pull_requests, [fixture.pr.clone()]);
    }

    #[tokio::test]
    async fn sample_data_shows_no_launch_notes() {
        let bundle =
            crate::whats_new::Bundle::from_markdown("# build-1297\n* Current", "1297".into())
                .unwrap();
        assert_eq!(bundle.unseen(None).len(), 1);
        assert_eq!(
            fixture().take_whats_new(Some(&bundle)).await.unwrap(),
            json!([])
        );
    }

    impl OfflineFixture {
        fn new() -> Self {
            let root = std::env::temp_dir()
                .join(format!("mergeright-cache-test-{}", uuid::Uuid::new_v4()));
            let account = Account {
                id: uuid::Uuid::new_v4().to_string(),
                host: "github.com".into(),
                login: "reviewer".into(),
                enabled: true,
                ..Account::default()
            };
            let pr = PullRequest {
                id: format!("{}:pr", account.id),
                node_id: "fixture-node".into(),
                account_id: account.id.clone(),
                updated_sha: "first-head".into(),
                base_ref: "main".into(),
                changed_files: 1,
                state: "open".into(),
                checks: "pending".into(),
                body: "Saved description".into(),
                ..PullRequest::default()
            };
            Storage::new(&root, false)
                .save(&Stored {
                    accounts: vec![account.clone()],
                    pull_requests: vec![pr.clone()],
                    ..Stored::default()
                })
                .unwrap();
            let engine = Engine::new(None, &root, false);
            Self {
                root,
                account,
                pr,
                engine,
            }
        }

        fn payload(&self) -> Value {
            json!({ "id": self.pr.id })
        }

        async fn fetch(&self, detail: Value, files: Vec<Value>) -> Value {
            let (request, _) = self.engine.begin_detail(&self.pr).await.unwrap();
            self.engine
                .finish_detail(&self.pr, request, Ok(detail), Ok(files), true)
                .await
                .unwrap()
        }
    }

    impl Drop for OfflineFixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn idle_grace_low_budget_and_poll_failure_backoff_compose() {
        let prefs = Preferences {
            poll_interval_seconds: 30,
            idle_poll_interval_seconds: 120,
            ..Default::default()
        };
        assert_eq!(
            poll_interval(&prefs, Duration::from_secs(300), 0, false),
            30
        );
        assert_eq!(
            poll_interval(&prefs, Duration::from_secs(301), 0, false),
            120
        );
        for (failures, expected) in [(0, 120), (1, 240), (2, 480), (3, 960), (4, 960)] {
            assert_eq!(
                poll_interval(&prefs, Duration::ZERO, failures, true),
                expected
            );
        }
        assert_eq!(
            poll_interval(&prefs, Duration::from_secs(301), 4, true),
            1800
        );
        let zero = Preferences {
            poll_interval_seconds: 0,
            ..prefs
        };
        assert_eq!(poll_interval(&zero, Duration::ZERO, 0, false), 5);
    }

    #[tokio::test(start_paused = true)]
    async fn low_power_mode_stretches_the_poll_delay() {
        let engine = fixture();
        engine.set_active(true);
        let base = engine.0.state.lock().await.stored.preferences.poll_interval_seconds;
        engine.set_low_power(true);
        let (tick, mut ticks) = tokio::sync::mpsc::unbounded_channel();
        let start = tokio::time::Instant::now();
        tokio::spawn({
            let engine = engine.clone();
            async move {
                engine
                    .poll_inbox(|| async { tick.send(start.elapsed()).unwrap() })
                    .await;
            }
        });
        assert_eq!(ticks.recv().await, Some(Duration::ZERO));
        assert_eq!(ticks.recv().await, Some(Duration::from_secs(base * 4)));
    }

    #[tokio::test(start_paused = true)]
    async fn app_activity_selects_the_next_delay_and_resume_wakes_the_poll() {
        use tokio::time::{advance, Instant};

        let engine = fixture();
        engine.set_active(true);
        engine.set_suspended(true);
        engine.set_suspended(false);
        let (tick, mut ticks) = tokio::sync::mpsc::unbounded_channel();
        let start = Instant::now();
        let poll = tokio::spawn({
            let engine = engine.clone();
            async move {
                engine
                    .poll_inbox(|| async { tick.send(start.elapsed()).unwrap() })
                    .await;
            }
        });
        assert_eq!(ticks.recv().await, Some(Duration::ZERO));
        advance(Duration::from_secs(25)).await;
        engine.set_active(false);
        for seconds in [90, 180, 270, 360] {
            assert_eq!(ticks.recv().await, Some(Duration::from_secs(seconds)));
            // Duplicate native inactive events must preserve the original timestamp.
            engine.set_active(false);
        }
        advance(Duration::from_secs(1)).await;
        engine.set_active(true);
        assert!(ticks.try_recv().is_err());
        assert_eq!(ticks.recv().await, Some(Duration::from_secs(960)));
        assert_eq!(ticks.recv().await, Some(Duration::from_secs(1050)));

        engine.set_suspended(true);
        advance(Duration::from_secs(95)).await;
        tokio::task::yield_now().await;
        assert!(ticks.try_recv().is_err());
        engine.set_suspended(false);
        assert_eq!(ticks.recv().await, Some(Duration::from_secs(1145)));
        engine.set_suspended(false);
        assert_eq!(ticks.recv().await, Some(Duration::from_secs(1235)));
        poll.abort();
        assert!(poll.await.unwrap_err().is_cancelled());
    }

    #[tokio::test]
    async fn changed_paths_load_for_covered_rows_and_last_until_the_revision_moves() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        let account = &fixture.account;
        let wanted = |state: &State| paths_wanted(state, now()).iter().map(|(_, _, pulls)| pulls.len()).sum::<usize>();
        let repo = {
            let mut state = engine.0.state.lock().await;
            let pr = &mut state.stored.pull_requests[0];
            pr.node_id = "node".into();
            let repo = pr.repo.clone();
            assert_eq!(wanted(&state), 0, "nothing is read without a rule");
            repo
        };
        let rule = |repo: &str| json!({"preferences":{"pathRules":[{"name":"SQL","patterns":["*.sql"],"repo":repo}]}});
        engine.save_settings(&rule("elsewhere/repo")).await.unwrap();
        assert_eq!(wanted(&*engine.0.state.lock().await), 0);
        engine.save_settings(&rule(&repo)).await.unwrap();
        assert_eq!(wanted(&*engine.0.state.lock().await), 1);

        let current = engine.0.state.lock().await.stored.pull_requests[0].clone();
        let epoch = engine.0.state.lock().await.account_epoch(&account.id);
        let paths = ChangedPaths { files: vec![("a.sql".into(), None)], complete: true };
        let moved = PullRequest { updated_sha: "older".into(), ..current.clone() };
        engine.save_changed_paths(account, epoch, vec![(moved, paths.clone())]).await;
        assert_eq!(wanted(&*engine.0.state.lock().await), 1, "paths for another revision are dropped");
        engine.save_changed_paths(account, epoch, vec![(current.clone(), paths.clone())]).await;
        assert_eq!(wanted(&*engine.0.state.lock().await), 0);
        assert_eq!(engine.0.storage.load().unwrap().pull_requests[0].changed_paths, Some(paths.clone()));

        let loaded = engine.0.state.lock().await.stored.pull_requests[0].clone();
        let mut synced = current.clone();
        synced.keep_changed_paths(&loaded);
        assert_eq!(synced.changed_paths, Some(paths));
        let mut pushed = PullRequest { updated_sha: "newer".into(), ..current };
        pushed.keep_changed_paths(&loaded);
        assert_eq!(pushed.changed_paths, None);
    }

    #[tokio::test]
    async fn a_path_search_asks_for_every_row() {
        let fixture = OfflineFixture::new();
        fixture.engine.0.state.lock().await.stored.pull_requests[0].node_id = "node".into();
        invoke(&fixture.engine, "snapshot", json!({"query":"touches:sql"})).await;
        assert!(paths_wanted(&*fixture.engine.0.state.lock().await, now()).is_empty());
        invoke(&fixture.engine, "snapshot", json!({"query":"-path:*.sql"})).await;
        assert_eq!(paths_wanted(&*fixture.engine.0.state.lock().await, now()).len(), 1);
    }

    #[test]
    fn same_pr_across_accounts_prefers_involvement_then_lowest_follower() {
        let pr = |id: &str, account: &str, url: &str, followed| PullRequest {
            id: id.into(),
            account_id: account.into(),
            url: url.into(),
            followed,
            ..Default::default()
        };
        let mut prs = vec![
            pr("follow-z", "z", "https://one.test/r/pull/1", true),
            pr("follow-a", "a", "https://one.test/r/pull/1", true),
            pr("follow-other", "a", "https://two.test/r/pull/1", true),
            pr("follow-involved", "a", "https://one.test/r/pull/2", true),
            pr("own", "z", "https://one.test/r/pull/2", false),
            pr("reviewer", "b", "https://one.test/r/pull/2", false),
        ];
        drop_redundant_follows(&mut prs);
        assert_eq!(
            prs.iter().map(|pr| pr.id.as_str()).collect::<Vec<_>>(),
            ["follow-a", "follow-other", "own", "reviewer"]
        );
    }

    fn sample_files() -> Vec<Value> {
        vec![json!({"path":"src/example.rs","status":"modified","patch":"@@ -1 +1 @@\n-old\n+new"})]
    }

    #[tokio::test]
    async fn demo_commit_scope_picks_a_file_from_the_sha() {
        let engine = fixture();
        let detail = invoke(&engine, "detail", json!({"id":"demo:101"})).await;
        let commit = invoke(
            &engine,
            "write",
            json!({"id":"demo:101","kind":"commitFiles","sha":"9c1f2ab3"}),
        )
        .await;
        let file = detail["files"]
            .as_array()
            .unwrap()
            .iter()
            .find(|file| file["path"] == "docs/sessions.md")
            .unwrap();
        assert_eq!(commit, json!([file]));
    }

    #[tokio::test]
    async fn rebuilds_demo_patch_on_demand_and_requires_exact_file_revision() {
        let engine = fixture();
        let detail = invoke(&engine, "detail", json!({"id":"demo:101"})).await;
        let schema = detail["files"]
            .as_array()
            .unwrap()
            .iter()
            .find(|file| file["path"] == "db/schema.rb")
            .unwrap();
        assert!(schema["patch"].is_null());
        let payload = json!({"id":"demo:101", "path":"db/schema.rb",
            "headSha":detail["pr"]["updatedSha"], "baseRef":detail["pr"]["baseRef"]});
        let result = invoke(&engine, "rebuiltPatch", payload.clone()).await;
        let patch = result["patch"].as_str().unwrap();
        assert!(patch.contains("-    t.string :token\n"));
        assert!(patch.contains("+    t.string :refresh_token\n+    t.datetime :refreshed_at\n"));
        let mut binary = payload.clone();
        binary["path"] = json!("docs/sessions.png");
        assert!(invoke(&engine, "rebuiltPatch", binary).await["patch"].is_null());
        let mut old = payload;
        old["headSha"] = json!("old");
        assert_eq!(
            engine.dispatch("rebuiltPatch", old).await.unwrap_err(),
            github::REVISION_CHANGED
        );
    }

    #[tokio::test]
    async fn previews_demo_image_and_markdown_through_authenticated_revision_entry_point() {
        let engine = fixture();
        let detail = invoke(&engine, "detail", json!({"id":"demo:101"})).await;
        let path = |path| {
            json!({"id":"demo:101","path":path,
            "headSha":detail["pr"]["updatedSha"],"baseRef":detail["pr"]["baseRef"]})
        };
        let png = invoke(&engine, "filePreview", path("docs/sessions.png")).await;
        assert_eq!(png["kind"], "image");
        assert_eq!(png["before"]["status"], "absent");
        assert_eq!(png["after"]["mime"], "image/png");
        assert!(png["after"]["base64"]
            .as_str()
            .unwrap()
            .starts_with("iVBOR"));
        let markdown = invoke(&engine, "filePreview", path("docs/sessions.md")).await;
        assert_eq!(markdown["kind"], "markdown");
        assert!(markdown["before"]["text"]
            .as_str()
            .unwrap()
            .contains("whenever it expires"));
        assert!(markdown["after"]["text"]
            .as_str()
            .unwrap()
            .contains("**once**"));
        assert!(invoke(&engine, "filePreview", path("other/file.md"))
            .await
            .is_null());
        assert!(invoke(&engine, "filePreview", path("db/schema.rb"))
            .await
            .is_null());
        let mut wrong_base = path("docs/sessions.md");
        wrong_base["baseRef"] = json!("fake");
        assert_eq!(
            engine
                .dispatch("filePreview", wrong_base)
                .await
                .unwrap_err(),
            github::REVISION_CHANGED
        );
    }

    #[tokio::test]
    async fn reads_context_at_the_requested_revision_without_blocking_writes() {
        let engine = fixture();
        let detail = invoke(&engine, "detail", json!({"id":"demo:101"})).await;
        let request = json!({
            "id":"demo:101", "path":"app/models/session_refresh.rb",
            "headSha":detail["pr"]["updatedSha"], "baseRef":detail["pr"]["baseRef"],
        });
        let _write = engine.0.write_gate.lock().await;
        let output = tokio::time::timeout(
            Duration::from_secs(1),
            invoke(&engine, "fileText", request.clone()),
        )
        .await
        .unwrap();
        let text = output.as_str().unwrap();
        assert_eq!(text.lines().nth(11), Some("  def initialize(store)"));
        assert_eq!(text.lines().nth(34), Some(""));
        assert!(text.contains("def expired?"));
        let mut wrong = request;
        wrong["headSha"] = json!("older");
        assert_eq!(
            engine.dispatch("fileText", wrong).await.unwrap_err(),
            github::REVISION_CHANGED
        );
    }

    #[tokio::test]
    async fn diff_indicators_read_revision_scoped_demo_fixtures_without_the_write_gate() {
        let engine = fixture();
        let failure = invoke(&engine, "detail", json!({"id":"demo:101"})).await;
        let conflict = invoke(&engine, "detail", json!({"id":"demo:103"})).await;
        let revision = |detail: &Value| {
            json!({
                "id":detail["pr"]["id"],
                "headSha":detail["pr"]["updatedSha"],
                "baseRef":detail["pr"]["baseRef"],
            })
        };
        let _write = engine.0.write_gate.lock().await;
        tokio::time::timeout(Duration::from_secs(1), async {
            let reports = invoke(&engine, "fileFailures", revision(&failure)).await;
            assert_eq!(reports.as_array().unwrap().len(), 1);
            assert_eq!(reports[0]["checkId"], "check-integration");
            assert!(reports[0]["excerpt"]
                .as_array()
                .unwrap()
                .iter()
                .any(|line| line.as_str().unwrap().contains("spec/session_spec.rb")));
            assert!(reports[0]["log"].is_null());
            assert_eq!(
                invoke(&engine, "baseChangedPaths", revision(&conflict)).await,
                json!([conflict["files"][0]["path"]])
            );
            assert_eq!(
                invoke(&engine, "baseChangedPaths", revision(&failure)).await,
                json!([])
            );
            let mut wrong = revision(&failure);
            wrong["baseRef"] = json!("different");
            assert_eq!(
                engine.dispatch("fileFailures", wrong).await.unwrap_err(),
                github::REVISION_CHANGED
            );
        })
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn demo_reviewer_requests_preserve_the_selected_actor_kind_and_refresh_the_roster() {
        let engine = fixture();
        let id = "demo:101";
        let query = |input| json!({"id":id,"kind":"searchReviewers","query":input});
        {
            let _write = engine.0.write_gate.lock().await;
            let team = tokio::time::timeout(
                Duration::from_secs(1),
                invoke(&engine, "write", query("dev")),
            )
            .await
            .unwrap();
            // The demo search offers users only; a team is still requestable directly below.
            assert_eq!(team, json!([]));
        }
        assert_eq!(invoke(&engine, "write", query("priya")).await, json!([]));
        let direct = json!({"id":id,"kind":"requestReview","login":"developers"});
        let user = json!({"id":id,"kind":"requestReview","users":["sam"]});
        assert_eq!(invoke(&engine, "write", user.clone()).await, json!(true));
        assert_eq!(invoke(&engine, "write", direct).await, json!(true));
        assert_eq!(invoke(&engine, "write", user).await, json!(true));
        assert!(engine
            .dispatch(
                "write",
                json!({"id":id,"kind":"requestReview","login":"missing"})
            )
            .await
            .is_err());
        let detail = invoke(&engine, "detail", json!({"id":id})).await;
        let reviewers = detail["reviewers"].as_array().unwrap();
        assert_eq!(
            reviewers
                .iter()
                .filter(|person| person["login"] == "sam")
                .count(),
            1
        );
        assert_eq!(
            reviewers
                .iter()
                .find(|person| person["login"] == "sam")
                .unwrap()["isTeam"],
            false
        );
        assert_eq!(
            reviewers
                .iter()
                .find(|person| person["login"] == "developers")
                .unwrap()["isTeam"],
            true
        );
    }

    #[tokio::test]
    async fn commit_context_requires_the_pr_commit_and_its_file_list() {
        let fixture = OfflineFixture::new();
        let sha = "1234567890123456789012345678901234567890";
        let other = "2334567890123456789012345678901234567890";
        fixture
            .fetch(json!({"commits":[{"oid":sha}]}), sample_files())
            .await;
        let request = json!({
            "id":fixture.pr.id, "path":"src/commit.rs",
            "headSha":fixture.pr.updated_sha, "baseRef":fixture.pr.base_ref,
        });
        let engine = &fixture.engine;
        assert!(engine
            .file_request(&request, Some(sha))
            .await
            .unwrap()
            .is_none());
        {
            let mut state = engine.0.state.lock().await;
            let same_file = json!([{"path":"src/commit.rs","status":"modified"}]);
            state
                .commit_files
                .insert((fixture.account.id.clone(), sha.into()), same_file.clone());
            state
                .commit_files
                .insert((fixture.account.id.clone(), other.into()), same_file);
        }
        assert!(engine.file_request(&request, None).await.unwrap().is_none());
        assert!(engine
            .file_request(&request, Some(other))
            .await
            .unwrap()
            .is_none());
        assert_eq!(
            engine
                .file_request(&request, Some(sha))
                .await
                .unwrap()
                .unwrap()
                .file["path"],
            "src/commit.rs"
        );
    }

    fn completed_checks() -> github::Checks {
        github::Checks {
            state: Some("open".into()),
            head_matches: true,
            runs: vec![json!({"id":"lint","name":"Lint","state":"success"})],
            count: Some(1),
            rollup: "success",
            unfinished: false,
        }
    }

    #[tokio::test]
    async fn selected_checks_start_watching_when_detail_sees_a_rerun_before_the_inbox() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        engine.0.state.lock().await.stored.pull_requests[0].checks = "success".into();
        invoke(engine, "select", fixture.payload()).await;
        assert!(engine.begin_check_request().await.is_none());

        let running = json!([{"id":"lint","name":"Lint","state":"queued"}]);
        fixture.fetch(json!({
            "checkRollup":"pending","checksUnfinished":true,"checks":running,"checkCount":1
        }), sample_files()).await;
        let request = engine.begin_check_request().await.unwrap();
        engine.finish_check_request(request, Ok(github::Checks {
            runs: running.as_array().unwrap().clone(),
            rollup: "pending",
            unfinished: true,
            ..completed_checks()
        })).await.unwrap();
        let snapshot = invoke(engine, "snapshot", json!({})).await;
        assert_eq!(snapshot["selectedChecks"]["rollup"], "pending");

        let request = engine.begin_check_request().await.unwrap();
        engine.finish_check_request(request, Ok(completed_checks())).await.unwrap();
        assert!(engine.begin_check_request().await.is_none());
    }

    #[tokio::test]
    async fn late_and_cached_details_keep_completed_assignee_edits() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        let stale = json!({"assignees": [], "errors": {}});
        fixture.fetch(stale.clone(), sample_files()).await;
        let (request, _) = engine.begin_detail(&fixture.pr).await.unwrap();
        let mut current = fixture.pr.clone();
        let people = vec![Assignee { login: "ada".into(), ..Assignee::default() }];
        set_pr_assignees(&mut current, people.clone());
        engine.0.state.lock().await.stored.pull_requests[0] = current.clone();

        let late = engine.finish_detail(&fixture.pr, request, Ok(stale), Ok(sample_files()), true)
            .await.unwrap();
        assert_eq!(late["assignees"], json!(people));
        let cached = engine.cached_detail(&current).await.unwrap();
        assert_eq!(cached["assignees"], json!(people));
        let (request, _) = engine.begin_detail(&current).await.unwrap();
        let failed = engine.finish_detail(&current, request, Err("offline".into()), Ok(sample_files()), true)
            .await.unwrap();
        assert_eq!(failed["errors"]["detail"], "offline");
        assert_eq!(failed["assignees"], json!(people));

        let (request, _) = engine.begin_detail(&current).await.unwrap();
        engine.finish_detail(&current, request, Ok(json!({"assignees": people})), Ok(sample_files()), true)
            .await.unwrap();
        set_pr_assignees(&mut current, vec![]);
        engine.0.state.lock().await.stored.pull_requests[0] = current.clone();
        assert_eq!(engine.cached_detail(&current).await.unwrap()["assignees"], json!([]));
    }

    #[tokio::test]
    async fn selected_check_updates_preserve_label_edits_and_replace_late_detail_checks() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        assert!(engine.begin_check_request().await.is_none());
        invoke(engine, "select", fixture.payload()).await;
        let request = engine.begin_check_request().await.unwrap();
        let (detail_request, _) = engine.begin_detail(&fixture.pr).await.unwrap();
        {
            let mut state = engine.0.state.lock().await;
            state.stored.pull_requests[0].labels = vec![Label {
                name: "security".into(),
                color: "ff0000".into(),
            }];
        }
        let (_, notice, refresh) = engine
            .finish_check_request(request, Ok(completed_checks()))
            .await
            .unwrap();
        assert!(refresh);
        assert!(notice.is_empty());
        assert!(engine.begin_check_request().await.is_none());
        let snapshot = invoke(engine, "snapshot", json!({})).await;
        assert_eq!(snapshot["selectedChecks"]["rollup"], "success");
        assert_eq!(snapshot["selectedChecks"]["checks"][0]["id"], "lint");
        let detail = engine
            .finish_detail(
                &fixture.pr,
                detail_request,
                Ok(json!({"checks":[{"state":"pending"}],"errors":{}})),
                Ok(sample_files()),
                true,
            )
            .await
            .unwrap();
        assert_eq!(detail["checks"][0]["state"], "success");
        assert_eq!(detail["labels"][0]["name"], "security");
        assert_eq!(
            detail["checkRevision"],
            snapshot["selectedChecks"]["revision"]
        );
    }

    #[tokio::test]
    async fn overlapping_check_and_inbox_polls_keep_the_longer_cooldown() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        invoke(engine, "select", fixture.payload()).await;
        let check = engine.begin_check_request().await.unwrap();
        let retry_at = now() + 300;
        let throttle = |deadline| github::ProviderFailure {
            retry_at: Some(deadline),
            ..github::ProviderFailure::from("Throttled".to_owned())
        };
        engine
            .finish_check_request(check, Err(throttle(retry_at)))
            .await;
        assert!(engine.begin_check_request().await.is_none());
        engine
            .finish_refresh(vec![(fixture.account.clone(), 0, Err(throttle(now() + 60)))])
            .await
            .unwrap_err();
        let state = engine.0.state.lock().await;
        assert_eq!(state.fetches[&fixture.account.id].retry_at, Some(retry_at));
        assert_eq!(state.stored.pull_requests, [fixture.pr.clone()]);
    }

    #[tokio::test]
    async fn in_flight_checks_cannot_cross_selection_sync_revision_or_account_boundaries() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        for boundary in ["selection", "sync", "head", "account"] {
            let request = {
                let mut state = engine.0.state.lock().await;
                state.stored.pull_requests[0] = fixture.pr.clone();
                state.select(Some(fixture.pr.id.clone()));
                drop(state);
                engine.begin_check_request().await.unwrap()
            };
            {
                let mut state = engine.0.state.lock().await;
                match boundary {
                    "selection" => {
                        state.select(None);
                        state.select(Some(fixture.pr.id.clone()));
                    }
                    "sync" => state.sync_epoch += 1,
                    "head" => state.stored.pull_requests[0].updated_sha = "new-head".into(),
                    "account" => state.invalidate_account(&fixture.account.id),
                    _ => unreachable!(),
                }
            }
            assert!(
                engine
                    .finish_check_request(request, Ok(completed_checks()))
                    .await
                    .is_none(),
                "{boundary}"
            );
            assert_eq!(
                engine.0.state.lock().await.stored.pull_requests[0].checks,
                "pending"
            );
        }
    }

    #[tokio::test]
    async fn newer_head_does_not_supply_checks_but_terminal_pr_state_requests_inbox_sync() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        invoke(engine, "select", fixture.payload()).await;
        let request = engine.begin_check_request().await.unwrap();
        let newer = github::Checks {
            state: Some("open".into()),
            head_matches: false,
            ..completed_checks()
        };
        assert!(engine.finish_check_request(request, Ok(newer)).await.is_none());
        let request = engine.begin_check_request().await.unwrap();
        let merged = github::Checks {
            state: Some("merged".into()),
            head_matches: false,
            ..completed_checks()
        };
        let (_, _, refresh) = engine.finish_check_request(request, Ok(merged)).await.unwrap();
        assert!(refresh);
        let snapshot = invoke(engine, "snapshot", json!({})).await;
        assert!(snapshot["selected"].is_null());
        assert!(snapshot["selectedChecks"].is_null());
        assert!(engine.pull_request(Some(&fixture.pr.id)).await.is_err());
        assert!(engine.begin_check_request().await.is_none());
    }

    #[tokio::test]
    async fn a_merge_found_in_detail_stays_hidden_when_another_account_returns_a_stale_row() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        invoke(engine, "select", fixture.payload()).await;
        {
            let mut state = engine.0.state.lock().await;
            let pending = MergeOutcome::Pending {
                uuid: uuid::Uuid::new_v4().to_string(),
            };
            state.stored.merge_requests.insert(
                fixture.pr.id.clone(),
                MergeAttempt {
                    attempt_id: uuid::Uuid::new_v4().to_string(),
                    host: fixture.account.host.clone(),
                    account_id: fixture.account.id.clone(),
                    repo: fixture.pr.repo.clone(),
                    number: fixture.pr.number,
                    node_id: fixture.pr.node_id.clone(),
                    head: fixture.pr.updated_sha.clone(),
                    outcome: pending.clone(),
                    affected: vec![fixture.pr.number],
                },
            );
            apply_merge_outcome(&mut state, &fixture.pr.id, pending);
        }
        assert!(fixture.fetch(json!({"state":"merged"}), vec![]).await.is_null());
        let snapshot = invoke(engine, "snapshot", json!({"phone":true})).await;
        assert!(snapshot["selected"].is_null());
        assert!(snapshot["toast"].is_null());

        let reopened = Engine::new(None, &fixture.root, false);
        let other = Account {
            id: "second-account".into(),
            ..fixture.account.clone()
        };
        let stale = PullRequest {
            id: "second-account:pr".into(),
            account_id: other.id.clone(),
            ..fixture.pr.clone()
        };
        reopened.0.state.lock().await.stored.accounts.push(other.clone());
        reopened
            .finish_refresh(vec![(
                other,
                0,
                Ok(github::Inbox {
                    merged_nodes: Default::default(),
                    pull_requests: vec![stale.clone()],
                    avatar_url: None,
                    omissions: Default::default(),
                    page_failure: None,
                    rate_limit: None,
                    unchanged: false,
                }),
            )])
            .await
            .unwrap();
        assert!(reopened.pull_request(Some(&stale.id)).await.is_err());
    }

    #[tokio::test]
    async fn serves_patches_after_relaunch_and_preserves_conversation_only_in_memory() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        assert!(invoke(engine, "cachedDetail", fixture.payload())
            .await
            .is_null());
        fixture
            .fetch(
                json!({"comments":[{"body":"In-memory only"}], "errors":{}}),
                sample_files(),
            )
            .await;
        let cached = invoke(engine, "cachedDetail", fixture.payload()).await;
        assert_eq!(cached["comments"][0]["body"], "In-memory only");
        assert_eq!(cached["files"], json!(sample_files()));
        let offline = invoke(engine, "detail", fixture.payload()).await;
        assert_eq!(offline["comments"][0]["body"], "In-memory only");

        let reopened = Engine::new(None, &fixture.root, false);
        let cached = invoke(&reopened, "cachedDetail", fixture.payload()).await;
        assert_eq!(cached["body"], "Saved description");
        assert!(cached["comments"].is_null());
        assert_eq!(cached["pr"]["updatedSha"], "first-head");
        assert_eq!(cached["files"], json!(sample_files()));
        assert!(cached["linear"].is_null());
        let offline = invoke(&reopened, "detail", fixture.payload()).await;
        assert_eq!(offline["files"], cached["files"]);
        assert!(offline["errors"]["detail"].is_string());
    }

    #[tokio::test]
    async fn diff_display_preferences_survive_relaunch() {
        let fixture = OfflineFixture::new();
        let settings = invoke(&fixture.engine, "settings", json!({})).await;
        assert_eq!(settings["preferences"]["hideTestFiles"], false);
        for patch in [
            json!({"wrapLongLines":true}),
            json!({"showWhitespaceChanges":false}),
            json!({"hideTestFiles":true}),
            json!({"diffFontSize":17}),
        ] {
            invoke(
                &fixture.engine,
                "saveSettings",
                json!({"preferences": patch}),
            )
            .await;
        }
        let reopened = Engine::new(None, &fixture.root, false);
        let settings = invoke(&reopened, "settings", json!({})).await;
        assert_eq!(settings["preferences"]["wrapLongLines"], true);
        assert_eq!(settings["preferences"]["showWhitespaceChanges"], false);
        assert_eq!(settings["preferences"]["hideTestFiles"], true);
        assert_eq!(settings["preferences"]["diffFontSize"].as_f64(), Some(17.0));
        let snapshot = invoke(&reopened, "snapshot", json!({})).await;
        assert_eq!(snapshot["diffPreferences"]["hideTestFiles"], true);
    }

    #[tokio::test]
    async fn bookmarks_follow_the_pr_and_path_across_a_push_and_relaunch() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        let path = "src/example.rs";
        assert_eq!(
            invoke(
                engine,
                "bookmark",
                json!({"id": fixture.pr.id, "path": path})
            )
            .await,
            true
        );
        let pushed = PullRequest {
            updated_sha: "new-head".into(),
            ..fixture.pr.clone()
        };
        let other = PullRequest {
            id: format!("{}:other", fixture.account.id),
            node_id: "other-node".into(),
            ..pushed.clone()
        };
        engine
            .finish_refresh(vec![(
                fixture.account.clone(),
                0,
                Ok(github::Inbox {
                    merged_nodes: Default::default(),
                    pull_requests: vec![pushed.clone(), other.clone()],
                    avatar_url: None,
                    omissions: Default::default(),
                    page_failure: None,
                    rate_limit: None,
                    unchanged: false,
                }),
            )])
            .await
            .unwrap();
        for pr in [&pushed, &other] {
            let (request, _) = engine.begin_detail(pr).await.unwrap();
            engine
                .finish_detail(pr, request, Ok(json!({})), Ok(sample_files()), true)
                .await
                .unwrap();
        }
        let updated = invoke(engine, "cachedDetail", fixture.payload()).await;
        assert_eq!(updated["pr"]["updatedSha"], "new-head");
        assert_eq!(updated["bookmarks"], json!([path]));

        let reopened = Engine::new(None, &fixture.root, false);
        let saved = invoke(&reopened, "cachedDetail", fixture.payload()).await;
        assert_eq!(saved["pr"]["updatedSha"], "new-head");
        assert_eq!(saved["files"], json!(sample_files()));
        assert_eq!(saved["bookmarks"], json!([path]));
        let unmarked = invoke(&reopened, "cachedDetail", json!({"id": other.id})).await;
        assert_eq!(unmarked["files"], saved["files"]);
        assert_eq!(unmarked["bookmarks"], json!([]));
    }

    #[tokio::test]
    async fn detail_slots_keep_only_the_newest_few() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        let prs: Vec<_> = (0..MAX_DETAILS + 3)
            .map(|n| PullRequest { id: format!("capped-{n}"), ..fixture.pr.clone() })
            .collect();
        {
            let mut state = engine.0.state.lock().await;
            let mut stored = state.stored.clone();
            stored.pull_requests = prs.clone();
            engine.commit(&mut state, stored).unwrap();
        }
        for pr in &prs {
            engine.begin_detail(pr).await.unwrap();
        }
        let state = engine.0.state.lock().await;
        assert_eq!(state.details.len(), MAX_DETAILS);
        assert!(state.details.contains_key("capped-10"));
        assert!(!state.details.contains_key("capped-0"));
    }

    #[tokio::test]
    async fn retargeting_and_force_push_reject_in_flight_diffs_and_isolate_revisions() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        fixture.fetch(json!({"errors":{}}), sample_files()).await;
        let mut old = fixture.pr.clone();
        for (head, base) in [("first-head", "release"), ("new-head", "release")] {
            let (request, _) = engine.begin_detail(&old).await.unwrap();
            let current = PullRequest {
                updated_sha: head.into(),
                base_ref: base.into(),
                ..old.clone()
            };
            {
                let mut state = engine.0.state.lock().await;
                let mut stored = state.stored.clone();
                stored.pull_requests = vec![current.clone()];
                engine.commit(&mut state, stored).unwrap();
            }
            assert!(engine
                .finish_detail(&old, request, Ok(json!({})), Ok(sample_files()), true)
                .await
                .is_err());
            assert!(invoke(engine, "cachedDetail", fixture.payload())
                .await
                .is_null());
            old = current;
        }
    }

    #[tokio::test]
    async fn sign_out_purges_all_revisions_and_rejects_in_flight_responses() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        let earlier = PullRequest {
            updated_sha: "earlier".into(),
            ..fixture.pr.clone()
        };
        engine
            .0
            .storage
            .save_files(&fixture.account, &earlier, &sample_files());
        fixture.fetch(json!({"errors":{}}), sample_files()).await;
        let (request, _) = engine.begin_detail(&fixture.pr).await.unwrap();
        let mut removed_credential = None;
        engine
            .account_change("removeAccount", &json!({"id": fixture.account.id}), |id| {
                removed_credential = Some(id.to_owned());
                Ok(())
            })
            .await
            .unwrap();
        assert_eq!(
            removed_credential.as_deref(),
            Some(fixture.account.id.as_str())
        );
        assert!(engine
            .finish_detail(
                &fixture.pr,
                request,
                Ok(json!({})),
                Ok(sample_files()),
                true
            )
            .await
            .is_err());
        assert!(engine
            .0
            .storage
            .load_files(&fixture.account, &earlier)
            .is_none());
        assert!(engine
            .0
            .storage
            .load_files(&fixture.account, &fixture.pr)
            .is_none());
        assert!(invoke(engine, "cachedDetail", fixture.payload())
            .await
            .is_null());
        assert!(engine.0.state.lock().await.details.is_empty());
    }

    #[tokio::test]
    async fn removing_a_paused_account_purges_its_records_and_keeps_the_other_account() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        let first = &fixture.account;
        let other = Account {
            id: format!("{}-other", first.id),
            login: "other-reviewer".into(),
            ..first.clone()
        };
        let make_pr = |account: &Account, node: &str| PullRequest {
            id: format!("{}#{node}", account.id),
            account_id: account.id.clone(),
            node_id: node.into(),
            repo: "example/project".into(),
            number: 101,
            ..fixture.pr.clone()
        };
        let pr = make_pr(first, "same-node");
        let aged_out = make_pr(first, "aged-out-node");
        let retained = make_pr(&other, "same-node");
        let retained_notice = format!("{}|comment|fixture", retained.id);
        let mut credentials = BTreeSet::from([first.id.clone(), other.id.clone()]);
        {
            let mut state = engine.0.state.lock().await;
            let mut candidate = state.stored.clone();
            candidate.accounts.push(other.clone());
            candidate.pull_requests = vec![pr.clone(), retained.clone()];
            for row in [&pr, &aged_out, &retained] {
                candidate
                    .bookmarks
                    .insert(row.id.clone(), BTreeSet::from(["private/path".into()]));
                candidate
                    .reviewed
                    .insert(row.id.clone(), ReviewMark::Legacy(row.updated_sha.clone()));
                candidate.suppressed.insert(row.id.clone(), i64::MAX);
                candidate
                    .notified
                    .push(format!("{}|comment|fixture", row.id));
            }
            engine.commit(&mut state, candidate).unwrap();
        }
        for row in [&pr, &retained] {
            let (request, _) = engine.begin_detail(row).await.unwrap();
            engine
                .finish_detail(
                    row,
                    request,
                    Ok(json!({"errors":{}})),
                    Ok(sample_files()),
                    true,
                )
                .await
                .unwrap();
        }
        engine
            .0
            .storage
            .save_files(first, &aged_out, &sample_files());
        let (old_request, _) = engine.begin_detail(&pr).await.unwrap();
        engine
            .persist_account_change(
                "toggleAccount",
                &json!({"id":first.id,"enabled":false}),
                |_| panic!("toggle removed a credential"),
            )
            .await
            .unwrap();
        let failed = engine
            .persist_account_change("removeAccount", &json!({"id":first.id}), |_| {
                Err("Keychain unavailable".into())
            })
            .await;
        assert_eq!(failed, Err("Keychain unavailable".into()));
        let before_retry = engine.0.storage.load().unwrap();
        assert!(before_retry
            .accounts
            .iter()
            .any(|account| account.id == first.id));
        assert!(before_retry.bookmarks.contains_key(&aged_out.id));
        assert_eq!(
            engine.0.storage.load_files(first, &aged_out),
            Some(sample_files())
        );
        engine
            .persist_account_change("removeAccount", &json!({"id":first.id}), |id| {
                assert!(credentials.remove(id));
                Ok(())
            })
            .await
            .unwrap();

        assert_eq!(credentials, BTreeSet::from([other.id.clone()]));
        let saved = engine.0.storage.load().unwrap();
        assert_eq!(saved.accounts, [other.clone()]);
        assert_eq!(saved.pull_requests, [retained.clone()]);
        assert_eq!(saved.bookmarks.keys().collect::<Vec<_>>(), [&retained.id]);
        assert_eq!(saved.reviewed.keys().collect::<Vec<_>>(), [&retained.id]);
        assert_eq!(saved.suppressed.keys().collect::<Vec<_>>(), [&retained.id]);
        assert_eq!(saved.notified, [retained_notice]);
        assert!(engine.0.storage.load_files(first, &pr).is_none());
        assert!(engine.0.storage.load_files(first, &aged_out).is_none());
        assert_eq!(
            engine.0.storage.load_files(&other, &retained),
            Some(sample_files())
        );
        assert!(engine
            .finish_detail(&pr, old_request, Ok(json!({})), Ok(sample_files()), true)
            .await
            .is_err());
        let state = engine.0.state.lock().await;
        assert_eq!(state.details.keys().collect::<Vec<_>>(), [&retained.id]);
    }

    #[tokio::test]
    async fn commit_patches_are_available_only_in_memory_and_for_the_enabled_account() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        let sha = "a".repeat(40);
        engine.0.state.lock().await.commit_files.insert(
            (fixture.account.id.clone(), sha.clone()),
            json!(sample_files()),
        );
        let payload = json!({"id":fixture.pr.id, "kind":"commitFiles", "sha":sha});
        assert_eq!(
            invoke(engine, "write", payload.clone()).await,
            json!(sample_files())
        );
        let reopened = Engine::new(None, &fixture.root, false);
        assert!(reopened.dispatch("write", payload.clone()).await.is_err());
        invoke(
            engine,
            "toggleAccount",
            json!({"id":fixture.account.id, "enabled":false}),
        )
        .await;
        assert!(engine.dispatch("write", payload).await.is_err());
        assert!(engine.0.state.lock().await.commit_files.is_empty());
    }

    #[tokio::test]
    async fn ignores_empty_pending_diff_and_late_detail_reply() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        let (older, _) = engine.begin_detail(&fixture.pr).await.unwrap();
        fixture
            .fetch(json!({"body":"Newest","errors":{}}), vec![])
            .await;
        assert!(engine
            .0
            .storage
            .load_files(&fixture.account, &fixture.pr)
            .is_none());
        engine
            .finish_detail(
                &fixture.pr,
                older,
                Ok(json!({"body":"Old"})),
                Ok(sample_files()),
                true,
            )
            .await
            .unwrap();
        let cached = invoke(engine, "cachedDetail", fixture.payload()).await;
        assert_eq!(cached["body"], "Newest");
        assert!(cached["files"].is_null());
    }

    #[tokio::test]
    async fn provider_revision_change_withdraws_the_provisional_cached_diff() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        fixture.fetch(json!({"errors":{}}), sample_files()).await;
        let (request, cached) = engine.begin_detail(&fixture.pr).await.unwrap();
        let response = engine
            .finish_detail(
                &fixture.pr,
                request,
                Err(github::REVISION_CHANGED.into()),
                Ok(cached.unwrap()),
                false,
            )
            .await
            .unwrap();
        assert!(response["files"].is_null());
        assert_eq!(response["errors"]["files"], github::REVISION_CHANGED);
        assert!(invoke(engine, "cachedDetail", fixture.payload())
            .await
            .is_null());
        let reopened = Engine::new(None, &fixture.root, false);
        assert!(invoke(&reopened, "cachedDetail", fixture.payload())
            .await
            .is_null());
    }

    #[tokio::test]
    async fn detail_files_answers_from_the_revision_cache_without_a_request() {
        let fixture = OfflineFixture::new();
        // The offline fixture has no token, so any request would fail.
        fixture.fetch(json!({"errors":{}}), sample_files()).await;
        assert_eq!(
            invoke(&fixture.engine, "detailFiles", fixture.payload()).await,
            json!(sample_files())
        );
        let reopened = Engine::new(None, &fixture.root, false);
        assert_eq!(
            invoke(&reopened, "detailFiles", fixture.payload()).await,
            json!(sample_files()),
            "the disk cache answers after a restart"
        );
        // The view names this revision: no sync, the cache answers.
        let mut current = fixture.payload();
        current["headSha"] = json!(fixture.pr.updated_sha);
        current["baseRef"] = json!(fixture.pr.base_ref);
        assert_eq!(invoke(&reopened, "detailFiles", current.clone()).await, json!(sample_files()));
        current["onlyMissing"] = json!(true);
        assert_eq!(invoke(&reopened, "detailFiles", current).await, Value::Null, "the detail carries cached files");
        // The view is ahead and a sync cannot catch the inbox up (no token here): the stored
        // row's files are never served for the newer revision.
        let mut ahead = fixture.payload();
        ahead["headSha"] = json!("pushed");
        ahead["baseRef"] = json!(fixture.pr.base_ref);
        assert_eq!(
            reopened.dispatch("detailFiles", ahead).await.unwrap_err(),
            github::REVISION_CHANGED
        );
        let pages: github::ConditionalPages = serde_json::from_value(json!({
            "scope:https://api.example.test/repos/o/r/labels":
                {"etag": "W/\"v1\"", "link": null, "body": [{"name": "bug"}]}
        }))
        .unwrap();
        reopened.0.storage.save_conditional(&pages).unwrap();
        assert_eq!(reopened.0.storage.load_conditional(), pages);
    }

    fn fixture() -> Engine {
        Engine::new(None, Path::new("."), true)
    }

    #[tokio::test]
    async fn a_revision_forces_one_sync_per_half_minute() {
        let engine = fixture();
        let pr = engine.0.state.lock().await.stored.pull_requests[0].clone();
        engine.begin_detail(&pr).await.unwrap();
        assert!(engine.claim_resync(&pr).await);
        assert!(!engine.claim_resync(&pr).await, "the UI's reload does not sync again");
        let mut pushed = pr.clone();
        pushed.updated_sha = "pushed".into();
        engine.begin_detail(&pushed).await.ok();
        assert!(engine.claim_resync(&pushed).await, "a new revision may sync");
    }

    #[tokio::test]
    async fn a_snapshot_the_ui_has_seen_answers_null_until_the_inbox_changes() {
        let engine = fixture();
        let first = invoke(&engine, "snapshot", json!({})).await;
        let seen = json!({"seen": first["stamp"]});
        assert!(invoke(&engine, "snapshot", seen.clone()).await.is_null());
        let id = engine.0.state.lock().await.stored.pull_requests[0].id.clone();
        invoke(&engine, "select", json!({"id": id})).await;
        let changed = invoke(&engine, "snapshot", seen).await;
        assert_eq!(changed["selected"], id);
        assert_ne!(changed["stamp"], first["stamp"]);
    }

    #[tokio::test]
    async fn a_sync_that_changed_nothing_saves_nothing_until_exit() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        let file = fixture.root.join("inbox.json");
        let sync = |pr: PullRequest| {
            let inbox = github::Inbox {
                merged_nodes: Default::default(),
                pull_requests: vec![pr],
                avatar_url: None,
                omissions: Default::default(),
                page_failure: None,
                rate_limit: None,
                unchanged: false,
            };
            engine.finish_refresh(vec![(fixture.account.clone(), 0, Ok(inbox))])
        };
        sync(fixture.pr.clone()).await.unwrap();
        fs::write(&file, "untouched").unwrap();
        sync(fixture.pr.clone()).await.unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"untouched", "an unchanged sync rewrote the inbox");
        engine.flush().await;
        let synced_at = engine.0.state.lock().await.stored.synced_at;
        assert!(synced_at.is_some());
        assert_eq!(engine.0.storage.load().unwrap().synced_at, synced_at);

        let renamed = PullRequest { title: "Renamed".into(), ..fixture.pr.clone() };
        sync(renamed.clone()).await.unwrap();
        assert_eq!(engine.0.storage.load().unwrap().pull_requests[0].title, "Renamed");

        // A save outside a sync fails: the next sync saves even though it changed nothing.
        fs::remove_file(&file).unwrap();
        fs::create_dir_all(file.join("blocker")).unwrap();
        let stored = engine.0.state.lock().await.stored.clone();
        assert!(engine.0.storage.save(&stored).is_err());
        fs::remove_dir_all(&file).unwrap();
        fs::write(&file, "untouched").unwrap();
        sync(renamed).await.unwrap();
        assert_ne!(
            fs::read(&file).unwrap(),
            b"untouched",
            "a failed save was not retried"
        );
    }

    #[tokio::test]
    async fn home_snapshot_counts_all_eligible_rows_and_shows_three_reviews_before_merges() {
        let engine = fixture();
        let mut state = engine.0.state.lock().await;
        let review = state
            .stored
            .pull_requests
            .iter()
            .find(|row| row.number == 107)
            .unwrap()
            .clone();
        let ready = state
            .stored
            .pull_requests
            .iter()
            .find(|row| row.number == 201)
            .unwrap()
            .clone();
        let mut followed = ready.clone();
        followed.id = "demo:401".into();
        followed.number = 401;
        followed.followed = true;
        followed.repo = "acme/following".into();
        state.stored.preferences.followed_repos = vec![followed.repo.clone()];
        state.stored.pull_requests = vec![review.clone(), ready.clone(), followed];
        state.stored.synced_at = Some(5_000);
        let snapshot = widget_snapshot(&state);
        assert_eq!(snapshot["waiting"], 2);
        assert_eq!(snapshot["readyToMerge"], 1);
        assert_eq!(snapshot["updatedAt"], 5_000);
        assert_eq!(snapshot["rows"][0]["id"], review.id);
        assert_eq!(snapshot["rows"][0]["repo"], "platform");
        assert_eq!(snapshot["rows"][1]["id"], ready.id);

        for number in 500..503 {
            let mut extra = review.clone();
            extra.id = format!("demo:{number}");
            extra.number = number;
            extra.head_ref.clear();
            state.stored.pull_requests.push(extra);
        }
        let crowded = widget_snapshot(&state);
        assert_eq!(crowded["waiting"], 5);
        assert_eq!(crowded["readyToMerge"], 1);
        let rows = crowded["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 3);
        assert!(rows.iter().all(|row| row["tier"] != 0));

        state.stored.pull_requests.clear();
        let empty = widget_snapshot(&state);
        assert_eq!(empty["waiting"], 0);
        assert_eq!(empty["updatedAt"], 5_000);
        state.stored.synced_at = None;
        assert!(widget_snapshot(&state).is_null());
        state.stored.synced_at = Some(5_000);
        state.stored.accounts[0].enabled = false;
        assert!(widget_snapshot(&state).is_null());
    }

    #[tokio::test]
    async fn expiration_preserves_the_running_owner_and_discards_uncommitted_refresh_results() {
        let engine = fixture();
        {
            let mut state = engine.0.state.lock().await;
            state.syncing = true;
            state.refreshed = false;
            state.stored.synced_at = Some(5_000);
        }
        let gate = engine.0.refresh_gate.lock().await;
        let (signal, expires) = oneshot::channel();
        signal.send(()).unwrap();
        assert!(engine.refresh_with_expiration(expires).await.is_err());
        assert!(engine.0.state.lock().await.syncing);

        let (signal, expires) = oneshot::channel();
        signal.send(()).unwrap();
        assert!(engine
            .finish_refresh_until(Vec::new(), Some(expires), true)
            .await
            .is_err());
        {
            let state = engine.0.state.lock().await;
            assert!(!state.syncing);
            assert!(!state.refreshed);
            assert_eq!(state.stored.synced_at, Some(5_000));
            assert_eq!(widget_snapshot(&state)["updatedAt"], 5_000);
        }
        drop(gate);
        engine.refresh().await.unwrap();
        assert_ne!(engine.0.state.lock().await.stored.synced_at, Some(5_000));
    }

    #[tokio::test]
    async fn refreshes_that_queue_together_share_one_run() {
        let engine = fixture();
        let gate = engine.0.refresh_gate.lock().await;
        let queued: Vec<_> = (0..3)
            .map(|_| {
                let engine = engine.clone();
                tokio::spawn(async move { engine.refresh().await })
            })
            .collect();
        tokio::time::sleep(Duration::from_millis(20)).await;
        drop(gate);
        for refresh in queued {
            refresh.await.unwrap().unwrap();
        }
        let shared = engine.0.refreshed_from.lock().unwrap().unwrap();
        // Another full refresh within the minute loads only what changed.
        engine.refresh().await.unwrap();
        assert_eq!(*engine.0.refreshed_from.lock().unwrap(), Some(shared));
        *engine.0.refreshed_from.lock().unwrap() = shared.checked_sub(FULL_REFRESH_GAP);
        engine.refresh().await.unwrap();
        assert!(engine.0.refreshed_from.lock().unwrap().unwrap() > shared);
    }

    #[tokio::test]
    async fn actions_close_together_share_one_refresh() {
        let engine = fixture();
        let pr = |id: &str| PullRequest { node_id: id.into(), ..PullRequest::default() };
        // The last action refresh was just now, so these wait and collect.
        *engine.0.touched_from.lock().unwrap() = Some(tokio::time::Instant::now());
        for id in ["a", "b", "a"] {
            engine.queue_action_refresh(&pr(id));
        }
        assert_eq!(*engine.0.touched.lock().unwrap(), HashSet::from(["a".into(), "b".into()]));
    }

    async fn invoke(engine: &Engine, command: &str, payload: Value) -> Value {
        engine
            .dispatch(command, payload)
            .await
            .unwrap_or_else(|error| panic!("{command}: {error}"))
    }

    fn bucket_ids(snapshot: &Value, bucket: &str) -> Vec<String> {
        snapshot["sections"][bucket]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|section| section["rows"].as_array().unwrap())
            .map(|row| row["id"].as_str().unwrap().to_owned())
            .collect()
    }

    #[tokio::test]
    async fn phone_tabs_split_drafts_by_author_with_matching_counts_and_link_destinations() {
        let engine = fixture();
        {
            let mut state = engine.0.state.lock().await;
            state.stored.accounts = vec![Account {
                login: "ada".into(),
                enabled: true,
                ..Default::default()
            }];
            state.stored.pull_requests = [
                ("mine", "example", "Ada", "Matching draft", false),
                ("other-org", "outside", "Ada", "Matching draft", false),
                ("filtered-out", "example", "Ada", "Different draft", false),
                ("other-author", "example", "Grace", "Matching draft", true),
            ]
            .into_iter()
            .map(|(id, owner, author, title, requested)| PullRequest {
                id: id.into(),
                owner: owner.into(),
                author: author.into(),
                title: title.into(),
                requested,
                rerequested: requested,
                draft: true,
                state: "open".into(),
                ..Default::default()
            })
            .collect();
        }

        let phone = json!({"phone": true, "scope": "only:example", "query": "matching"});
        let snapshot = invoke(&engine, "snapshot", phone.clone()).await;
        assert_eq!(bucket_ids(&snapshot, "mine"), ["mine"]);
        assert_eq!(bucket_ids(&snapshot, "watching"), ["other-author"]);
        assert!(bucket_ids(&snapshot, "drafts").is_empty());
        assert!(bucket_ids(&snapshot, "needsMyReview").is_empty());
        let counts = snapshot["buckets"].as_array().unwrap();
        for (tab, total, scoped_total) in [("mine", 3, 2), ("watching", 1, 1)] {
            let count = counts.iter().find(|count| count["id"] == tab).unwrap();
            assert_eq!(count["total"], total);
            assert_eq!(count["scopedTotal"], scoped_total);
            assert_eq!(count["shown"], 1);
        }

        for (id, tab) in [("mine", "mine"), ("other-author", "watching")] {
            invoke(
                &engine,
                "deepLink",
                json!({"url": format!("mergeright://pr/{id}")}),
            )
            .await;
            let linked = invoke(&engine, "snapshot", phone.clone()).await;
            assert_eq!(linked["openPR"], id);
            assert_eq!(linked["selectedRow"]["phoneTab"], tab);
        }

        let desktop = invoke(&engine, "snapshot", json!({})).await;
        assert_eq!(bucket_ids(&desktop, "drafts").len(), 4);
        assert!(bucket_ids(&desktop, "mine").is_empty());
        assert!(bucket_ids(&desktop, "watching").is_empty());
        assert_eq!(desktop["selectedBucket"], "drafts");
    }

    #[tokio::test]
    async fn row_mutes_normalize_identities_hide_only_matching_rows_and_undo() {
        let engine = fixture();
        let pr = |id: &str, repo: &str, author: &str, requested| PullRequest {
            id: id.into(),
            repo: repo.into(),
            author: author.into(),
            requested,
            state: "open".into(),
            checks: "success".into(),
            reviewer_count: 1,
            ..Default::default()
        };
        let baseline = [
            pr("target", "Example/Project", "Ada", false),
            pr("same-repo", "example/project", "Grace", false),
            pr("same-author", "example/other", "ada", false),
            pr("required", "Example/Project", "ADA", true),
            pr("unrelated", "example/other", "Lin", false),
        ];
        engine.0.state.lock().await.stored.pull_requests = baseline.to_vec();
        for (kind, settings_key, muted, visible) in [
            (
                "muteRepo",
                "mutedRepos",
                "example/project",
                ["same-author", "unrelated"],
            ),
            (
                "muteAuthor",
                "mutedAuthors",
                "ada",
                ["same-repo", "unrelated"],
            ),
        ] {
            invoke(&engine, kind, json!({"id":"target"})).await;
            let snapshot = invoke(&engine, "snapshot", json!({})).await;
            assert_eq!(bucket_ids(&snapshot, "watching"), visible);
            assert_eq!(bucket_ids(&snapshot, "needsMyReview"), ["required"]);
            assert_eq!(snapshot["toast"]["action"], "Undo");
            let settings = invoke(&engine, "settings", json!({})).await;
            assert_eq!(settings["preferences"][settings_key], json!([muted]));
            invoke(&engine, "toastAction", json!({})).await;
            let restored = invoke(&engine, "snapshot", json!({})).await;
            assert_eq!(
                bucket_ids(&restored, "watching"),
                ["same-author", "same-repo", "target", "unrelated"]
            );
            assert!(restored["toast"]["action"].is_null());
            assert_eq!(
                invoke(&engine, "settings", json!({})).await["preferences"][settings_key],
                json!([])
            );
        }

        // Older versions could keep the provider's mixed-case spelling in saved preferences.
        engine.0.state.lock().await.stored.preferences.muted_repos = vec!["EXAMPLE/Project".into()];
        invoke(&engine, "muteRepo", json!({"id":"required"})).await;
        assert_eq!(
            invoke(&engine, "settings", json!({})).await["preferences"]["mutedRepos"],
            json!(["EXAMPLE/Project"])
        );
        assert!(invoke(&engine, "snapshot", json!({})).await["toast"]["action"].is_null());
    }

    #[tokio::test]
    async fn overlapping_repositories_keep_their_actions_and_details_across_an_account_pause() {
        let engine = fixture();
        let accounts = ["alpha", "beta"].map(|id| Account {
            id: id.into(),
            host: "https://github.com".into(),
            login: id.into(),
            enabled: true,
            ..Default::default()
        });
        let prs = accounts.each_ref().map(|account| PullRequest {
            id: format!("{}#{}-node", account.id, account.id),
            account_id: account.id.clone(),
            node_id: format!("{}-node", account.id),
            repo: "example/project".into(),
            owner: "example".into(),
            number: 42,
            url: format!("{}/example/project/pull/42", account.host),
            updated_sha: "same-head".into(),
            base_ref: "main".into(),
            changed_files: 1,
            state: "open".into(),
            checks: "success".into(),
            requested: true,
            created: now() - 300,
            ..Default::default()
        });
        {
            let mut state = engine.0.state.lock().await;
            state.stored.accounts = accounts.to_vec();
            state.stored.pull_requests.clear();
        }
        let inbox = |index: usize, epoch| {
            (
                accounts[index].clone(),
                epoch,
                Ok(github::Inbox {
                    merged_nodes: Default::default(),
                    pull_requests: vec![prs[index].clone()],
                    avatar_url: None,
                    omissions: Default::default(),
                    page_failure: None,
                    rate_limit: None,
                    unchanged: false,
                }),
            )
        };
        engine
            .finish_refresh(vec![inbox(0, 0), inbox(1, 0)])
            .await
            .unwrap();
        for phone in [false, true] {
            let snapshot = invoke(
                &engine,
                "snapshot",
                json!({"phone":phone,"query":"repo:example/project"}),
            )
            .await;
            assert_eq!(
                bucket_ids(&snapshot, "needsMyReview"),
                [prs[0].id.as_str(), prs[1].id.as_str()]
            );
        }
        let path = "src/shared.rs";
        let patches = [
            json!({"path":path,"patch":"@@ -1 +1 @@\n-old\n+alpha"}),
            json!({"path":path,"patch":"@@ -1 +1 @@\n-old\n+beta"}),
        ];
        for (index, pr) in prs.iter().enumerate() {
            let (request, _) = engine.begin_detail(pr).await.unwrap();
            assert_eq!(request.account.host, accounts[index].host);
            engine
                .finish_detail(
                    pr,
                    request,
                    Ok(json!({"errors":{}})),
                    Ok(vec![patches[index].clone()]),
                    true,
                )
                .await
                .unwrap();
        }
        invoke(
            &engine,
            "select",
            json!({"id":prs[0].id,"bucket":"needsMyReview"}),
        )
        .await;
        invoke(&engine, "bookmark", json!({"path":path})).await;
        let first = invoke(&engine, "cachedDetail", json!({"id":prs[0].id})).await;
        let second = invoke(&engine, "cachedDetail", json!({"id":prs[1].id})).await;
        assert_eq!(first["files"][0], patches[0]);
        assert_eq!(second["files"][0], patches[1]);
        assert_eq!(first["bookmarks"], json!([path]));
        assert_eq!(second["bookmarks"], json!([]));

        let (stale_detail, _) = engine.begin_detail(&prs[0]).await.unwrap();
        engine
            .persist_account_change(
                "toggleAccount",
                &json!({"id":"alpha", "enabled":false}),
                |_| panic!("pausing should retain the credential"),
            )
            .await
            .unwrap();
        let paused = invoke(&engine, "snapshot", json!({})).await;
        assert_eq!(paused["enabledAccounts"], 1);
        assert_eq!(bucket_ids(&paused, "needsMyReview"), [prs[1].id.as_str()]);
        assert!(paused["selected"].is_null());
        assert!(invoke(&engine, "cachedDetail", json!({"id":prs[0].id}))
            .await
            .is_null());
        engine
            .finish_refresh(vec![inbox(0, 0), inbox(1, 0)])
            .await
            .unwrap();
        assert_eq!(
            bucket_ids(
                &invoke(&engine, "snapshot", json!({})).await,
                "needsMyReview"
            ),
            [prs[1].id.as_str()]
        );

        engine
            .persist_account_change(
                "toggleAccount",
                &json!({"id":"alpha", "enabled":true}),
                |_| panic!("resuming should retain the credential"),
            )
            .await
            .unwrap();
        engine.finish_refresh(vec![inbox(0, 0)]).await.unwrap();
        assert_eq!(
            bucket_ids(
                &invoke(&engine, "snapshot", json!({})).await,
                "needsMyReview"
            ),
            [prs[1].id.as_str()]
        );
        let epoch = engine.0.state.lock().await.account_epoch("alpha");
        engine
            .finish_refresh(vec![inbox(0, epoch), inbox(1, 0)])
            .await
            .unwrap();
        let resumed = invoke(&engine, "snapshot", json!({})).await;
        assert_eq!(resumed["enabledAccounts"], 2);
        assert_eq!(
            bucket_ids(&resumed, "needsMyReview"),
            [prs[0].id.as_str(), prs[1].id.as_str()]
        );
        assert!(engine
            .finish_detail(
                &prs[0],
                stale_detail,
                Ok(json!({"errors":{}})),
                Ok(vec![patches[0].clone()]),
                true
            )
            .await
            .is_err());
        let unchanged = invoke(&engine, "cachedDetail", json!({"id":prs[1].id})).await;
        assert_eq!(unchanged["files"], second["files"]);
        assert_eq!(unchanged["bookmarks"], json!([]));
    }

    #[tokio::test]
    async fn inbox_search_matches_fixtures_through_both_snapshot_entry_points() {
        let records: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/inbox-search.json")).unwrap();
        let engine = fixture();
        {
            let mut state = engine.0.state.lock().await;
            state.stored.preferences.hide_drafts = false;
            state.stored.pull_requests = serde_json::from_value(records["rows"].clone()).unwrap();
            state.linear_refs.insert(
                "https://github.com/example/web/pull/16".into(),
                TicketReference {
                    url: Some("https://linear.app/example/issue/LINK-77".into()),
                    expires: Instant::now() + Duration::from_secs(900),
                },
            );
        }
        for phone in [false, true] {
            for fixture in records["queries"].as_array().unwrap() {
                let query = fixture["query"].as_str().unwrap();
                let snapshot = invoke(
                    &engine,
                    "snapshot",
                    json!({"query":query, "scope":"all", "phone":phone}),
                )
                .await;
                let mut ids = triage::BUCKETS
                    .iter()
                    .flat_map(|(bucket, _)| bucket_ids(&snapshot, bucket))
                    .collect::<Vec<_>>();
                ids.sort_unstable();
                assert_eq!(json!(ids), fixture["ids"], "phone={phone}, query={query}");
            }
            let scoped = invoke(
                &engine,
                "snapshot",
                json!({"query":"head:other", "scope":"only:example", "phone":phone}),
            )
            .await;
            assert_eq!(scoped["searchValues"]["head"], json!(["feature/APP-42-tokens"]));
            assert_eq!(scoped["searchValues"]["label"], json!(["color tokens", "skip review"]));
        }
    }

    #[tokio::test]
    async fn successful_fixture_refresh_reranks_inboxes_and_updates_settings_sync_time() {
        let engine = fixture();
        let before = now() - 180;
        let account = demo::account();
        let mut prs = [1, 2].map(|number| PullRequest {
            id: format!("fixture:{number}"),
            account_id: account.id.clone(),
            number,
            created: before,
            updated: before,
            state: "open".into(),
            checks: "success".into(),
            requested: true,
            mergeable: true,
            ..Default::default()
        });
        {
            let mut state = engine.0.state.lock().await;
            state.stored.synced_at = Some(before);
            state.stored.pull_requests = prs.to_vec();
        }
        let initial = invoke(&engine, "snapshot", json!({})).await;
        assert_eq!(
            bucket_ids(&initial, "needsMyReview"),
            ["fixture:1", "fixture:2"]
        );
        assert_eq!(
            invoke(&engine, "settings", json!({})).await["syncedAt"],
            before
        );
        prs[1].labels.push(crate::model::Label {
            name: "urgent".into(),
            ..Default::default()
        });
        engine
            .finish_refresh(vec![(
                account,
                0,
                Ok(github::Inbox {
                    merged_nodes: Default::default(),
                    pull_requests: prs.into(),
                    avatar_url: None,
                    omissions: Default::default(),
                    page_failure: None,
                    rate_limit: None,
                    unchanged: false,
                }),
            )])
            .await
            .unwrap();
        let updated = invoke(&engine, "settings", json!({})).await;
        assert!(updated["syncedAt"].as_i64().unwrap() > before);
        for phone in [false, true] {
            let snapshot = invoke(&engine, "snapshot", json!({"phone":phone})).await;
            assert_eq!(
                bucket_ids(&snapshot, "needsMyReview"),
                ["fixture:2", "fixture:1"]
            );
            assert_eq!(snapshot["syncedAt"], updated["syncedAt"]);
        }
    }

    #[tokio::test]
    async fn custom_filters_survive_relaunch_and_can_be_applied_edited_and_deleted() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        let before = invoke(engine, "snapshot", json!({})).await;
        let builtins = before["filters"].as_array().unwrap();
        assert_eq!(builtins.len(), triage::BUILTIN_FILTERS.len());
        assert!(builtins.iter().all(|filter| filter["editable"] == false));

        for query in ["base:", "\"unfinished"] {
            assert!(engine
                .dispatch("saveFilter", json!({"name":"Main","query":query}))
                .await
                .is_err());
        }
        invoke(
            engine,
            "saveFilter",
            json!({"name":"Main branch","query":"base:main -is:draft"}),
        )
        .await;
        let reopened = Engine::new(None, &fixture.root, false);
        let snapshot = invoke(&reopened, "snapshot", json!({})).await;
        let filter = snapshot["filters"].as_array().unwrap().last().unwrap();
        let id = &filter["id"];
        assert_eq!(filter["name"], "Main branch");
        assert_eq!(filter["editable"], true);
        assert!(filter["icon"].is_null());
        let query = invoke(&reopened, "toggleFilter", json!({"id":id})).await;
        assert_eq!(query, "base:main -is:draft");
        let snapshot = invoke(&reopened, "snapshot", json!({"query":query,"phone":true})).await;
        assert_eq!(
            snapshot["filters"].as_array().unwrap().last().unwrap()["active"],
            true
        );

        invoke(
            &reopened,
            "saveFilter",
            json!({"id":id,"name":"Release branches","query":"base:release/*","icon":"branch"}),
        )
        .await;
        let reopened = Engine::new(None, &fixture.root, false);
        let stored = reopened.0.storage.load().unwrap();
        assert_eq!(stored.saved_filters[0].id, id.as_str().unwrap());
        assert_eq!(stored.saved_filters[0].query, "base:release/*");
        let snapshot = invoke(&reopened, "snapshot", json!({"phone":true})).await;
        assert_eq!(
            snapshot["filters"].as_array().unwrap().last().unwrap()["icon"],
            "branch"
        );
        invoke(
            &reopened,
            "saveFilter",
            json!({"id":id,"name":"Release branches","query":"base:release/*","icon":"bookmark"}),
        )
        .await;
        assert!(reopened.0.storage.load().unwrap().saved_filters[0]
            .icon
            .is_none());
        invoke(&reopened, "deleteFilter", json!({"id":id})).await;
        assert!(reopened.0.storage.load().unwrap().saved_filters.is_empty());
        assert_eq!(
            invoke(&reopened, "snapshot", json!({})).await["filters"],
            before["filters"]
        );
    }

    #[tokio::test]
    async fn hidden_builtin_filters_survive_relaunch_and_can_be_restored() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        let id = "builtin.failing";
        let before = invoke(engine, "snapshot", json!({})).await;
        invoke(
            engine,
            "setBuiltinFilterHidden",
            json!({"id":id,"hidden":true}),
        )
        .await;

        let reopened = Engine::new(None, &fixture.root, false);
        let snapshot = invoke(&reopened, "snapshot", json!({"query":"is:failing","phone":true})).await;
        assert_eq!(snapshot["filters"][0]["id"], id);
        assert_eq!(snapshot["filters"][0]["hidden"], true);
        assert_eq!(snapshot["filters"][0]["active"], true);
        assert_eq!(
            invoke(&reopened, "toggleFilter", json!({"id":id,"query":"is:failing"})).await,
            "is:failing"
        );

        invoke(
            &reopened,
            "setBuiltinFilterHidden",
            json!({"id":id,"hidden":false}),
        )
        .await;
        assert_eq!(
            invoke(&reopened, "snapshot", json!({})).await["filters"],
            before["filters"]
        );
        assert_eq!(
            invoke(&reopened, "toggleFilter", json!({"id":id})).await,
            "is:failing"
        );
    }

    #[tokio::test]
    async fn filter_order_persists_with_builtin_and_custom_filters_interleaved() {
        async fn filter_ids(engine: &Engine) -> Vec<String> {
            invoke(engine, "snapshot", json!({})).await["filters"]
                .as_array()
                .unwrap()
                .iter()
                .map(|filter| filter["id"].as_str().unwrap().to_owned())
                .collect()
        }

        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        let mut expected = filter_ids(engine).await;
        invoke(
            engine,
            "saveFilter",
            json!({"name":"Main branch","query":"base:main"}),
        )
        .await;
        let stored = engine.0.storage.load().unwrap();
        assert!(stored.filter_order.is_empty());
        let custom = &stored.saved_filters[0].id;
        expected.push(custom.clone());
        assert_eq!(filter_ids(engine).await, expected);

        let first = expected[0].clone();
        assert_eq!(
            invoke(engine, "moveFilter", json!({"id":first,"targetId":first})).await,
            false
        );
        assert!(engine
            .dispatch("moveFilter", json!({"id":first,"targetId":"missing"}))
            .await
            .is_err());
        invoke(
            engine,
            "moveFilter",
            json!({"id":custom,"targetId":expected[1]}),
        )
        .await;
        expected.pop();
        expected.insert(1, custom.clone());
        invoke(
            engine,
            "moveFilter",
            json!({"id":first,"targetId":expected[3]}),
        )
        .await;
        expected.remove(0);
        expected.insert(3, first);

        let reopened = Engine::new(None, &fixture.root, false);
        assert_eq!(filter_ids(&reopened).await, expected);
        assert_eq!(
            invoke(&reopened, "toggleFilter", json!({"id":custom})).await,
            "base:main"
        );
        invoke(&reopened, "deleteFilter", json!({"id":custom})).await;
        expected.retain(|id| id != custom);
        assert_eq!(reopened.0.storage.load().unwrap().filter_order, expected);
        assert_eq!(filter_ids(&reopened).await, expected);
        invoke(
            &reopened,
            "saveFilter",
            json!({"name":"Release branches","query":"base:release/*"}),
        )
        .await;
        let stored = reopened.0.storage.load().unwrap();
        expected.push(stored.saved_filters[0].id.clone());
        assert_eq!(filter_ids(&reopened).await, expected);
    }

    #[tokio::test]
    async fn file_list_width_saves_a_clamped_preference_instead_of_the_window_width() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        let first = invoke(engine, "snapshot", json!({})).await;
        assert_eq!(first["diffPreferences"]["fileListWidth"], 360.0);
        for (attempted, saved) in [(714.0, 600.0), (19.0, 128.0), (442.5, 442.5)] {
            let result = invoke(
                engine,
                "saveSettings",
                json!({"preferences":{"fileListWidth":attempted}}),
            )
            .await;
            assert_eq!(result["preferences"]["fileListWidth"], saved);
            assert_eq!(result["preferences"]["pollIntervalSeconds"], 90);
            let reopened = fixture.engine.0.storage.load().unwrap();
            assert_eq!(reopened.preferences.file_list_width, saved);
            let snapshot = invoke(engine, "snapshot", json!({})).await;
            assert_eq!(snapshot["diffPreferences"]["fileListWidth"], saved);
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn launch_at_login_restores_native_registration_when_saving_fails() {
        use std::cell::{Cell, RefCell};

        struct Scratch(std::path::PathBuf);
        impl Drop for Scratch {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }

        let scratch = Scratch(std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
        fs::create_dir(&scratch.0).unwrap();
        let root = scratch.0.join("data");
        let alias = scratch.0.join("alias");
        std::os::unix::fs::symlink(&root, &alias).unwrap();
        let disk = Storage::new(&root, false);

        for previous in [false, true] {
            let mut stored = Stored::default();
            stored.preferences.launch_at_login = previous;
            disk.save(&stored).unwrap();
            let before = fs::read(root.join("inbox.json")).unwrap();
            let mut engine = Engine::new(None, &alias, true);
            let core = Arc::get_mut(&mut engine.0).unwrap();
            core.demo = false;
            // The inbox loads through this alias, while the real writer rejects it.
            core.storage = Storage::new(&alias, false);
            core.state.get_mut().stored = core.storage.load().unwrap();

            let requested = !previous;
            let payload = json!({"preferences":{"launchAtLogin": requested}});
            for (native_before, refuse_restore) in
                [(previous, false), (requested, false), (previous, true)]
            {
                let native = Cell::new(native_before);
                let calls = RefCell::new(Vec::new());
                let error = engine
                    .save_settings_with_login_item(&payload, |enabled| {
                        calls.borrow_mut().push(enabled);
                        if native.get() == enabled {
                            return Err("System refused the duplicate change".into());
                        }
                        if refuse_restore && enabled == previous {
                            return Err("System refused the restore".into());
                        }
                        native.set(enabled);
                        Ok(())
                    })
                    .await
                    .unwrap_err();

                if native_before == requested {
                    assert_eq!(error, "System refused the duplicate change");
                    assert_eq!(*calls.borrow(), [requested]);
                } else {
                    assert!(error.starts_with("Could not save the local inbox:"));
                    assert_eq!(*calls.borrow(), [requested, previous]);
                    assert_eq!(
                        error.contains(
                            "Could not restore the macOS login item: System refused the restore"
                        ),
                        refuse_restore
                    );
                }
                assert_eq!(
                    native.get(),
                    if refuse_restore {
                        requested
                    } else {
                        native_before
                    }
                );
                assert_eq!(fs::read(root.join("inbox.json")).unwrap(), before);
                assert_eq!(
                    engine.settings().await["preferences"]["launchAtLogin"],
                    previous
                );
            }

            Arc::get_mut(&mut engine.0).unwrap().storage = Storage::new(&root, false);
            let native = Cell::new(previous);
            let updated = engine
                .save_settings_with_login_item(&payload, |enabled| {
                    assert_ne!(native.replace(enabled), enabled);
                    Ok(())
                })
                .await
                .unwrap();
            assert_eq!(updated["preferences"]["launchAtLogin"], requested);
            assert_eq!(disk.load().unwrap().preferences.launch_at_login, requested);
            assert_eq!(native.get(), requested);
        }
    }

    #[tokio::test]
    async fn saves_appearance_and_rejects_unknown_values() {
        let engine = fixture();
        let settings = invoke(&engine, "settings", json!({})).await;
        assert_eq!(settings["preferences"]["appearance"], "system");
        let payload = json!({"preferences":{"appearance":"dark"}});
        let dark = invoke(&engine, "saveSettings", payload).await;
        assert_eq!(dark["preferences"]["appearance"], "dark");
        let payload = json!({"preferences":{"appearance":"sepia"}});
        let bogus = invoke(&engine, "saveSettings", payload).await;
        assert_eq!(bogus["preferences"]["appearance"], "system");
    }

    #[tokio::test]
    async fn selects_and_searches_demo_pull_requests() {
        let engine = fixture();
        let inbox = invoke(&engine, "snapshot", json!({})).await;
        let review = bucket_ids(&inbox, "needsMyReview");
        assert_eq!(
            review,
            [
                "demo:107", "demo:109", "demo:106", "demo:105", "demo:108", "demo:104", "demo:102",
                "demo:110"
            ]
        );
        assert_eq!(inbox["tray"]["attentionCount"], 8);
        assert!(bucket_ids(&inbox, "following").is_empty());
        let settings = invoke(
            &engine,
            "saveSettings",
            json!({"preferences":{"followedRepos":["openkit/*"]}}),
        )
        .await;
        assert_eq!(
            settings["preferences"]["followedRepos"],
            json!(["openkit/*"])
        );
        let following = invoke(&engine, "snapshot", json!({})).await;
        assert_eq!(bucket_ids(&following, "following"), ["demo:402", "demo:403", "demo:401"]);
        // An unclaimed PR is held back while its checks run.
        assert!(!bucket_ids(&following, "needsMyReview").contains(&"demo:401".to_owned()));
        let search = invoke(
            &engine,
            "snapshot",
            json!({"query":"org:acme \"card numbers\""}),
        )
        .await;
        assert_eq!(bucket_ids(&search, "needsMyReview"), ["demo:107"]);
        invoke(
            &engine,
            "select",
            json!({"id":"demo:107","bucket":"needsMyReview"}),
        )
        .await;
        let detail = invoke(&engine, "detail", json!({})).await;
        assert_eq!(detail["pr"]["id"], "demo:107");
        assert_eq!(detail["files"][0]["path"], "Sources/Core/Scheduler.swift");
        assert!(detail["files"][0]["patch"]
            .as_str()
            .unwrap()
            .contains("+        let now = clock.now"));
        assert!(detail["linear"].is_null());
        let linked = invoke(&engine, "detail", json!({"id":"demo:101"})).await;
        assert_eq!(linked["linear"]["identifier"], "AUTH-42");
        assert_eq!(linked["ranked"]["phonePrimary"], "comment");
        assert_eq!(detail["ranked"]["phonePrimary"], "approve");
        assert_eq!(
            detail["ranked"]["rankExplanation"][0],
            "Needs my review: your review is requested."
        );
        assert!(linked["ranked"]["rankExplanation"][0]
            .as_str()
            .unwrap()
            .starts_with("Watching: "));
        assert_eq!(linked["preferences"]["firstDetailTab"], "ticket");
    }

    #[tokio::test]
    async fn scoped_inbox_updates_shown_actions_and_keeps_an_empty_scope_selectable() {
        let engine = fixture();
        invoke(&engine, "select", json!({"id":"demo:107"})).await;
        let hidden_by_search = invoke(&engine, "snapshot", json!({"query":"no matches"})).await;
        assert!(bucket_ids(&hidden_by_search, "needsMyReview").is_empty());
        assert_eq!(hidden_by_search["selected"], "demo:107");
        let replay = |scope| json!({"scope":scope,"query":"ORG:ACME author:ada is:blocked \"card numbers\""});
        let matching = invoke(&engine, "snapshot", replay("only:ACME")).await;
        assert_eq!(bucket_ids(&matching, "needsMyReview"), ["demo:107"]);
        let bucket = |snapshot: &Value| {
            snapshot["buckets"]
                .as_array()
                .unwrap()
                .iter()
                .find(|bucket| bucket["id"] == "needsMyReview")
                .unwrap()
                .clone()
        };
        assert_eq!(bucket(&matching)["shown"], 1);
        assert_eq!(
            bucket(&matching)["total"],
            matching["tray"]["attentionCount"]
        );
        assert!(matching["owners"]
            .as_array()
            .unwrap()
            .contains(&json!("ACME")));

        let empty = invoke(&engine, "snapshot", replay("only:Former")).await;
        assert!(bucket_ids(&empty, "needsMyReview").is_empty());
        assert!(empty["selected"].is_null());
        assert_eq!(bucket(&empty)["shown"], 0);
        assert_eq!(bucket(&empty)["total"], bucket(&matching)["total"]);
        assert!(empty["owners"]
            .as_array()
            .unwrap()
            .contains(&json!("Former")));
    }

    #[tokio::test]
    async fn label_edits_update_repository_choices_pr_details_and_review_history() {
        let engine = fixture();
        let id = "demo:101";
        invoke(&engine, "select", json!({"id":id})).await;
        let initial = invoke(&engine, "detail", json!({"id":id})).await;
        assert_eq!(initial["linear"]["identifier"], "AUTH-42");
        let create = json!({"id":id, "kind":"createAndApplyLabel", "name":"Review queue"});
        let choices = invoke(&engine, "write", create.clone()).await;
        let added = choices
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["name"] == "Review queue")
            .unwrap();
        assert_eq!(added["color"], "ededed");
        assert_eq!(added["applied"], true);
        invoke(&engine, "write", create).await;
        let label_id = &added["id"];
        let remove = json!({"id":id, "kind":"setLabel", "labelId":label_id, "applied":false});
        invoke(&engine, "write", remove.clone()).await;
        invoke(&engine, "write", remove).await;
        let same_repo = invoke(
            &engine,
            "write",
            json!({"id":"demo:107","kind":"labelChoices"}),
        )
        .await;
        assert!(same_repo
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["id"] == *label_id && c["applied"] == false));
        let other_repo = invoke(
            &engine,
            "write",
            json!({"id":"demo:102","kind":"labelChoices"}),
        )
        .await;
        assert!(other_repo
            .as_array()
            .unwrap()
            .iter()
            .all(|c| c["id"] != *label_id));
        assert!(engine
            .dispatch(
                "write",
                json!({"id":id,"kind":"createAndApplyLabel","name":"REVIEW QUEUE"})
            )
            .await
            .is_err());
        invoke(
            &engine,
            "write",
            json!({"id":id,"kind":"setLabel","labelId":label_id,"applied":true}),
        )
        .await;
        let path = &initial["files"][0]["path"];
        invoke(
            &engine,
            "write",
            json!({"id":id,"kind":"review","event":"COMMENT","comments":[
                {"path":path,"side":"RIGHT","line":3,"body":"Check the fallback"}
            ]}),
        )
        .await;
        invoke(&engine, "select", json!({"id":"demo:107"})).await;
        invoke(&engine, "select", json!({"id":id})).await;
        let detail = invoke(&engine, "detail", json!({})).await;
        assert!(detail["pr"]["labels"]
            .as_array()
            .unwrap()
            .iter()
            .any(|l| l["name"] == "Review queue"));
        let timeline = detail["timeline"].as_array().unwrap();
        let edits: Vec<_> = timeline
            .iter()
            .filter(|e| e["label"]["name"] == "Review queue")
            .map(|e| e["__typename"].as_str().unwrap())
            .collect();
        assert_eq!(edits, ["LabeledEvent", "UnlabeledEvent", "LabeledEvent"]);
        assert!(detail["threads"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["path"] == *path
                && t["side"] == "RIGHT"
                && t["line"] == 3
                && t["comments"][0]["body"] == "Check the fallback"));
    }

    #[tokio::test]
    async fn linear_issue_edits_keep_unrelated_labels_subscribers_and_thread_history() {
        let engine = fixture();
        let write = |kind: &str, fields: Value| {
            let mut payload = json!({"kind":kind,"id":"demo:101","ticketId":"demo-issue"});
            payload
                .as_object_mut()
                .unwrap()
                .extend(fields.as_object().unwrap().clone());
            payload
        };
        let update = write(
            "linear:update",
            json!({"input":{"addedLabelIds":["l-feat"],"removedLabelIds":["l-bug"],"removedReleaseIds":["r1"],"addedReleaseIds":["r2"],"assigneeId":null,"stateId":"s4"}}),
        );
        invoke(&engine, "write", update).await;
        invoke(
            &engine,
            "write",
            write("linear:unsubscribe", json!({"userId":"g1"})),
        )
        .await;
        invoke(
            &engine,
            "write",
            write(
                "linear:comment",
                json!({"body":"Verified on two tabs.","parentId":"c1"}),
            ),
        )
        .await;
        let broken = write(
            "linear:update",
            json!({"input":{"addedReleaseIds":["r1"],"stateId":"unknown"}}),
        );
        assert!(engine.dispatch("write", broken).await.is_err());
        let other = json!({"kind":"linear:comment","id":"demo:107","ticketId":"demo-issue","body":"Wrong PR"});
        assert!(engine.dispatch("write", other).await.is_err());
        let detail = invoke(&engine, "detail", json!({"id":"demo:101"})).await;
        let issue = &detail["linear"];
        let labels: Vec<_> = issue["labels"]["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|label| label["id"].as_str().unwrap())
            .collect();
        assert_eq!(labels, ["l-billing", "l-web", "l-feat"]);
        assert_eq!(issue["labels"]["nodes"][2]["parent"]["name"], "Issue Type");
        assert_eq!(issue["releases"]["nodes"].as_array().unwrap().len(), 1);
        assert_eq!(issue["releases"]["nodes"][0]["id"], "r2");
        assert!(issue["assignee"].is_null());
        assert_eq!(issue["state"]["type"], "completed");
        assert_eq!(issue["subscribers"]["nodes"].as_array().unwrap().len(), 3);
        assert_eq!(
            issue["comments"]["nodes"]
                .as_array()
                .unwrap()
                .last()
                .unwrap()["parentId"],
            "c1"
        );
    }

    #[tokio::test]
    async fn re_request_planning_respects_preference_and_head() {
        let engine = fixture();
        let mut state = engine.0.state.lock().await;
        let pr = state
            .stored
            .pull_requests
            .iter_mut()
            .find(|pr| pr.number == 201)
            .unwrap();
        pr.stale_reviewers = vec!["Kim".into()];
        let accounts = BTreeSet::from(["demo".to_owned()]);
        state.stored.preferences.re_request_stale_reviews = false;
        assert!(plan_stale_requests(&mut state, &accounts).is_empty());
        state.stored.preferences.re_request_stale_reviews = true;
        assert_eq!(plan_stale_requests(&mut state, &accounts)[0].1, ["Kim"]);
        assert!(plan_stale_requests(&mut state, &accounts).is_empty());
        state
            .stored
            .pull_requests
            .iter_mut()
            .find(|pr| pr.number == 201)
            .unwrap()
            .updated_sha = "new-head".into();
        assert_eq!(plan_stale_requests(&mut state, &accounts).len(), 1);
    }

    #[tokio::test]
    async fn an_unreadable_inbox_stays_intact_through_refresh_and_settings() {
        let fixture = OfflineFixture::new();
        let root = &fixture.root;
        let path = root.join("inbox.json");
        let original = br#"{"accounts":[{"id":"fixture"}],"pullRequests":["#;
        fs::write(&path, original).unwrap();

        let engine = Engine::new(None, root, false);
        let snapshot = engine.snapshot(&json!({})).await;
        let error = snapshot["storageError"].as_str().unwrap();
        assert!(error.contains("Could not read the local inbox"));
        assert_eq!(engine.refresh().await.unwrap_err(), error);
        assert_eq!(
            engine
                .save_settings_with_login_item(
                    &json!({"preferences":{"launchAtLogin":true}}),
                    |_| { panic!("unavailable storage must not change native registration") }
                )
                .await
                .unwrap_err(),
            error
        );
        assert_eq!(
            engine
                .dispatch("configureLinear", json!({}))
                .await
                .unwrap_err(),
            error
        );
        assert_eq!(fs::read(&path).unwrap(), original);

        fs::write(&path, br#"{"preferences":{"wrapLongLines":true}}"#).unwrap();
        let reopened = Engine::new(None, root, false);
        assert!(reopened.0.storage.read_error().is_none());
        assert!(
            reopened
                .0
                .state
                .lock()
                .await
                .stored
                .preferences
                .wrap_long_lines
        );
        // Settings saved before the Appearance option existed follow the system.
        assert_eq!(
            reopened.0.state.lock().await.stored.preferences.appearance,
            "system"
        );
        reopened.refresh().await.unwrap();
    }

    #[tokio::test]
    async fn a_deep_link_selects_a_pull_request_from_an_unselected_inbox() {
        let engine = fixture();
        let snapshot = invoke(&engine, "snapshot", json!({})).await;
        assert!(snapshot["selected"].is_null());

        invoke(
            &engine,
            "deepLink",
            json!({"url":"mergeright://pr/demo%3A201"}),
        )
        .await;
        let snapshot = invoke(&engine, "snapshot", json!({})).await;
        assert_eq!(snapshot["selected"], "demo:201");
        assert_eq!(snapshot["selectedBucket"], "mine");
        assert_eq!(snapshot["openPR"], "demo:201");
        invoke(&engine, "ackLink", json!({"serial":snapshot["openSerial"]})).await;
        let snapshot = invoke(&engine, "snapshot", json!({})).await;
        assert_eq!(snapshot["selected"], "demo:201");
        assert!(snapshot["openPR"].is_null());
    }

    #[tokio::test]
    async fn widget_link_resolves_the_exact_account_and_node() {
        let engine = fixture();
        let node = "PR_abc/+=";
        let account = |id: &str, host: &str| Account {
            id: id.into(),
            host: host.into(),
            login: "Viewer".into(),
            enabled: true,
            ..Default::default()
        };
        let mut primary = demo::pull_requests()
            .into_iter()
            .find(|pr| pr.number == 107)
            .unwrap();
        primary.account_id = "new-id".into();
        primary.id = format!("new-id#{node}");
        primary.node_id = node.into();
        let mut other = primary.clone();
        other.id = format!("other-id#{node}");
        other.account_id = "other-id".into();
        {
            let mut state = engine.0.state.lock().await;
            state.stored.accounts = vec![
                account("other-id", "https://other.example.test"),
                account("new-id", "https://forge.example.test"),
            ];
            state.stored.pull_requests = vec![other, primary];
        }
        // The link leaves the slash in the node ID unescaped, as a path separator.
        let link = "mergeright://pr/github%7Cforge.example.test%7Cviewer%23PR_abc/+=";
        let absent = invoke(&engine, "snapshot", json!({})).await;
        assert!(absent["selected"].is_null());
        invoke(&engine, "deepLink", json!({"url": format!("{link}x")})).await;
        let missing = invoke(&engine, "snapshot", json!({})).await;
        assert!(missing["selected"].is_null());
        assert_eq!(
            missing["toast"]["text"],
            "That pull request isn't in your inbox."
        );

        invoke(&engine, "deepLink", json!({"url": link})).await;
        let opened = invoke(&engine, "snapshot", json!({})).await;
        assert_eq!(opened["openPR"], format!("new-id#{node}"));
        assert_eq!(opened["selectedBucket"], "needsMyReview");

        engine
            .0
            .state
            .lock()
            .await
            .stored
            .accounts
            .push(account("different-port", "https://forge.example.test:8443"));
        invoke(&engine, "deepLink", json!({"url": link})).await;
        let ambiguous = invoke(&engine, "snapshot", json!({})).await;
        assert_eq!(ambiguous["openSerial"], opened["openSerial"]);
        assert_eq!(
            ambiguous["toast"]["text"],
            "That pull request isn't in your inbox."
        );

        let address_link =
            Url::parse("mergeright://pr/github%7C2001:0db8::1%7Cviewer%23node").unwrap();
        let address_account = account("address-id", "https://[2001:db8::1]:8443");
        assert_eq!(
            legacy_pr_target(&address_link, &[address_account]),
            Some(("address-id".into(), "node".into()))
        );
    }

    #[tokio::test]
    async fn warm_link_takes_priority_over_an_older_tap_and_a_muted_target_leaves_it_open() {
        let engine = fixture();
        invoke(&engine, "select", json!({"id":"demo:107"})).await;
        let old = invoke(&engine, "snapshot", json!({})).await;
        invoke(
            &engine,
            "deepLink",
            json!({"url":"mergeright://pr/demo%3A201"}),
        )
        .await;
        let accepted = invoke(
            &engine,
            "select",
            json!({"id":"demo:107","openSerial":old["openSerial"]}),
        )
        .await;
        assert_eq!(accepted, false);
        let linked = invoke(
            &engine,
            "snapshot",
            json!({"query":"no matches","scope":"only:outside"}),
        )
        .await;
        assert_eq!(linked["selected"], "demo:201");
        assert_eq!(linked["openPR"], "demo:201");
        assert_eq!(linked["openPRScopeMismatch"], true);
        for phone in [false, true] {
            let inside = invoke(
                &engine,
                "snapshot",
                json!({"query":"no matches","scope":"only:ACME","phone":phone}),
            )
            .await;
            assert_eq!(inside["selected"], "demo:201");
            assert_eq!(inside["openPRScopeMismatch"], false);
            assert!(bucket_ids(&inside, "mine").is_empty());
        }

        engine
            .0
            .state
            .lock()
            .await
            .stored
            .preferences
            .muted_authors
            .push("dana".into());
        invoke(
            &engine,
            "deepLink",
            json!({"url":"mergeright://pr/demo%3A301"}),
        )
        .await;
        let unchanged = invoke(&engine, "snapshot", json!({})).await;
        assert_eq!(unchanged["selected"], "demo:201");
        assert_eq!(unchanged["openSerial"], linked["openSerial"]);
        assert_eq!(
            unchanged["toast"]["text"],
            "That pull request isn't in your inbox."
        );
    }

    #[tokio::test]
    async fn external_pr_links_require_the_open_host_and_an_empty_or_root_path() {
        let engine = fixture();
        let query = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("url", "https://github.com/acme/platform/pull/101")
            .finish();
        for (route, expected_pr) in [
            ("open", json!("demo:101")),
            ("open/", json!("demo:101")),
            ("other", Value::Null),
            ("open/x", Value::Null),
            ("open//", Value::Null),
        ] {
            let link = format!("mergeright://{route}?{query}");
            invoke(&engine, "deepLink", json!({"url":link})).await;
            let snapshot = invoke(&engine, "snapshot", json!({})).await;
            assert_eq!(snapshot["openPR"], expected_pr, "{link}");
            assert!(snapshot["toast"].is_null(), "{link}");
            invoke(&engine, "ackLink", json!({"serial":snapshot["openSerial"]})).await;
        }
    }

    #[tokio::test]
    async fn external_pr_link_is_ready_while_the_first_inbox_is_empty() {
        let fixture = OfflineFixture::new();
        let engine = &fixture.engine;
        {
            let mut state = engine.0.state.lock().await;
            state.stored.pull_requests.clear();
            state.syncing = true;
        }
        let link = "mergeright://open?url=https://github.com/owner/widgets/pull/42?search%3Da+b%26path%3Dx%252By%23discussion_r1";
        assert_eq!(
            external_link_target(&Url::parse(link).unwrap())
                .unwrap()
                .as_str(),
            "https://github.com/owner/widgets/pull/42?search=a+b&path=x%2By#discussion_r1"
        );
        invoke(engine, "deepLink", json!({"url":link})).await;
        assert!(engine.0.state.lock().await.pending_links.is_empty());
        let snapshot = invoke(engine, "snapshot", json!({})).await;
        assert!(snapshot["openPR"].is_null());
        assert!(snapshot["toast"].is_null());

        let link = format!("mergeright://pr/{}", fixture.pr.id);
        invoke(engine, "deepLink", json!({"url":link})).await;
        assert_eq!(engine.0.state.lock().await.pending_links.len(), 1);
    }

    #[test]
    fn open_links_allow_only_github_pull_requests_and_linear_issues() {
        let link = Url::parse("mergeright://open?url=https%3A%2F%2Fgithub.com%2Fowner%2Frepo%2Fpull%2F1%3Fsearch%3Da%2Bb%26encoded%3Dx%252By").unwrap();
        let target = external_link_target(&link).unwrap();
        assert!(is_supported_link_target(&target));
        assert_eq!(
            target.as_str(),
            "https://github.com/owner/repo/pull/1?search=a+b&encoded=x%2By"
        );
        for target in [
            "https://linear.app/example/issue/APP-42",
            "https://linear.app/example/issue/app-42/example-title?view=detail#comment-123",
            "https://linear.app/example/issue/0f1629c2-5eff-4059-86f7-eb089c06cd73",
        ] {
            let link = format!("mergeright://open?url={target}");
            let target = external_link_target(&Url::parse(&link).unwrap()).unwrap();
            assert!(is_supported_link_target(&target));
        }
        for target in [
            "http://github.com/owner/repo/pull/1",
            "https://github.com/owner/repo/issues/1",
            "https://github.com/owner/repo/pull/new",
            "https://github.com/owner/repo/pull/1/extra",
            "https://github.com.example.test/owner/repo/pull/1",
            "https://github.com:8443/owner/repo/pull/1",
            "https://app.asana.com/0/0/123",
            "https://linear.app/example/project/example-title",
            "https://linear.app/example/issue/not-an-identifier",
            "https://linear.app/example/issue/APP-42/title/extra",
            "https://linear.app.example.test/example/issue/APP-42",
        ] {
            let link = format!("mergeright://open?url={target}");
            assert!(!external_link_target(&Url::parse(&link).unwrap())
                .as_ref()
                .is_some_and(is_supported_link_target));
        }
    }

    #[tokio::test]
    async fn a_linear_issue_link_opens_the_ticket_on_its_linked_pull_request() {
        let engine = fixture();
        invoke(
            &engine,
            "deepLink",
            json!({"url":"mergeright://open?url=https%3A%2F%2Flinear.app%2Facme%2Fissue%2Fauth-42%2Fissue-title"}),
        )
        .await;
        let linked = invoke(&engine, "snapshot", json!({})).await;
        assert_eq!(linked["openPR"], "demo:101");
        assert_eq!(linked["openTicket"], true);

        invoke(&engine, "ackLink", json!({"serial":linked["openSerial"]})).await;
        invoke(
            &engine,
            "deepLink",
            json!({"url":"mergeright://open?url=https%3A%2F%2Flinear.app%2Fother%2Fissue%2FAUTH-42"}),
        )
        .await;
        let unmatched = invoke(&engine, "snapshot", json!({})).await;
        assert!(unmatched["openPR"].is_null());
        assert_eq!(unmatched["openTicket"], false);
    }

    #[test]
    fn pr_page_link_ignores_case_and_tabs_but_keeps_the_exact_number() {
        let pr = PullRequest {
            url: "https://github.com/acme/widgets/pull/12".into(),
            ..Default::default()
        };
        assert!(pr.matches_page(
            &Url::parse("https://github.com/Acme/WIDGETS/pull/12/files#discussion_r1").unwrap()
        ));
        assert!(!pr
            .matches_page(&Url::parse("https://github.com/Acme/WIDGETS/pull/123/files").unwrap()));
    }

    #[tokio::test]
    async fn phone_snapshot_keeps_the_selected_ranked_row_outside_inbox_filters() {
        let engine = fixture();
        invoke(&engine, "select", json!({"id":"demo:107"})).await;
        let phone = json!({"phone":true,"scope":"only:Former","query":"no matches"});
        let snapshot = invoke(&engine, "snapshot", phone.clone()).await;
        assert_eq!(snapshot["selected"], "demo:107");
        assert_eq!(snapshot["selectedRow"]["id"], "demo:107");
        assert_eq!(snapshot["selectedRow"]["bucket"], "needsMyReview");
        assert!(bucket_ids(&snapshot, "needsMyReview").is_empty());
        let review_count = snapshot["buckets"]
            .as_array()
            .unwrap()
            .iter()
            .find(|count| count["id"] == "needsMyReview")
            .unwrap();
        assert_eq!(review_count["scopedTotal"], 0);
        assert!(review_count["total"].as_u64().unwrap() > 0);
        assert!(snapshot["recentWrites"].as_array().unwrap().is_empty());

        invoke(&engine, "write", json!({"id":"demo:107","kind":"close"})).await;
        let removed = invoke(&engine, "snapshot", phone).await;
        assert!(removed["selected"].is_null());
        assert!(removed["selectedRow"].is_null());
        assert_eq!(removed["recentWrites"], json!(["demo:107"]));
        let mac = invoke(&engine, "snapshot", json!({})).await;
        assert!(mac["selected"].is_null());
        assert_eq!(mac["recentWrites"], json!(["demo:107"]));
    }

    #[tokio::test]
    async fn carries_inline_comments_into_review_and_persists_bookmarks() {
        let engine = fixture();
        invoke(&engine, "select", json!({"id":"demo:107"})).await;
        assert_eq!(
            invoke(
                &engine,
                "bookmark",
                json!({"path":"Sources/Core/Scheduler.swift"})
            )
            .await,
            true
        );
        invoke(&engine, "write", json!({"kind":"review","event":"COMMENT","body":"One follow-up",
            "comments":[{"path":"Sources/Core/Scheduler.swift","line":3,"startLine":1,"side":"RIGHT","body":"Can we retry once?"}]})).await;
        let detail = invoke(&engine, "detail", json!({})).await;
        assert_eq!(detail["bookmarks"], json!(["Sources/Core/Scheduler.swift"]));
        assert_eq!(detail["comments"][0]["body"], "One follow-up");
        let thread = &detail["threads"][0];
        assert_eq!(thread["line"], 3);
        assert_eq!(thread["startLine"], 1);
        assert_eq!(thread["side"], "RIGHT");
        assert_eq!(thread["comments"][0]["body"], "Can we retry once?");
        invoke(
            &engine,
            "write",
            json!({"kind":"reply","threadId":thread["id"],"body":"Added a test"}),
        )
        .await;
        invoke(
            &engine,
            "write",
            json!({"kind":"resolveThread","threadId":thread["id"]}),
        )
        .await;
        let detail = invoke(&engine, "detail", json!({})).await;
        assert_eq!(detail["threads"][0]["comments"][1]["body"], "Added a test");
        assert_eq!(detail["threads"][0]["resolved"], true);
        assert_eq!(
            invoke(
                &engine,
                "bookmark",
                json!({"path":"Sources/Core/Scheduler.swift"})
            )
            .await,
            false
        );
    }

    #[tokio::test]
    async fn menu_bar_caps_actionable_ranked_rows_without_applying_inbox_filters() {
        let engine = fixture();
        let before = invoke(&engine, "snapshot", json!({})).await;
        {
            let mut state = engine.0.state.lock().await;
            for (number, first, count) in [(107, 701, 6), (203, 801, 6), (208, 950, 1)] {
                let template = state
                    .stored
                    .pull_requests
                    .iter()
                    .find(|pr| pr.number == number)
                    .unwrap()
                    .clone();
                for number in first..first + count {
                    let mut pr = template.clone();
                    pr.id = format!("demo:{number}");
                    pr.number = number;
                    pr.head_ref = format!("fixture/branch-{number}");
                    pr.url = format!("https://github.com/fixture/project/pull/{number}");
                    state.stored.pull_requests.push(pr);
                }
            }
        }
        let result = invoke(&engine, "snapshot", json!({})).await;
        let tray = &result["tray"];
        for count in ["needsReviewTotal", "mineTotal"] {
            assert_eq!(
                tray[count].as_u64().unwrap(),
                before["tray"][count].as_u64().unwrap() + 6
            );
        }
        assert_eq!(tray["needsReview"].as_array().unwrap().len(), 8);
        let mine = tray["mine"].as_array().unwrap();
        assert_eq!(mine.len(), 5);
        assert!(mine.iter().any(|row| row["id"] == "demo:201"));
        assert!(mine
            .iter()
            .any(|row| row["number"].as_u64().unwrap() >= 801));
        assert!(!mine.iter().any(|row| row["id"] == "demo:950"));
        let filtered = invoke(
            &engine,
            "snapshot",
            json!({"query":"no matching reviews","scope":"only:missing"}),
        )
        .await;
        assert_eq!(filtered["tray"], *tray);
    }

    #[tokio::test]
    async fn close_and_draft_write_the_selected_demo_pull_requests() {
        let engine = fixture();
        let other = "demo:107";
        let detail = invoke(&engine, "detail", json!({"id":other})).await;
        assert_eq!(detail["pr"]["mine"], false);
        assert_eq!(detail["canUpdate"], true);
        assert_eq!(detail["draft"], false);
        for (kind, draft, toast) in [
            ("draft", true, "Converted to draft"),
            ("ready", false, "Marked ready for review"),
        ] {
            assert_eq!(
                invoke(&engine, "write", json!({"id":other,"kind":kind})).await,
                true
            );
            let after = invoke(&engine, "detail", json!({"id":other})).await;
            assert_eq!(after["draft"], draft);
            let snapshot = invoke(&engine, "snapshot", json!({})).await;
            assert_eq!(snapshot["toast"]["text"], toast);
        }
        let followed = "demo:401";
        let detail = invoke(&engine, "detail", json!({"id":followed})).await;
        assert_eq!(detail["state"], "open");
        assert_eq!(detail["canUpdate"], false);
        assert_eq!(
            invoke(&engine, "write", json!({"id":followed,"kind":"close"})).await,
            true
        );
        assert!(engine.detail(&json!({"id":followed}), false).await.is_err());
        assert!(engine.detail(&json!({"id":other}), false).await.is_ok());
        let after = invoke(&engine, "snapshot", json!({})).await;
        assert_eq!(after["toast"]["text"], "Closed pull request");
    }

    #[tokio::test]
    async fn reviews_publish_the_summary_and_queued_anchors_together() {
        let id = "demo:107";
        let path = "Sources/Core/Scheduler.swift";
        for (event, body) in [
            ("APPROVE", "Approved with notes"),
            ("REQUEST_CHANGES", "Please revise the scheduler"),
            ("REQUEST_CHANGES", ""),
        ] {
            let engine = fixture();
            let before = invoke(&engine, "detail", json!({"id":id})).await;
            let error = engine
                .write(json!({"id":id,"kind":"review","event":"REQUEST_CHANGES","body":"  "}))
                .await
                .unwrap_err();
            assert_eq!(
                error,
                "Add a summary or an inline comment to request changes."
            );
            let result = invoke(
                &engine,
                "write",
                json!({"id":id,"kind":"review","event":event,"body":body,
                "head":before["pr"]["updatedSha"],"base":before["pr"]["baseRef"],
                "comments":[
                    {"path":path,"line":4,"startLine":2,"side":"LEFT","body":"Range"},
                    {"path":path,"line":9,"side":"RIGHT","body":"Inline"}
                ]}),
            )
            .await;
            if event == "APPROVE" {
                assert_eq!(result["queued"], true);
                let held = invoke(&engine, "detail", json!({"id":id})).await;
                assert_eq!(held["threads"], before["threads"]);
                assert_eq!(held["comments"], before["comments"]);
                engine.flush().await;
            } else {
                assert_eq!(result, true);
            }
            let after = invoke(&engine, "detail", json!({"id":id})).await;
            let threads = after["threads"].as_array().unwrap();
            let count = before["threads"].as_array().unwrap().len();
            assert_eq!(threads.len(), count + 2);
            for (thread, (line, start, side, text)) in threads[count..].iter().zip([
                (4, json!(2), "LEFT", "Range"),
                (9, Value::Null, "RIGHT", "Inline"),
            ]) {
                assert_eq!(thread["path"], path);
                assert_eq!(thread["line"], line);
                assert_eq!(thread["startLine"], start);
                assert_eq!(thread["side"], side);
                assert_eq!(thread["comments"][0]["body"], text);
            }
            let comments = after["comments"].as_array().unwrap();
            let count = before["comments"].as_array().unwrap().len();
            assert_eq!(comments.len(), count + usize::from(!body.is_empty()));
            if !body.is_empty() {
                assert_eq!(comments[count]["body"], body);
            }
        }
    }

    #[tokio::test]
    async fn stale_pending_review_does_not_restore_an_approved_head_to_the_queue() {
        let fixture = OfflineFixture::new();
        let mut stale = fixture.pr.clone();
        stale.review_pending = true;
        stale.viewer_review_state = "pending".into();
        {
            let mut state = fixture.engine.0.state.lock().await;
            state.stored.pull_requests[0].finish_review(true);
            state.stored.reviewed.insert(stale.id.clone(), ReviewMark::Recent {
                head: stale.updated_sha.clone(),
                until: now() + SEARCH_INDEX_GRACE,
            });
        }
        for new_head in [false, true] {
            if new_head {
                stale.updated_sha = "new-head".into();
            }
            let inbox = github::Inbox {
                merged_nodes: Default::default(),
                pull_requests: vec![stale.clone()],
                avatar_url: None,
                omissions: Default::default(),
                page_failure: None,
                rate_limit: None,
                unchanged: false,
            };
            fixture.engine.finish_refresh(vec![(fixture.account.clone(), 0, Ok(inbox))])
                .await.unwrap();
            let pr = fixture.engine.pull_request(Some(&stale.id)).await.unwrap();
            assert_eq!(pr.review_pending, new_head);
            assert_eq!(pr.viewer_review_state, if new_head { "pending" } else { "approved" });
        }
    }

    #[tokio::test]
    async fn approving_a_followed_pull_request_moves_it_to_watching() {
        let engine = fixture();
        let follow = json!({"preferences":{"followedRepos":["openkit/*"]}});
        invoke(&engine, "saveSettings", follow).await;
        let id = "demo:402".to_owned();
        let approve = json!({"id":"demo:402","kind":"review","event":"APPROVE"});
        invoke(&engine, "write", approve.clone()).await;
        let held = invoke(&engine, "snapshot", json!({})).await;
        assert!(!bucket_ids(&held, "following").contains(&id));
        assert!(!bucket_ids(&held, "watching").contains(&id));
        let phone = invoke(&engine, "snapshot", json!({"phone":true})).await;
        assert!(bucket_ids(&phone, "watching").contains(&id));

        invoke(&engine, "toastAction", json!({})).await;
        engine.flush().await;
        let undone = invoke(&engine, "snapshot", json!({})).await;
        assert!(bucket_ids(&undone, "following").contains(&id));

        invoke(&engine, "write", approve).await;
        engine.flush().await;
        let sent = invoke(&engine, "snapshot", json!({})).await;
        assert!(!bucket_ids(&sent, "following").contains(&id));
        assert!(bucket_ids(&sent, "watching").contains(&id));
    }

    #[tokio::test]
    async fn approvals_wait_for_undo_and_merges_leave_the_inbox() {
        let engine = fixture();
        {
            let mut state = engine.0.state.lock().await;
            let row = state
                .stored
                .pull_requests
                .iter_mut()
                .find(|pr| pr.id == "demo:107")
                .unwrap();
            row.review_pending = true;
            row.viewer_review_state = "pending".into();
        }
        let approve = json!({"id":"demo:107","kind":"review","event":"APPROVE"});
        assert_eq!(
            invoke(&engine, "write", approve.clone()).await["queued"],
            true
        );
        let held = invoke(&engine, "snapshot", json!({})).await;
        assert_eq!(held["toast"]["action"], "Undo");
        assert!(!bucket_ids(&held, "needsMyReview").contains(&"demo:107".into()));
        assert_eq!(held["heldApprovals"], json!(["demo:107"]));
        let queued = |snapshot: &Value| {
            snapshot["tray"]["needsReview"]
                .as_array()
                .unwrap()
                .iter()
                .any(|row| row["id"] == "demo:107")
        };
        assert!(!queued(&held));
        invoke(&engine, "toastAction", json!({})).await;
        engine.flush().await;
        let undone = invoke(&engine, "snapshot", json!({})).await;
        assert!(bucket_ids(&undone, "needsMyReview").contains(&"demo:107".into()));
        assert!(queued(&undone));
        assert_eq!(
            undone["tray"]["attentionCount"].as_u64().unwrap(),
            held["tray"]["attentionCount"].as_u64().unwrap() + 1
        );

        invoke(&engine, "write", approve).await;
        engine.flush().await;
        let approved = invoke(&engine, "snapshot", json!({})).await;
        assert!(!bucket_ids(&approved, "needsMyReview").contains(&"demo:107".into()));

        let reviewed = engine.pull_request(Some("demo:107")).await.unwrap();
        assert!(!reviewed.review_pending);
        assert_eq!(reviewed.viewer_review_state, "approved");

        invoke(
            &engine,
            "write",
            json!({"id":"demo:201","kind":"merge","method":"squash"}),
        )
        .await;
        let merged = invoke(&engine, "snapshot", json!({})).await;
        assert!(!bucket_ids(&merged, "mine").contains(&"demo:201".into()));
    }

    #[tokio::test]
    async fn merge_tracking_survives_reload_and_only_merged_suppresses_the_row() {
        let engine = fixture();
        let id = "demo:201";
        let pr = engine.pull_request(Some(id)).await.unwrap();
        let pending = MergeOutcome::Pending {
            uuid: uuid::Uuid::new_v4().to_string(),
        };
        {
            let mut state = engine.0.state.lock().await;
            state.stored.merge_requests.insert(
                id.into(),
                MergeAttempt {
                    attempt_id: uuid::Uuid::new_v4().to_string(),
                    host: "localhost".into(),
                    account_id: pr.account_id.clone(),
                    repo: pr.repo.clone(),
                    node_id: pr.node_id.clone(),
                    number: pr.number,
                    head: pr.updated_sha.clone(),
                    outcome: pending.clone(),
                    affected: vec![pr.number],
                },
            );
            state.stored = serde_json::from_value(json!(state.stored)).unwrap();
            state.stored.apply_merge_requests();
        }
        for outcome in [pending, MergeOutcome::Unknown, MergeOutcome::Enqueued] {
            {
                let mut state = engine.0.state.lock().await;
                apply_merge_outcome(&mut state, id, outcome.clone());
            }
            let result = invoke(
                &engine,
                "write",
                json!({"id":id,"kind":"merge","method":"squash"}),
            )
            .await;
            assert_eq!(result, json!(outcome));
            let row = engine.pull_request(Some(id)).await.unwrap();
            assert_eq!(triage::merge_status(&row)["final"], true);
        }
        let mut state = engine.0.state.lock().await;
        apply_merge_outcome(
            &mut state,
            id,
            MergeOutcome::Failed {
                message: "Required check failed".into(),
            },
        );
        assert!(state.stored.pull_requests.iter().any(|pr| pr.id == id));
        assert!(!state.stored.suppressed.contains_key(id));
        apply_merge_outcome(&mut state, id, MergeOutcome::Merged);
        assert!(state.stored.knows_merge(&pr));
        assert!(!state.stored.merge_requests.contains_key(id));
        assert!(!state.stored.pull_requests.iter().any(|pr| pr.id == id));
    }

    #[tokio::test(start_paused = true)]
    async fn held_approvals_report_their_outcome_and_undo_only_the_shown_toast() {
        let engine = fixture();
        let approve = json!({"id":"demo:107","kind":"review","event":"APPROVE"});

        // Undo cancels; the waiter hears it and a late waiter reads the stored outcome.
        let hold = invoke(&engine, "write", approve.clone()).await["approval"].clone();
        let waiter = {
            let engine = engine.clone();
            let hold = hold.clone();
            tokio::spawn(async move { invoke(&engine, "awaitApproval", json!({"approval":hold})).await })
        };
        tokio::task::yield_now().await;
        let shown = invoke(&engine, "snapshot", json!({})).await["toast"]["id"].clone();
        invoke(&engine, "toastAction", json!({"toast":shown})).await;
        assert_eq!(waiter.await.unwrap(), "cancelled");
        assert_eq!(invoke(&engine, "awaitApproval", json!({"approval":hold})).await, "cancelled");

        // Sent after the hold.
        let hold = invoke(&engine, "write", approve.clone()).await["approval"].clone();
        let waiter = {
            let engine = engine.clone();
            let hold = hold.clone();
            tokio::spawn(async move { invoke(&engine, "awaitApproval", json!({"approval":hold})).await })
        };
        tokio::time::advance(HOLD + Duration::from_millis(1)).await;
        assert_eq!(waiter.await.unwrap(), "sent");
        assert_eq!(invoke(&engine, "awaitApproval", json!({"approval":"nope"})).await, "unknown");

        // A stale Undo (for a toast a newer one replaced) does nothing.
        let approve = json!({"id":"demo:109","kind":"review","event":"APPROVE"});
        invoke(&engine, "write", approve).await;
        let approval_toast = invoke(&engine, "snapshot", json!({})).await["toast"]["id"].clone();
        invoke(&engine, "muteRepo", json!({"id":"demo:106"})).await;
        let muted = invoke(&engine, "settings", json!({})).await["preferences"]["mutedRepos"].clone();
        assert_eq!(muted.as_array().map(Vec::len), Some(1));
        assert_eq!(invoke(&engine, "toastAction", json!({"toast":approval_toast})).await, false);
        assert_eq!(invoke(&engine, "settings", json!({})).await["preferences"]["mutedRepos"], muted);
        assert!(!engine.0.state.lock().await.held.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn approval_deadline_matches_undo_and_dispatches_only_one_review() {
        let engine = fixture();
        let id = "demo:107";
        let approve = json!({"id":id,"kind":"review","event":"APPROVE","body":"One review"});
        let body_count = || async {
            let detail = invoke(&engine, "detail", json!({"id":id})).await;
            detail["comments"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|comment| comment["body"] == "One review")
                .count()
        };
        let almost = HOLD - Duration::from_millis(1);
        invoke(&engine, "write", approve.clone()).await;
        tokio::task::yield_now().await;
        tokio::time::advance(almost).await;
        assert_eq!(body_count().await, 0);
        assert_eq!(
            invoke(&engine, "snapshot", json!({})).await["toast"]["action"],
            "Undo"
        );
        invoke(&engine, "toastAction", json!({})).await;
        tokio::time::advance(HOLD).await;
        assert_eq!(body_count().await, 0);

        invoke(&engine, "write", approve.clone()).await;
        let duplicate = engine.write(approve.clone()).await.unwrap_err();
        assert!(duplicate.contains("already queued"));
        tokio::task::yield_now().await;
        tokio::time::advance(almost).await;
        assert_eq!(body_count().await, 0);
        tokio::time::advance(Duration::from_millis(1)).await;
        tokio::task::yield_now().await;
        assert_ne!(
            invoke(&engine, "snapshot", json!({})).await["toast"]["action"],
            "Undo"
        );
        assert_eq!(body_count().await, 1);
        engine.flush().await;
        assert_eq!(body_count().await, 1);

        engine
            .0
            .state
            .lock()
            .await
            .sending_approvals
            .insert(id.into());
        assert!(engine
            .write(approve)
            .await
            .unwrap_err()
            .contains("already queued"));
    }
}
