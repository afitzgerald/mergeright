use crate::linear;
use crate::model::{Account, Mergeability, Preferences, PullRequest, SavedFilter};
use crate::path_rules::{self, RuleMatch};
use regex::Regex;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

pub const BUCKETS: [(&str, &str); 5] = [
    ("needsMyReview", "Needs my review"),
    ("mine", "My pull requests"),
    ("watching", "Watching"),
    ("following", "Following"),
    ("drafts", "Drafts"),
];
pub const TIERS: [&str; 10] = [
    "Ready to merge",
    "Merge conflicts",
    "Checks failing",
    "Re-review requested",
    "Unresolved comments",
    "Needs a reviewer",
    "Review overdue",
    "Overdue",
    "Awaiting review",
    "Everything else",
];
pub const BUILTIN_FILTERS: [SavedFilter<&str>; 4] = [
    SavedFilter {
        id: "builtin.failing",
        name: "Failing CI",
        query: "is:failing",
        icon: None,
    },
    SavedFilter {
        id: "builtin.ready",
        name: "Approved & ready",
        query: "is:approved",
        icon: None,
    },
    SavedFilter {
        id: "builtin.stale",
        name: "Stale > 3 days",
        query: "is:stale",
        icon: None,
    },
    SavedFilter {
        id: "builtin.blocked",
        name: "Blocked on me",
        query: "is:blocked",
        icon: None,
    },
];

#[derive(Clone)]
pub struct Rank<'a> {
    pub pr: &'a PullRequest,
    pub bucket: &'static str,
    pub tier: usize,
    pub reason: String,
    explanation: Vec<String>,
    pub urgency: Option<&'a str>,
    pub stack: Vec<&'a PullRequest>,
    pub stack_position: usize,
    pub ready: bool,
    /// No merge blocker and not stacked on an open base, for any row. `ready` is the Mine
    /// tier's narrower version of it.
    looks_ready: bool,
    /// Mine-tier rows parked in the section they are heading for.
    awaiting_checks: bool,
    re_review_pending: bool,
    waiting: i64,
    mine: bool,
    assigned_to_viewer: bool,
    demoted: bool,
    /// Path rules that cover this repository, matched or not.
    path_rules: Vec<RuleMatch>,
}

impl Rank<'_> {
    pub(crate) fn phone_tab(&self) -> &'static str {
        match self.bucket {
            "drafts" if self.mine => "mine",
            "drafts" | "following" => "watching",
            bucket => bucket,
        }
    }

    pub fn waiting_on_viewer(&self) -> bool {
        self.bucket == "needsMyReview" && self.tier < 9 && !self.pr.draft
    }

    /// What one of your own rows is waiting on, only in Mine.
    fn in_transit(&self) -> Value {
        if self.bucket != "mine" {
            return Value::Null;
        }
        if self.tier == 0 && self.awaiting_checks {
            json!({"kind": "checks"})
        } else if self.re_review_pending {
            json!({"kind": "reReview", "who": self.pr.rereviewer})
        } else {
            Value::Null
        }
    }

    /// Per account, so a PR opened by your other
    /// signed-in account is still yours to review. `pr.mine` is that account's
    /// `viewerDidAuthor`; `self.mine` (any of your accounts) is only for bucketing.
    fn viewer_can_review(&self) -> bool {
        open(self.pr) && !self.pr.draft && !self.pr.mine
    }

    fn phone_primary(&self) -> &'static str {
        let pr = self.pr;
        if self.viewer_can_review() && !(self.bucket == "mine" && self.assigned_to_viewer) {
            if self.bucket != "needsMyReview" {
                return "comment";
            }
            return if is_red(check_rollup(pr)) || pr.conflicted {
                "whyItFailed"
            } else {
                "approve"
            };
        }
        if self.looks_ready {
            return "merge";
        }
        if is_red(check_rollup(pr)) {
            return "whyItFailed";
        }
        if (pr.mine || self.assigned_to_viewer)
            && merge_blockers(pr).first() == Some(&Blocker::NeedsApproval)
        {
            "askForReview"
        } else {
            "comment"
        }
    }

    pub fn to_json(&self) -> Value {
        let pr = self.pr;
        let mut summary = json!({
            "id":pr.id,"title":pr.title,"url":pr.url,"repo":pr.repo,"owner":pr.owner,
            "number":pr.number,"author":pr.author,"authorDisplayName":pr.author_display_name,
            "authorAvatarUrl":pr.author_avatar_url,"updated":pr.updated,"checks":check_rollup(pr),
            "state":pr.state,"reviewDecision":pr.review_decision,"hasApprovedReview":pr.has_approved_review,"unresolvedThreads":pr.unresolved_threads,
            "conflicted":pr.conflicted,"draft":pr.draft,"labels":pr.labels,"mine":self.mine,
            "additions":pr.additions,"deletions":pr.deletions,"updatedSha":pr.updated_sha,"headRef":pr.head_ref,"baseRef":pr.base_ref,
            "bucket": self.bucket,"tier": self.tier,"reason": self.reason,"rankExplanation": self.explanation,
            "urgency": self.urgency,"ready": self.ready,"looksReadyToMerge": self.looks_ready,"inTransit": self.in_transit(),
            "optionalChecksFailing": self.ready && is_red(check_rollup(pr)),
            "viewerCanReview": self.viewer_can_review(),"viewerDidAuthor": pr.mine,
            "lastActivityAt": pr.last_activity_at.unwrap_or(pr.updated),"phonePrimary":self.phone_primary(),
            "mergeStatus": merge_status(pr),
            "stack": pr.native_stack.as_ref().map(|stack| stack.size).or_else(|| (self.stack.len() > 1).then_some(self.stack.len())),
            "stackPosition": (pr.native_stack.is_some() || self.stack.len() > 1).then_some(self.stack_position + 1),
        });
        summary["mergeQueueEnabled"] = json!(pr.merge_queue_enabled);
        summary["accountId"] = json!(pr.account_id);
        summary["assignees"] = json!(pr.assignees());
        summary["assignedToViewer"] = json!(self.assigned_to_viewer);
        summary["reviewCount"] = json!(pr.review_count);
        summary["reviewerCount"] = json!(pr.reviewer_count);
        summary["inMergeQueue"] = json!(pr.in_merge_queue);
        summary["unresolvedCountIsPartial"] = json!(pr.unresolved_count_is_partial);
        summary["nativeStack"] = json!(pr.native_stack);
        summary["pathRules"] = self.path_rules.iter().map(RuleMatch::to_json).collect();
        let stack_base = self.stack.first().filter(|base| {
            self.mine && base.id != self.pr.id && !stacked_on_open(base, &self.stack)
        });
        summary["stackBase"] = json!(stack_base.map(|base| json!({
            "id":base.id,"number":base.number
        })));
        summary["mergeRequest"] = if pr.in_merge_queue {
            json!({"status":"enqueued"})
        } else {
            json!(pr.merge_request)
        };
        summary
    }
}

fn contains(items: &[String], needle: &str) -> bool {
    let needle = needle.to_lowercase();
    items.iter().any(|value| value.to_lowercase() == needle)
}

pub(crate) fn is_red(checks: &str) -> bool {
    matches!(checks, "failure" | "failed" | "error")
}

pub(crate) fn is_pending(checks: &str) -> bool {
    matches!(checks, "pending" | "queued" | "in_progress" | "expected" | "waiting" | "requested" | "running")
}

pub(crate) fn check_rollup(pr: &PullRequest) -> &str {
    summarize_checks(
        &pr.checks,
        &pr.check_runs,
        pr.check_count.is_some_and(|count| count as usize == pr.check_runs.len()),
    )
}

pub(crate) fn summarize_checks<'a>(rollup: &'a str, rows: &[Value], complete: bool) -> &'a str {
    let states = || rows.iter().map(|row| row["state"].as_str().unwrap_or_default());
    if states().any(|state| is_red(state) || matches!(state, "timed_out" | "action_required" | "startup_failure")) {
        "failure"
    } else if states().any(is_pending) && (!is_red(rollup) || complete && states().all(|state| {
        is_pending(state) || matches!(state, "success" | "passed" | "neutral" | "skipped")
    })) {
        "pending"
    } else {
        rollup
    }
}

pub(crate) fn checks_running(pr: &PullRequest) -> bool {
    pr.checks_unfinished || is_pending(&pr.checks)
        || pr.required_checks.as_deref().is_some_and(is_pending)
        || pr.check_runs.iter().any(|row| row["state"].as_str().is_some_and(is_pending))
        || pr.merge_checks_running
}

pub fn approved(pr: &PullRequest) -> bool {
    pr.review_decision.eq_ignore_ascii_case("approved")
}

fn open(pr: &PullRequest) -> bool {
    pr.state.is_empty() || pr.state == "open"
}

/// Ready for review, nobody (person or team) asked to review it, and no human review or
/// approval yet. Your own such PR needs a reviewer; anyone else's is open to you.
pub(crate) fn unclaimed(pr: &PullRequest) -> bool {
    open(pr)
        && !pr.draft
        && pr.reviewer_count == 0
        && !pr.has_human_review.unwrap_or(pr.review_count > 0)
        && !approved(pr)
}

/// Someone else's unclaimed PR that you have not already given a verdict on.
fn open_to_review(pr: &PullRequest, mine: bool) -> bool {
    !mine
        && unclaimed(pr)
        && !matches!(pr.viewer_review_state.as_str(), "approved" | "changes_requested")
}

fn needs_approval(pr: &PullRequest) -> bool {
    pr.review_decision == "review_required"
        || (matches!(pr.review_decision.as_str(), "" | "none")
            && pr.approvals_required != Some(false))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Blocker {
    ActiveMerge,
    Finished,
    Draft,
    Conflicts,
    ChecksFailing,
    ChangesRequested,
    NeedsApproval,
    UnresolvedThreads,
    ChecksRunning,
    RequiredChecksRunning,
    Behind,
    Rules,
    Computing,
}

impl Blocker {
    fn reason(self, pr: &PullRequest) -> String {
        match self {
            Self::ActiveMerge => {
                return pr
                    .merge_request
                    .as_ref()
                    .filter(|r| r.active())
                    .map(|r| r.message())
                    .unwrap_or_else(|| "In the merge queue".into())
            }
            Self::Finished => return format!("Already {}", pr.state),
            Self::Draft => "Still a draft — mark it ready for review first",
            Self::Conflicts => "Conflicts to resolve",
            Self::ChecksFailing => "Required checks are failing",
            Self::ChangesRequested => "Changes requested",
            Self::NeedsApproval => "Needs an approving review",
            Self::UnresolvedThreads => {
                let noun = if pr.unresolved_threads == 1 {
                    "thread"
                } else {
                    "threads"
                };
                return format!("{} unresolved {noun}", pr.unresolved_threads);
            }
            Self::ChecksRunning => "Checks still running",
            Self::RequiredChecksRunning => "Required checks still running",
            Self::Behind => return format!("Behind {} — update the branch first", pr.base_ref),
            Self::Rules => "Branch rules are not satisfied yet",
            Self::Computing => "GitHub is still checking mergeability",
        }
        .into()
    }

    fn is_final(self) -> bool {
        matches!(
            self,
            Self::ActiveMerge | Self::Finished | Self::Draft | Self::Conflicts
        )
    }

    fn is_running_check(self) -> bool {
        matches!(self, Self::ChecksRunning | Self::RequiredChecksRunning)
    }
}

fn merge_blockers(pr: &PullRequest) -> Vec<Blocker> {
    if !open(pr) {
        return vec![Blocker::Finished];
    }
    if pr.in_merge_queue || pr.merge_request.as_ref().is_some_and(|r| r.active()) {
        return vec![Blocker::ActiveMerge];
    }
    let mut blockers = Vec::new();
    let required_running = pr.required_checks.as_deref().is_some_and(is_pending);
    for (blocked, reason) in [
        (pr.draft, Blocker::Draft),
        (pr.conflicted, Blocker::Conflicts),
        (pr.required_checks.as_deref().is_some_and(is_red), Blocker::ChecksFailing),
        (
            pr.review_decision == "changes_requested",
            Blocker::ChangesRequested,
        ),
        (needs_approval(pr), Blocker::NeedsApproval),
        (
            pr.unresolved_threads > 0 && pr.requires_resolving_threads == Some(true),
            Blocker::UnresolvedThreads,
        ),
        (required_running, Blocker::RequiredChecksRunning),
        (!required_running && checks_running(pr), Blocker::ChecksRunning),
        (
            pr.mergeability == Some(Mergeability::Behind),
            Blocker::Behind,
        ),
    ] {
        if blocked {
            blockers.push(reason);
        }
    }
    if blockers.iter().all(|blocker| *blocker == Blocker::ChecksRunning) {
        if pr.mergeability == Some(Mergeability::Blocked) {
            blockers.push(Blocker::Rules);
        } else if (!pr.mergeable && blockers.is_empty()) || pr.mergeability == Some(Mergeability::Computing) {
            blockers.push(Blocker::Computing);
        }
    }
    blockers
}

fn requires_bypass(pr: &PullRequest, blockers: &[Blocker]) -> bool {
    pr.viewer_can_bypass != Some(false)
        && blockers.iter().any(|blocker| *blocker != Blocker::ChecksRunning)
        && blockers
            .iter()
            .all(|blocker| !blocker.is_final() && *blocker != Blocker::Computing)
}

fn can_override_checks(pr: &PullRequest, blockers: &[Blocker]) -> bool {
    requires_bypass(pr, blockers) || (blockers == [Blocker::ChecksRunning]
        && pr.mergeability == Some(Mergeability::Clear) && pr.mergeable)
}

fn merge_action_blockers(pr: &PullRequest) -> Vec<Blocker> {
    let mut blockers = merge_blockers(pr);
    if blockers.first().is_some_and(|blocker| blocker.is_final()) {
        return blockers;
    }
    match pr.mergeability {
        Some(Mergeability::Clear) if pr.mergeable && pr.required_checks.is_none() => {
            blockers.retain(|blocker| blocker.is_running_check());
        }
        Some(Mergeability::Computing) => {
            blockers.retain(|blocker| blocker.is_running_check());
            blockers.insert(0, Blocker::Computing);
        }
        _ => {}
    }
    blockers
}

pub(crate) fn merge_status(pr: &PullRequest) -> Value {
    let blockers = merge_action_blockers(pr);
    let running = blockers.iter().any(|blocker| blocker.is_running_check());
    let bypass = requires_bypass(pr, &blockers);
    json!({
        "reasons": blockers.iter().map(|blocker| blocker.reason(pr)).collect::<Vec<_>>(),
        "final": blockers.first().is_some_and(|blocker| blocker.is_final()),
        "computing": blockers.first() == Some(&Blocker::Computing),
        "needsApproval": blockers.contains(&Blocker::NeedsApproval),
        "testMergeSha": pr.merge_checks_sha,
        "showInVerdict": running || blockers.iter().any(|blocker| matches!(blocker, Blocker::ActiveMerge | Blocker::Behind | Blocker::Rules | Blocker::Computing)),
        "verdictIcon": match blockers.first() {
            None => "merge",
            Some(Blocker::Conflicts) => "conflict",
            Some(Blocker::Draft | Blocker::Finished) => "pencil",
            Some(Blocker::Behind) => "downCircle",
            Some(Blocker::Computing) => "circle",
            Some(Blocker::ChecksRunning | Blocker::RequiredChecksRunning) => "clock",
            Some(_) => "lock",
        },
        "requiresBypass": bypass,
        "checksRunning": running,
        "canOverrideChecks": running && can_override_checks(pr, &blockers),
    })
}

pub(crate) fn check_merge(pr: &PullRequest, payload: &Value) -> Result<(), String> {
    let blockers = merge_action_blockers(pr);
    let running = blockers.iter().any(|blocker| blocker.is_running_check());
    let bypass = requires_bypass(pr, &blockers);
    if !running && !payload["checksOverride"].is_null() {
        return Err("The checks have changed. Open the merge confirmation again.".into());
    }
    if let Some(&blocker) = blockers.first() {
        if blocker.is_final() || blocker == Blocker::Computing {
            return Err(blocker.reason(pr));
        }
        let reasons = || json!(blockers.iter().map(|blocker| blocker.reason(pr)).collect::<Vec<_>>());
        if running && (!can_override_checks(pr, &blockers) || payload["checksOverride"] != reasons()
            || !bypass && !payload["bypassReasons"].is_null())
        {
            return Err(format!("{} — wait or confirm merging with unfinished checks", blocker.reason(pr)));
        }
        if bypass && payload["bypassReasons"] != reasons() {
            return Err(format!(
                "{} — confirm bypassing the rules before merging",
                blocker.reason(pr)
            ));
        }
    }
    Ok(())
}

pub fn is_ready(pr: &PullRequest) -> bool {
    merge_blockers(pr).is_empty()
}

pub(crate) fn obligation(pr: &PullRequest) -> bool {
    open(pr) && (pr.requested || pr.rerequested || pr.review_pending)
}

pub(crate) fn is_assigned_to(pr: &PullRequest, viewers: &HashSet<String>) -> bool {
    pr.assignees()
        .iter()
        .any(|assignee| viewers.contains(&assignee.login.to_lowercase()))
}

pub fn normalized_repository_pattern(raw: &str) -> Option<String> {
    let input = raw.trim().to_lowercase();
    let from_url = input.split_once("://");
    let name = match from_url {
        Some((_, address)) => address.trim_start_matches('/').split_once('/')?.1,
        None => &input,
    };
    let mut parts = name.split('/').filter(|segment| !segment.is_empty());
    let (owner, repo) = (parts.next()?, parts.next()?);
    let valid = |part: &str| {
        part.chars()
            .all(|ch| ch.is_alphanumeric() || "-_.".contains(ch))
    };
    if !valid(owner)
        || (repo != "*" && !valid(repo))
        || (from_url.is_none() && parts.next().is_some())
    {
        return None;
    }
    Some(format!("{owner}/{repo}"))
}

pub(crate) fn repository_matches(repo: &str, pattern: &str) -> bool {
    let repo = repo.to_lowercase();
    let pattern = pattern.to_lowercase();
    if pattern.ends_with("/*") {
        repo.starts_with(&pattern[..pattern.len() - 1])
    } else {
        repo == pattern
    }
}

fn muted(pr: &PullRequest, prefs: &Preferences, viewers: &HashSet<String>) -> bool {
    if pr.requested || pr.rerequested {
        return false;
    }
    let login = pr.author.to_lowercase();
    let mine = pr.mine || viewers.contains(&login);
    let assigned = is_assigned_to(pr, viewers);
    let followed = prefs
        .followed_repos
        .iter()
        .any(|pattern| repository_matches(&pr.repo, pattern));
    let bot = pr.bot
        || login.ends_with("[bot]")
        || matches!(
            login.as_str(),
            "dependabot"
                | "dependabot-preview"
                | "renovate"
                | "renovate-bot"
                | "github-actions"
                | "snyk-bot"
                | "codecov"
                | "imgbot"
                | "allcontributors"
        );
    (pr.followed && !followed)
        || prefs
            .muted_repos
            .iter()
            .any(|pattern| repository_matches(&pr.repo, pattern))
        || contains(&prefs.muted_authors, &pr.author)
        || pr
            .labels
            .iter()
            .any(|label| contains(&prefs.muted_labels, &label.name))
        || (prefs.hide_bot_authors && bot && !assigned)
        || (prefs.hide_drafts && pr.draft && !mine && !assigned)
        || (!prefs.watched_repos.is_empty()
            && !followed
            && !mine
            && !assigned
            && !pr
                .involved_logins
                .iter()
                .any(|login| viewers.contains(&login.to_lowercase()))
            && !prefs
                .watched_repos
                .iter()
                .any(|pattern| repository_matches(&pr.repo, pattern)))
}

pub(crate) fn stacks<'a>(prs: &[&'a PullRequest]) -> HashMap<&'a str, Vec<&'a PullRequest>> {
    let mut heads = BTreeMap::new();
    for pr in prs
        .iter()
        .copied()
        .filter(|pr| open(pr) && pr.native_stack.is_none() && !pr.head_ref.is_empty())
    {
        heads
            .entry((&pr.account_id, &pr.repo, &pr.head_ref))
            .and_modify(|old: &mut &PullRequest| {
                if (pr.created, &pr.id) > (old.created, &old.id) {
                    *old = pr;
                }
            })
            .or_insert(pr);
    }
    let mut parents = HashMap::new();
    let mut has_child = HashSet::new();
    for &pr in heads.values() {
        if let Some(&parent) = heads.get(&(&pr.account_id, &pr.repo, &pr.base_ref)) {
            parents.insert(pr.id.as_str(), parent);
            has_child.insert(parent.id.as_str());
        }
    }
    let mut result = HashMap::<&str, Vec<&PullRequest>>::new();
    for &leaf in heads
        .values()
        .filter(|pr| !has_child.contains(pr.id.as_str()))
    {
        let mut path = vec![leaf];
        let mut seen = HashSet::from([leaf.id.as_str()]);
        let mut cursor = leaf;
        while let Some(&parent) = parents.get(cursor.id.as_str()) {
            if !seen.insert(parent.id.as_str()) {
                break;
            }
            path.push(parent);
            cursor = parent;
        }
        if path.len() == 1 || parents.contains_key(cursor.id.as_str()) {
            continue;
        }
        path.reverse();
        for pr in &path {
            let entry = result.entry(pr.id.as_str()).or_default();
            if path.len() > entry.len() {
                entry.clone_from(&path);
            }
        }
    }
    let mut native = HashMap::<_, Vec<&PullRequest>>::new();
    for &pr in prs.iter().filter(|pr| open(pr)) {
        if let Some(stack) = &pr.native_stack {
            native
                .entry((&pr.account_id, &pr.repo, &stack.id))
                .or_default()
                .push(pr);
        }
    }
    for mut group in native.into_values() {
        group.sort_by_key(|pr| pr.native_stack.as_ref().unwrap().position);
        for pr in &group {
            result.insert(&pr.id, group.clone());
        }
    }
    result
}

/// Whether an open pull request sits below `pr` in its stack. A native position still counts
/// merged members, so it cannot answer this. GitHub retargets the lowest open member to the
/// stack's base, which also covers a lower member that is missing from the inbox.
pub(crate) fn stacked_on_open(pr: &PullRequest, stack: &[&PullRequest]) -> bool {
    let above_visible = stack.first().is_some_and(|base| base.id != pr.id);
    above_visible
        || pr
            .native_stack
            .as_ref()
            .is_some_and(|native| native.position > 1 && pr.base_ref != native.base_ref)
}

fn explain_bucket(bucket: &str, pr: &PullRequest, authored: bool, bot_settling: bool) -> String {
    let title = BUCKETS.iter().find(|(id, _)| *id == bucket).unwrap().1;
    let rationale = match bucket {
        "needsMyReview" if pr.requested => "your review is requested.",
        "needsMyReview" if pr.rerequested => "a re-review was requested from you.",
        "needsMyReview" if pr.review_pending => "you have a review pending on it.",
        "needsMyReview" => "it is ready for review and nobody has been asked to review it.",
        "mine" if !authored => "you are assigned to it.",
        "mine" => "you opened it.",
        "drafts" => "it is still a draft.",
        "watching" if pr.conflicted => "its author has to resolve the conflicts first.",
        "watching" if is_red(check_rollup(pr)) && (pr.requested || pr.rerequested) => {
            "its author has to fix the build first."
        }
        "watching" if bot_settling => "a review bot is still going back and forth with its author.",
        "watching" => "no review obligation of yours.",
        "following" => "it is in a repository you follow, and you are not involved.",
        _ => unreachable!("rank bucket"),
    };
    format!("{title}: {rationale}")
}

const WAITING_BAND_HOURS: i64 = 4;
const ORDINARY_PLACEMENT: &str =
    "Rule 6: reviewed and not stale — nothing is blocked on you right now.";

pub fn rank<'a>(
    prs: &'a [PullRequest],
    prefs: &Preferences,
    accounts: &[Account],
    now: i64,
) -> Vec<Rank<'a>> {
    let viewers = accounts
        .iter()
        .filter(|account| account.enabled)
        .map(|account| account.login.to_lowercase())
        .collect::<HashSet<_>>();
    let visible = prs
        .iter()
        .filter(|pr| pr.state != "merged" && !muted(pr, prefs, &viewers))
        .collect::<Vec<_>>();
    let stacks = stacks(&visible);
    let path_rules = path_rules::matchers(&prefs.path_rules);
    let mut ranked = Vec::new();
    for pr in visible {
        let urgency = pr
            .labels
            .iter()
            .find(|label| contains(&prefs.urgent_labels, &label.name))
            .map(|label| label.name.as_str());
        let authored = pr.mine || viewers.contains(&pr.author.to_lowercase());
        let assigned_to_viewer = is_assigned_to(pr, &viewers);
        let open = open(pr);
        let bot_settling = open
            && (pr.bot_settling
                || pr.bot_reviewed_at.is_some_and(|bot_at| {
                    pr.head_committed_at.is_some_and(|head_at| {
                        head_at > bot_at && now.saturating_sub(head_at) < 7200
                    }) || pr.unresolved_threads > 0 && now.saturating_sub(bot_at) < 7200
                }));
        let red = is_red(check_rollup(pr));
        let owed = obligation(pr);
        let mine = authored || (assigned_to_viewer && !owed);
        let author_blocked = !mine && (red || checks_running(pr) || pr.conflicted || bot_settling);
        let wants_me = (owed || open_to_review(pr, mine)) && (!author_blocked || urgency.is_some());
        let bucket = if pr.followed && !owed && !wants_me {
            "following"
        } else if pr.draft {
            "drafts"
        } else if mine {
            "mine"
        } else if wants_me {
            "needsMyReview"
        } else {
            "watching"
        };
        let stack = stacks.get(pr.id.as_str()).cloned().unwrap_or_default();
        let stack_position = pr
            .native_stack
            .as_ref()
            .map(|s| s.position.saturating_sub(1))
            .or_else(|| stack.iter().position(|item| item.id == pr.id))
            .unwrap_or_default();
        let blockers = merge_blockers(pr);
        let stacked = stacked_on_open(pr, &stack);
        let looks_ready = !stacked && blockers.is_empty();
        let ready = mine && looks_ready;
        let awaiting_checks = mine
            && !stacked
            && !red
            && matches!(blockers.as_slice(), [blocker] if blocker.is_running_check())
            && pr.mergeability != Some(Mergeability::Blocked);
        let activity_age = now
            .saturating_sub(pr.last_activity_at.unwrap_or(pr.updated))
            .max(0);
        let request_at = if pr.review_requested_at > 0 {
            pr.review_requested_at
        } else {
            pr.created
        };
        let request_age = now.saturating_sub(request_at).max(0);
        let viewer_decided = matches!(
            pr.viewer_review_state.as_str(),
            "approved" | "changes_requested"
        );
        let pushed_since_review = viewer_decided
            && pr
                .head_committed_at
                .zip(pr.viewer_reviewed_at)
                .is_some_and(|(head, reviewed)| head > reviewed);
        let awaiting_review = if pr.requested {
            !viewer_decided
        } else {
            !pr.has_decisive_review && !approved(pr) && pr.review_decision != "changes_requested"
        };
        let lines = pr.additions.saturating_add(pr.deletions);
        let whose_review = if pr.requested {
            "your review"
        } else {
            "a first review"
        };
        let depri = pr
            .labels
            .iter()
            .find(|label| contains(&prefs.deprioritized_labels, &label.name));
        let awaiting_whom = if pr.requested {
            "you have not reviewed it yet"
        } else {
            "no decisive review yet"
        };
        let ordinary_placement = if pr.draft {
            "Rule 6: still a draft — nothing is waiting on you yet."
        } else {
            ORDINARY_PLACEMENT
        };
        let (tier, mut reason, waiting, tier_rule) = if !open {
            (
                9,
                format!(
                    "Reviewed, last touched {} hours ago · {lines} lines",
                    hours(activity_age)
                ),
                activity_age,
                ordinary_placement.to_owned(),
            )
        } else if ready && red {
            (
                0,
                format!("Optional checks failing · {lines} lines"),
                activity_age,
                "Rule 0: GitHub allows this merge. Review the failing optional checks before merging.".into(),
            )
        } else if ready {
            (
                0,
                format!("Yours, approved and mergeable · {lines} lines"),
                activity_age,
                "Rule 0: yours, approved, mergeable and green — nothing left but the merge.".into(),
            )
        } else if awaiting_checks {
            (
                0,
                format!("Yours — checks still running · {lines} lines"),
                activity_age,
                "Rule 0: yours and otherwise ready — waiting for checks before merging.".into(),
            )
        } else if mine && !pr.draft && pr.conflicted {
            (
                1,
                format!("Yours, with merge conflicts to resolve · {lines} lines"),
                activity_age,
                "Rule 0: yours, and it has merge conflicts only you can resolve.".into(),
            )
        } else if mine && !pr.draft && red {
            (
                2,
                format!("Yours, with failing checks · {lines} lines"),
                activity_age,
                "Rule 0: yours, and its checks are failing — nobody else can fix that.".into(),
            )
        } else if author_blocked && urgency.is_none() && !pr.draft {
            let blocker = if pr.conflicted {
                format!("conflicts for {} to resolve first", pr.author)
            } else if red {
                format!("failing checks for {} to fix first", pr.author)
            } else if checks_running(pr) {
                "checks still running".to_owned()
            } else {
                format!(
                    "a review bot and {} are still going back and forth",
                    pr.author
                )
            };
            (
                9,
                format!("Held back: {blocker} · {lines} lines"),
                activity_age,
                ORDINARY_PLACEMENT.into(),
            )
        } else if (pr.rerequested || pushed_since_review) && (!author_blocked || urgency.is_some())
        {
            let last_verdict = match pr.viewer_review_state.as_str() {
                "changes_requested" => "requested changes",
                "approved" => "approved",
                "" if !pr.last_reviewed_sha.is_empty() => "approved",
                _ => "review",
            };
            let anchor = if pushed_since_review {
                pr.head_committed_at
            } else {
                pr.viewer_reviewed_at
            };
            let age = anchor.map_or_else(
                || {
                    if pr.viewer_review_state.is_empty() {
                        request_age
                    } else {
                        activity_age
                    }
                },
                |date| now.saturating_sub(date).max(0),
            );
            (
                3,
                format!(
                    "Re-review requested {} hours ago after you {last_verdict}",
                    hours(age)
                ),
                age,
                format!("Rule 1: a re-review is outstanding after your {last_verdict}."),
            )
        } else if mine
            && !pr.draft
            && (pr.review_decision == "changes_requested" || pr.unresolved_threads > 0)
        {
            let feedback = if pr.unresolved_threads > 0 {
                let noun = if pr.unresolved_threads == 1 {
                    "thread"
                } else {
                    "threads"
                };
                let partial = if pr.unresolved_count_is_partial {
                    "+"
                } else {
                    ""
                };
                format!("{}{partial} unresolved {noun}", pr.unresolved_threads)
            } else if pr.awaiting_rereview && !pr.unresolved_count_is_partial {
                format!(
                    "changes requested — fixed, waiting on {}",
                    pr.awaiting_reviewer.as_deref().unwrap_or("the reviewer")
                )
            } else if pr.changes_addressed {
                "changes requested — pushed, not asked again".into()
            } else {
                "changes requested and nothing pushed since".into()
            };
            (
                4,
                format!("Yours, with {feedback} · {lines} lines"),
                activity_age,
                format!("Rule 2: yours, with {feedback} to answer."),
            )
        } else if mine && unclaimed(pr) {
            (
                5,
                format!("Yours, no reviewer requested · {lines} lines"),
                request_age,
                "Rule 2: yours, and nobody has been asked to review it.".into(),
            )
        } else if awaiting_review
            && !pr.draft
            && request_age as f64 > prefs.first_review_overdue_hours * 3600.0
        {
            (
                6,
                format!(
                    "Waiting {} hours for {whose_review}, past the {}h budget · {lines} lines",
                    hours(request_age),
                    prefs.first_review_overdue_hours
                ),
                request_age,
                format!(
                    "Rule 3: {awaiting_whom} and {} hours have passed, over the {}h review budget.",
                    hours(request_age),
                    prefs.first_review_overdue_hours
                ),
            )
        } else if !pr.draft && activity_age as f64 > prefs.overdue_hours * 3600.0 {
            (
                7,
                format!(
                    "No activity for {} hours · {lines} lines",
                    hours(activity_age)
                ),
                activity_age,
                format!(
                    "Rule 4: nothing has happened for {} hours, over the {}h staleness budget.",
                    hours(activity_age),
                    prefs.overdue_hours
                ),
            )
        } else if awaiting_review && !pr.draft {
            (
                8,
                format!(
                    "Waiting {} hours for {whose_review} · {lines} lines",
                    hours(request_age)
                ),
                request_age,
                format!(
                    "Rule 5: {awaiting_whom}, inside the {}h budget.",
                    prefs.first_review_overdue_hours
                ),
            )
        } else {
            let status = if pr.draft { "Draft" } else { "Reviewed" };
            (
                9,
                format!(
                    "{status}, last touched {} hours ago · {lines} lines",
                    hours(activity_age)
                ),
                activity_age,
                ordinary_placement.into(),
            )
        };
        let re_review_pending = tier == 4 && pr.awaiting_rereview && !pr.unresolved_count_is_partial;
        let mut explanation = vec![explain_bucket(bucket, pr, authored, !mine && bot_settling), tier_rule];
        if let Some(label) = urgency {
            reason.push_str(&format!(" · promoted to the top by the “{label}” label"));
            explanation.push(format!(
                "Label “{label}” is marked urgent — prioritized within stack order."
            ));
        }
        if let Some(label) = depri {
            reason.push_str(&format!(" · held back by the “{}” label", label.name));
            explanation.push(format!(
                "Label “{}” is deprioritized — sorts last within its tier.",
                label.name
            ));
        } else if pr.draft {
            reason.push_str(" · draft, held back");
            explanation.push("Draft — sorts last within its tier.".into());
        }
        if pr.bot {
            explanation.push("Opened by a bot — sorts last within its tier.".into());
        }
        if awaiting_checks {
            explanation.push(
                "Checks still running — in Checks running until they finish.".into(),
            );
        } else if re_review_pending {
            explanation.push(
                "Re-review requested — at the bottom of Unresolved comments until it arrives."
                    .into(),
            );
        }
        let unit = if waiting == 3600 { "hour" } else { "hours" };
        explanation.push(format!(
            "Waiting {} {unit}; within the same {WAITING_BAND_HOURS}-hour waiting band, {lines} lines changed goes ahead of larger PRs.",
            hours(waiting)
        ));
        if let Some(native) = &pr.native_stack {
            reason.push_str(&format!(
                " · #{} of {} in a GitHub stack",
                native.position, native.size
            ));
            if stacked {
                explanation.push(
                    "Merging this pull request also includes its open downstack pull requests."
                        .into(),
                );
            }
        } else if stack_position > 0 {
            let action = if mine { "merge" } else { "review" };
            reason.push_str(&format!(
                " · #{} of {} in a stack, {action} its base first",
                stack_position + 1,
                stack.len()
            ));
            explanation.push(format!(
                "Position {} of {} in its stack — {action} from the base up.",
                stack_position + 1,
                stack.len(),
            ));
        }
        let demoted = pr.draft
            || depri.is_some()
            || pr.bot
            || author_blocked
            || awaiting_checks
            || re_review_pending;
        ranked.push(Rank {
            pr,
            bucket,
            tier,
            reason,
            explanation,
            urgency,
            stack,
            stack_position,
            ready,
            looks_ready,
            awaiting_checks,
            re_review_pending,
            waiting,
            mine,
            assigned_to_viewer,
            demoted,
            path_rules: path_rules.iter().filter_map(|rule| rule.check(pr)).collect(),
        });
    }
    let key = |item: &Rank<'_>| {
        (
            item.urgency.is_none(),
            item.tier,
            item.demoted,
            std::cmp::Reverse(item.waiting / (WAITING_BAND_HOURS * 3600)),
            item.pr.additions.saturating_add(item.pr.deletions),
            std::cmp::Reverse(item.waiting),
            item.pr.number,
        )
    };
    let base_keys: HashMap<_, _> = ranked
        .iter()
        .map(|item| (item.pr.id.as_str(), key(item)))
        .collect();
    ranked.sort_by_key(|item| {
        let base = item.stack.first().copied().unwrap_or(item.pr);
        (
            base_keys[base.id.as_str()],
            base.id.as_str(),
            item.stack_position,
            item.pr.id.as_str(),
        )
    });
    ranked
}

fn hours(seconds: i64) -> String {
    let hours = (seconds as f64 / 360.0).round() / 10.0;
    format!("{hours}")
}

fn tokens(query: &str) -> Vec<&str> {
    let mut words = Vec::new();
    let mut start = 0;
    let mut quoted = false;
    for (index, character) in query.char_indices() {
        if character == '"' {
            quoted = !quoted;
        } else if character.is_whitespace() && !quoted {
            if start != index {
                words.push(&query[start..index]);
            }
            start = index + character.len_utf8();
        }
    }
    if start != query.len() {
        words.push(&query[start..]);
    }
    words
}

#[derive(PartialEq)]
struct QueryTerm {
    field: String,
    value: String,
    negated: bool,
}

impl QueryTerm {
    fn parse(token: &str) -> Option<Self> {
        let word = token.replace('"', "").to_lowercase();
        let negated = word.starts_with('-') && word.len() > 1;
        let word = if negated { &word[1..] } else { &word };
        let (field, value) = if word.starts_with("https://") {
            ("", word)
        } else {
            word.split_once(':')
                .filter(|(field, _)| !field.is_empty())
                .unwrap_or(("", word))
        };
        let value = if matches!(field, "author" | "assignee") {
            if field == "assignee" && value == "@me" {
                "@me"
            } else {
                value
                    .strip_prefix('@')
                    .filter(|login| !login.is_empty())
                    .unwrap_or(value)
            }
        } else {
            value
        };
        (!value.is_empty()).then(|| Self {
            field: if field == "target" { "base" } else { field }.into(),
            value: value.into(),
            negated,
        })
    }
}

fn terms(query: &str) -> impl Iterator<Item = QueryTerm> + '_ {
    tokens(query).into_iter().filter_map(QueryTerm::parse)
}

fn quotes_balanced(query: &str) -> bool {
    query.bytes().filter(|byte| *byte == b'"').count() % 2 == 0
}

pub struct Query {
    groups: Vec<QueryGroup>,
}

struct QueryGroup {
    field: String,
    values: Vec<String>,
    /// `path:` values, compiled once for every row.
    globs: Vec<Regex>,
    negated: bool,
}

impl QueryGroup {
    /// The terms that need a row's changed paths. `None` when those are not loaded.
    fn admits_paths(&self, row: &Rank<'_>) -> Option<bool> {
        if self.field == "path" {
            return path_rules::any_file(row.pr.changed_paths.as_ref(), |file| {
                self.globs.iter().any(|glob| path_rules::touches(file, glob))
            });
        }
        let mut unknown = false;
        for rule in row.path_rules.iter().filter(|rule| self.values.contains(&rule.name.to_lowercase())) {
            match rule.files {
                Some(files) if files > 0 => return Some(true),
                None => unknown = true,
                _ => {}
            }
        }
        (!unknown).then_some(false)
    }
}

fn matches_branch(branch: &str, value: &str) -> bool {
    let branch = branch.to_lowercase();
    match value.strip_suffix('*').filter(|prefix| !prefix.is_empty()) {
        Some(prefix) => branch.starts_with(prefix),
        None => branch == value,
    }
}

fn is_ticket_key(value: &str) -> bool {
    value.split_once('-').is_some_and(|(project, number)| {
        project
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphabetic)
            && project.bytes().all(|byte| byte.is_ascii_alphanumeric())
            && !number.is_empty()
            && number.bytes().all(|byte| byte.is_ascii_digit())
    })
}

fn contains_ticket(text: &str, key: &str) -> bool {
    let text = text.to_ascii_lowercase();
    let bytes = text.as_bytes();
    text.match_indices(key).any(|(start, _)| {
        (start == 0 || !bytes[start - 1].is_ascii_alphanumeric())
            && bytes
                .get(start + key.len())
                .is_none_or(|next| !next.is_ascii_alphanumeric())
    })
}

fn matches_ticket(pr: &PullRequest, ticket_url: Option<&str>, key: &str) -> bool {
    [&pr.title, &pr.head_ref, &pr.body]
        .into_iter()
        .any(|text| contains_ticket(text, key))
        || ticket_url
            .and_then(|url| url::Url::parse(url).ok())
            .and_then(|url| linear::url_issue_key(&url))
            .is_some_and(|linked| linked.eq_ignore_ascii_case(key))
}

fn pull_reference(value: &str) -> Option<(&str, u32)> {
    let (repo, number) = value.rsplit_once('#')?;
    if number.starts_with('+') || (!repo.is_empty() && !repo.contains('/')) {
        return None;
    }
    Some((repo, number.parse().ok()?))
}

fn matches_text(pr: &PullRequest, value: &str) -> bool {
    pr.title.to_lowercase().contains(value)
        || pr.repo.to_lowercase().contains(value)
        || pr.author.to_lowercase().contains(value)
        || pr.author_display_name.to_lowercase().contains(value)
        || format!("#{}", pr.number).contains(value)
        || pr
            .labels
            .iter()
            .any(|label| label.name.to_lowercase().contains(value))
        || pr.assignees().iter().any(|assignee| {
            assignee.login.to_lowercase().contains(value)
                || assignee.name.to_lowercase().contains(value)
        })
}

impl Query {
    pub fn new(query: &str) -> Self {
        let mut groups: Vec<QueryGroup> = Vec::new();
        for QueryTerm {
            field,
            value,
            negated,
        } in terms(query)
        {
            if !field.is_empty() && field != "is" {
                if let Some(group) = groups
                    .iter_mut()
                    .find(|group| group.field == field && group.negated == negated)
                {
                    group.values.push(value);
                    continue;
                }
            }
            groups.push(QueryGroup {
                field,
                values: vec![value],
                globs: Vec::new(),
                negated,
            });
        }
        for group in groups.iter_mut().filter(|group| group.field == "path") {
            group.globs = group.values.iter().filter_map(|value| path_rules::glob(value)).collect();
        }
        Self { groups }
    }

    pub fn needs_paths(&self) -> bool {
        self.groups.iter().any(|group| group.field == "path")
    }

    pub fn contains_filter(&self, filter: &str) -> bool {
        terms(filter).all(|term| {
            self.groups.iter().any(|group| {
                group.field == term.field
                    && group.negated == term.negated
                    && group.values.contains(&term.value)
            })
        })
    }

    pub fn admits(&self, row: &Rank<'_>, now: i64, ticket_url: Option<&str>) -> bool {
        let pr = row.pr;
        let matches = |field: &str, value: &str| match field {
            "repo" => {
                repository_matches(&pr.repo, value)
                    || pr
                        .repo
                        .rsplit('/')
                        .next()
                        .is_some_and(|repo| repo.to_lowercase() == value)
            }
            "org" => pr.owner.to_lowercase() == value,
            "author" => pr.author.to_lowercase() == value,
            "assignee" => {
                if value == "@me" {
                    row.assigned_to_viewer
                } else {
                    pr.assignees()
                        .iter()
                        .any(|assignee| assignee.login.eq_ignore_ascii_case(value))
                }
            }
            "base" => matches_branch(&pr.base_ref, value),
            "head" => matches_branch(&pr.head_ref, value),
            "body" => pr.body.to_lowercase().contains(value),
            "ticket" => is_ticket_key(value) && matches_ticket(pr, ticket_url, value),
            "label" => pr
                .labels
                .iter()
                .any(|label| label.name.to_lowercase() == value),
            "is" => match value {
                "draft" => pr.draft,
                "approved" => approved(pr),
                "failing" => is_red(check_rollup(pr)),
                "blocked" => pr.requested || pr.rerequested,
                "mine" => pr.mine,
                "assigned" => !pr.assignees().is_empty(),
                "stale" => {
                    now.saturating_sub(pr.last_activity_at.unwrap_or(pr.updated)) > 3 * 86400
                }
                "conflicted" => pr.conflicted,
                _ => false,
            },
            "" => {
                if value.starts_with("https://") {
                    return url::Url::parse(value).is_ok_and(|url| pr.matches_page(&url));
                }
                if let Some((repo, number)) = pull_reference(value) {
                    return pr.number == number
                        && (repo.is_empty() || pr.repo.eq_ignore_ascii_case(repo));
                }
                if is_ticket_key(value) {
                    return matches_ticket(pr, ticket_url, value)
                        || [&pr.repo, &pr.author, &pr.author_display_name]
                            .into_iter()
                            .any(|text| contains_ticket(text, value))
                        || pr.labels.iter().any(|label| contains_ticket(&label.name, value));
                }
                matches_text(pr, value)
            }
            _ => matches_text(pr, value),
        };

        self.groups.iter().all(|group| {
            if matches!(group.field.as_str(), "path" | "touches") {
                // Unknown paths satisfy neither the term nor its negation.
                return group.admits_paths(row).is_some_and(|hit| hit != group.negated);
            }
            group
                .values
                .iter()
                .any(|value| matches(&group.field, value))
                != group.negated
        })
    }
}

fn scoped_owner(scope: &str) -> Option<(&str, &str)> {
    scope
        .split_once(':')
        .filter(|(kind, owner)| matches!(*kind, "only" | "hide") && !owner.is_empty())
}

pub fn owner_admits(pr: &PullRequest, scope: &str) -> bool {
    match scoped_owner(scope) {
        Some((kind, owner)) => {
            (pr.owner.to_lowercase() == owner.to_lowercase()) == (kind == "only")
        }
        None => true,
    }
}

pub fn owner_options<'a>(rows: &[Rank<'a>], scope: &'a str) -> Vec<&'a str> {
    let mut owners = BTreeMap::new();
    if let Some((_, owner)) = scoped_owner(scope) {
        owners.insert(owner.to_lowercase(), owner);
    }
    for row in rows {
        owners
            .entry(row.pr.owner.to_lowercase())
            .or_insert(row.pr.owner.as_str());
    }
    owners.into_values().collect()
}

pub fn search_values<'a>(
    rows: &'a [Rank<'a>],
    scope: &str,
) -> BTreeMap<&'static str, BTreeSet<&'a str>> {
    let mut values = BTreeMap::<_, BTreeSet<_>>::new();
    for row in rows.iter().filter(|row| owner_admits(row.pr, scope)) {
        let pr = row.pr;
        for (field, value) in [
            ("repo", &pr.repo),
            ("org", &pr.owner),
            ("author", &pr.author),
            ("base", &pr.base_ref),
            ("head", &pr.head_ref),
        ] {
            if !value.is_empty() {
                values.entry(field).or_default().insert(value.as_str());
            }
        }
        values
            .entry("label")
            .or_default()
            .extend(pr.labels.iter().map(|label| label.name.as_str()));
        values
            .entry("assignee")
            .or_default()
            .extend(pr.assignees().iter().map(|assignee| assignee.login.as_str()));
        for rule in &row.path_rules {
            values.entry("touches").or_default().insert(rule.name.as_str());
        }
    }
    values
}

pub fn validate_filter_query(query: &str) -> Result<(), String> {
    if !quotes_balanced(query) {
        return Err("Close the quoted phrase before saving.".into());
    }
    if terms(query).next().is_none() {
        return Err("Enter a search query.".into());
    }
    Ok(())
}

pub fn toggle_filter(query: &str, filter: &str) -> String {
    let filter_terms: Vec<_> = terms(filter).collect();
    let mut words = tokens(query);
    if Query::new(query).contains_filter(filter) {
        words
            .retain(|word| QueryTerm::parse(word).is_none_or(|term| !filter_terms.contains(&term)));
        return words.join(" ");
    }
    let mut existing: Vec<_> = terms(query).collect();
    let mut next = if quotes_balanced(query) {
        query.trim_end().to_owned()
    } else {
        // Live search accepts an unfinished phrase. End it before appending new terms.
        format!("{query}\"")
    };
    for word in tokens(filter) {
        if let Some(term) = QueryTerm::parse(word).filter(|term| !existing.contains(term)) {
            if !next.is_empty() {
                next.push(' ');
            }
            next.push_str(word);
            existing.push(term);
        }
    }
    next
}

pub fn sections<'a>(rows: impl Iterator<Item = &'a Rank<'a>>) -> Value {
    let mut grouped = BTreeMap::<(i8, bool), Vec<Value>>::new();
    let mut seen = HashSet::new();
    let rows = rows.collect::<Vec<_>>();
    let section_for = |item: &Rank<'_>| {
        if item.urgency.is_some() {
            (-1, false)
        } else {
            (item.tier as i8, item.awaiting_checks)
        }
    };
    let review_sections: HashMap<_, _> = rows
        .iter()
        .filter(|item| item.bucket == "needsMyReview")
        .map(|item| (item.pr.id.as_str(), section_for(item)))
        .collect();
    for item in rows {
        if seen.insert(&item.pr.id) {
            let section = if item.bucket == "needsMyReview" {
                // Only anchor to a PR displayed in this review list. Filters may hide the base.
                item.stack
                    .iter()
                    .find_map(|pr| review_sections.get(pr.id.as_str()).copied())
                    .unwrap_or_else(|| section_for(item))
            } else {
                section_for(item)
            };
            grouped.entry(section).or_default().push(item.to_json());
        }
    }
    json!(grouped
        .into_iter()
        .map(|((section, awaiting_checks), rows)| {
            let (id, title) = if section < 0 {
                ("urgent".to_owned(), "Urgent")
            } else if awaiting_checks {
                ("checksRunning".to_owned(), "Checks running")
            } else {
                (section.to_string(), TIERS[section as usize])
            };
            json!({ "id": id, "title": title, "rows": rows })
        })
        .collect::<Vec<_>>())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        demo,
        model::{now, ChangedPaths, Label, PathRule},
    };

    #[test]
    fn rank_explanations_match_placement_fixtures() {
        let now = 24 * 3600;
        let sample = |number: u32, age: i64| PullRequest {
            id: number.to_string(),
            number,
            account_id: "example".into(),
            repo: "example/project".into(),
            author: "author".into(),
            state: "open".into(),
            created: now - age * 3600,
            updated: now - age * 3600,
            base_ref: "main".into(),
            head_ref: format!("feature{number}"),
            additions: 15,
            deletions: 5,
            checks: "success".into(),
            mergeable: true,
            ..Default::default()
        };
        let cases = [
            PullRequest {
                requested: true,
                checks: "failure".into(),
                ..sample(1, 2)
            },
            PullRequest {
                requested: true,
                bot: true,
                labels: ["urgent", "later"]
                    .map(|name| Label {
                        name: name.into(),
                        color: "ff0000".into(),
                    })
                    .into(),
                checks: "failure".into(),
                base_ref: "feature1".into(),
                ..sample(2, 5)
            },
            PullRequest {
                mine: true,
                author: "viewer".into(),
                checks: "pending".into(),
                required_checks: Some("pending".into()),
                review_decision: "approved".into(),
                ..sample(3, 2)
            },
            PullRequest {
                draft: true,
                ..sample(4, 2)
            },
            PullRequest {
                followed: true,
                reviewer_count: 1,
                ..sample(5, 2)
            },
        ];
        let preferences = Preferences {
            urgent_labels: vec!["urgent".into()],
            deprioritized_labels: vec!["later".into()],
            followed_repos: vec!["example/project".into()],
            hide_drafts: false,
            ..Default::default()
        };
        let reference: BTreeMap<String, Vec<String>> =
            serde_json::from_str(include_str!("../../tests/fixtures/rank-explanation.json"))
                .unwrap();
        let rows = rank(&cases, &preferences, &[], now);
        assert_eq!(rows.len(), reference.len());
        for row in rows {
            let expected = reference[&row.pr.id]
                .iter()
                .map(|line| {
                    // The fixture prose says half-day; the waiting band is four hours.
                    line.replace("same half-day", "same 4-hour waiting band")
                })
                .collect::<Vec<_>>();
            assert_eq!(
                row.to_json()["rankExplanation"],
                json!(expected),
                "PR {}",
                row.pr.id
            );
        }
    }

    #[test]
    fn author_blocked_reviews_move_to_watching_unless_urgent() {
        let now = 20_000;
        let requested = PullRequest {
            id: "asked".into(),
            state: "open".into(),
            requested: true,
            checks: "success".into(),
            created: now - 3 * 3600,
            ..PullRequest::default()
        };
        let prefs = Preferences::default();
        for (mut pr, reason) in [
            (
                PullRequest {
                    checks: "failure".into(),
                    ..requested.clone()
                },
                "failing checks",
            ),
            (
                PullRequest {
                    checks: "pending".into(),
                    ..requested.clone()
                },
                "checks still running",
            ),
            (
                PullRequest {
                    checks_unfinished: true,
                    ..requested.clone()
                },
                "checks still running",
            ),
            (
                PullRequest {
                    required_checks: Some("pending".into()),
                    ..requested.clone()
                },
                "checks still running",
            ),
            (
                PullRequest {
                    check_runs: vec![json!({"state": "in_progress"})],
                    ..requested.clone()
                },
                "checks still running",
            ),
            (
                PullRequest {
                    merge_checks_running: true,
                    ..requested.clone()
                },
                "checks still running",
            ),
            (
                PullRequest {
                    conflicted: true,
                    ..requested.clone()
                },
                "conflicts",
            ),
            (
                PullRequest {
                    head_committed_at: Some(now - 30),
                    bot_reviewed_at: Some(now - 3600),
                    ..requested.clone()
                },
                "a review bot",
            ),
        ] {
            let held = rank(std::slice::from_ref(&pr), &prefs, &[], now);
            assert_eq!((held[0].bucket, held[0].tier), ("watching", 9));
            assert!(held[0].reason.contains(reason), "{}", held[0].reason);
            pr.labels.push(Label {
                name: "security".into(),
                ..Label::default()
            });
            let urgent = rank(std::slice::from_ref(&pr), &prefs, &[], now);
            assert_eq!(urgent[0].bucket, "needsMyReview");
            let groups = sections(urgent.iter());
            assert_eq!(groups[0]["title"], "Urgent");
            assert_eq!(groups[0]["rows"][0]["tier"], 8);
        }
    }

    #[test]
    fn unrequested_ready_prs_need_my_review() {
        let now = 20_000;
        let prefs = Preferences {
            followed_repos: vec!["acme/app".into()],
            ..Preferences::default()
        };
        let open = PullRequest {
            id: "open".into(),
            repo: "acme/app".into(),
            state: "open".into(),
            checks: "success".into(),
            has_human_review: Some(false),
            created: now - 3600,
            ..PullRequest::default()
        };
        let bucket = |pr: PullRequest| rank(std::slice::from_ref(&pr), &prefs, &[], now)[0].bucket;
        assert_eq!(bucket(open.clone()), "needsMyReview");
        assert_eq!(bucket(PullRequest { followed: true, ..open.clone() }), "needsMyReview");
        assert_eq!(bucket(PullRequest { reviewer_count: 1, ..open.clone() }), "watching");
        assert_eq!(bucket(PullRequest { has_human_review: Some(true), ..open.clone() }), "watching");
        assert_eq!(bucket(PullRequest { review_decision: "approved".into(), ..open.clone() }), "watching");
        assert_eq!(bucket(PullRequest { viewer_review_state: "changes_requested".into(), ..open.clone() }), "watching");
        assert_eq!(bucket(PullRequest { checks: "failure".into(), ..open.clone() }), "watching");
        assert_eq!(bucket(PullRequest { checks: "pending".into(), ..open.clone() }), "watching");
        assert_eq!(bucket(PullRequest { followed: true, reviewer_count: 1, ..open.clone() }), "following");
        assert_eq!(bucket(PullRequest { followed: true, checks: "failure".into(), ..open.clone() }), "following");
        assert_eq!(bucket(PullRequest { mine: true, ..open }), "mine");
    }

    #[test]
    fn four_hour_waiting_bands_sort_small_first_and_thresholds_use_exact_clocks() {
        let now = 24 * 3600;
        let make = |number: u32, age: i64, lines: u32| PullRequest {
            id: format!("a#{number}"),
            number,
            state: "open".into(),
            requested: true,
            review_decision: "review_required".into(),
            created: now - age,
            updated: now - age,
            additions: lines,
            ..PullRequest::default()
        };
        let prs = [
            make(101, 11 * 3600, 900),
            make(102, 20 * 3600, 900),
            make(100, 10 * 3600, 20),
        ];
        let prefs = Preferences::default();
        let rows = rank(&prs, &prefs, &[], now);
        assert_eq!(
            rows.iter().map(|row| row.pr.number).collect::<Vec<_>>(),
            [102, 100, 101]
        );
        assert!(rows.iter().all(|row| row.tier == 6));

        let boundary = [make(1, 4 * 3600, 20), make(2, 4 * 3600 + 1, 20)];
        let rows = rank(&boundary, &prefs, &[], now);
        assert_eq!(
            rows.iter()
                .map(|row| (row.pr.number, row.tier))
                .collect::<Vec<_>>(),
            [(2, 6), (1, 8)]
        );
        let prefs = Preferences {
            first_review_overdue_hours: 6.0,
            ..prefs
        };
        assert!(rank(&boundary, &prefs, &[], now)
            .iter()
            .all(|row| row.tier == 8));
    }

    #[test]
    fn respects_review_obligations_and_stack_merge_order() {
        let prs = demo::pull_requests();
        let prefs = Preferences {
            muted_repos: vec!["acme/*".into()],
            ..Preferences::default()
        };
        let ranked = rank(&prs, &prefs, &[], now());
        assert!(ranked.iter().any(|row| row.pr.number == 107));
        assert!(!ranked.iter().any(|row| row.pr.number == 201));
        let ranked = rank(&prs, &Preferences::default(), &[], now());
        let parent = ranked.iter().find(|row| row.pr.number == 201).unwrap();
        let child = ranked.iter().find(|row| row.pr.number == 202).unwrap();
        assert!(parent.ready);
        assert_eq!(child.stack_position, 1);
        assert!(!child.ready);
        assert_eq!(
            child.to_json()["stackBase"],
            json!({"id":parent.pr.id,"number":201})
        );
    }

    #[test]
    fn review_sections_keep_visible_stack_dependencies_in_order() {
        let base = PullRequest {
            id: "base".into(),
            head_ref: "base".into(),
            base_ref: "main".into(),
            requested: true,
            ..Default::default()
        };
        let child = PullRequest {
            id: "child".into(),
            head_ref: "child".into(),
            base_ref: "base".into(),
            labels: vec![Label {
                name: "urgent".into(),
                color: "ff0000".into(),
            }],
            ..base.clone()
        };
        let prefs = Preferences {
            urgent_labels: vec!["urgent".into()],
            ..Default::default()
        };
        let prs = [child, base];
        let ranked = rank(&prs, &prefs, &[], now());
        assert!(ranked.iter().all(|row| row.bucket == "needsMyReview"));
        let grouped = sections(ranked.iter());
        assert_eq!(grouped.as_array().unwrap().len(), 1);
        assert_eq!(grouped[0]["rows"][0]["id"], "base");
        assert_eq!(grouped[0]["rows"][1]["id"], "child");
        let filtered = sections(ranked.iter().filter(|row| row.pr.id == "child"));
        assert_eq!(filtered[0]["id"], "urgent");
    }

    #[test]
    fn native_membership_keeps_absolute_positions_and_takes_precedence_over_branch_names() {
        let make = |id: &str, head: &str, base: &str, position| PullRequest {
            id: id.into(),
            head_ref: head.into(),
            base_ref: base.into(),
            native_stack: (position > 0).then(|| crate::model::NativeStack {
                id: "stack".into(),
                position,
                size: 5,
                base_ref: "main".into(),
            }),
            mine: true,
            mergeable: true,
            review_decision: "approved".into(),
            ..Default::default()
        };
        let prs = [
            make("upper", "first", "main", 4),
            make("lower", "second", "first", 2),
            make("branch", "third", "first", 0),
            make("child", "fourth", "third", 0),
        ];
        let rows = rank(&prs, &Preferences::default(), &[], now());
        let row = |id| rows.iter().find(|r| r.pr.id == id).unwrap();
        assert_eq!(
            row("upper")
                .stack
                .iter()
                .map(|pr| pr.id.as_str())
                .collect::<Vec<_>>(),
            ["lower", "upper"]
        );
        assert_eq!(row("lower").to_json()["stackPosition"], 2);
        assert_eq!(row("upper").to_json()["stack"], 5);
        assert!(!row("lower").looks_ready);
        assert_eq!(row("child").stack.len(), 2);
        assert_eq!(row("branch").stack_position, 0);
    }

    #[test]
    fn lowest_open_native_member_is_ready_once_the_members_below_it_merge() {
        let make = |id: &str, base: &str, position| PullRequest {
            id: id.into(),
            number: position as u32,
            head_ref: id.into(),
            base_ref: base.into(),
            native_stack: Some(crate::model::NativeStack {
                id: "stack".into(),
                position,
                size: 7,
                base_ref: "main".into(),
            }),
            mine: true,
            mergeable: true,
            state: "open".into(),
            review_decision: "approved".into(),
            ..Default::default()
        };
        // GitHub retargets the lowest open member to the stack's base and keeps its position.
        let mut prs = [make("sixth", "main", 6), make("seventh", "sixth", 7)];
        let rows = rank(&prs, &Preferences::default(), &[], now());
        let row = |id| rows.iter().find(|row| row.pr.id == id).unwrap();
        assert_eq!((row("sixth").tier, row("sixth").ready), (0, true));
        let sixth = row("sixth").to_json();
        assert_eq!((&sixth["stackPosition"], &sixth["stackBase"]), (&json!(6), &Value::Null));
        assert!(!sixth["rankExplanation"].to_string().contains("downstack"));
        let seventh = row("seventh").to_json();
        assert_eq!(seventh["looksReadyToMerge"], false);
        assert_eq!(seventh["stackBase"], json!({"id":"sixth","number":6}));
        assert!(seventh["rankExplanation"].to_string().contains("downstack"));

        prs[0].checks = "pending".into();
        let rows = rank(&prs, &Preferences::default(), &[], now());
        assert!(rows.iter().find(|row| row.pr.id == "sixth").unwrap().awaiting_checks);

        // An open base that is not in the inbox still holds the pull request back.
        let hidden = [make("seventh", "sixth", 7)];
        let rows = rank(&hidden, &Preferences::default(), &[], now());
        assert!(!rows[0].ready);
        assert_eq!(rows[0].to_json()["stackBase"], Value::Null);
    }

    #[test]
    fn finished_rows_keep_their_bucket_and_forks_use_the_deepest_open_path() {
        let make = |id: &str, account: &str, base: &str, head: &str| PullRequest {
            id: id.into(),
            account_id: account.into(),
            base_ref: base.into(),
            head_ref: head.into(),
            repo: "example/widgets".into(),
            mine: true,
            mergeable: true,
            state: "open".into(),
            review_decision: "approved".into(),
            ..PullRequest::default()
        };
        let prs = [
            make("base", "first", "main", "base"),
            PullRequest {
                created: -1,
                ..make("old-duplicate", "first", "main", "base")
            },
            make("short", "first", "base", "side"),
            make("middle", "first", "base", "middle"),
            make("long", "first", "middle", "long"),
            PullRequest {
                state: "merged".into(),
                ..make("merged", "first", "main", "closed-head")
            },
            make("after-closed", "first", "closed-head", "another"),
            make("other-account", "second", "base", "side"),
            make("cycle-a", "first", "cycle-b", "cycle-a"),
            make("cycle-b", "first", "cycle-a", "cycle-b"),
        ];
        let rows = rank(&prs, &Preferences::default(), &[], 100);
        let row = |id| rows.iter().find(|row| row.pr.id == id).unwrap();
        assert!(rows.iter().all(|row| row.pr.id != "merged"));
        assert_eq!((row("base").stack.len(), row("base").ready), (3, true));
        assert_eq!(
            (row("middle").stack_position, row("middle").ready),
            (1, false)
        );
        assert_eq!((row("short").stack.len(), row("short").ready), (2, false));
        assert_eq!((row("long").stack_position, row("long").ready), (2, false));
        for id in [
            "old-duplicate",
            "cycle-a",
            "cycle-b",
            "other-account",
            "after-closed",
        ] {
            assert!(row(id).stack.is_empty(), "{id}");
        }
        assert!(row("after-closed").ready);
        assert!(row("other-account").ready);
        let ids: Vec<_> = rows.iter().map(|row| row.pr.id.as_str()).collect();
        assert_eq!(&ids[..4], &["after-closed", "base", "middle", "short"]);
    }

    #[test]
    fn merge_readiness_distinguishes_unknown_thread_and_approval_policy() {
        let mut pr = PullRequest {
            state: "open".into(),
            mine: true,
            mergeable: true,
            unresolved_threads: 1,
            review_decision: "approved".into(),
            ..PullRequest::default()
        };
        assert!(is_ready(&pr));
        pr.requires_resolving_threads = Some(true);
        assert!(!is_ready(&pr));
        pr.requires_resolving_threads = Some(false);
        assert!(is_ready(&pr));
        pr.review_decision.clear();
        assert!(!is_ready(&pr));
        pr.approvals_required = Some(false);
        assert!(is_ready(&pr));
        pr.review_decision = "review_required".into();
        assert!(!is_ready(&pr));
        pr.approvals_required = Some(true);
        pr.review_decision = "approved".into();
        pr.checks = "pending".into();
        pr.required_checks = Some("pending".into());
        let rows = rank(std::slice::from_ref(&pr), &Preferences::default(), &[], 100);
        assert_eq!((rows[0].tier, rows[0].ready), (0, false));
        let groups = sections(rows.iter());
        assert_eq!(groups[0]["title"], "Checks running");
        assert_eq!(groups[0]["rows"][0]["ready"], false);
        assert_ne!(groups[0]["rows"][0]["phonePrimary"], "merge");
    }

    #[test]
    fn watched_rows_look_ready_to_merge_in_the_status_strip() {
        let pr = PullRequest {
            id: "watched".into(),
            state: "open".into(),
            mergeable: true,
            checks: "success".into(),
            review_decision: "approved".into(),
            ..PullRequest::default()
        };
        let rows = rank(std::slice::from_ref(&pr), &Preferences::default(), &[], 100);
        let row = &sections(rows.iter())[0]["rows"][0];
        // Not the viewer's PR: the Mine tier's `ready` stays false, the status strip still merges.
        assert_eq!((row["ready"].clone(), row["looksReadyToMerge"].clone()), (json!(false), json!(true)));

        let failing = PullRequest { checks: "failure".into(), required_checks: Some("failure".into()), ..pr };
        let rows = rank(std::slice::from_ref(&failing), &Preferences::default(), &[], 100);
        assert_eq!(sections(rows.iter())[0]["rows"][0]["looksReadyToMerge"], false);
    }

    #[test]
    fn only_your_rows_show_what_they_are_in_transit_for() {
        // Ready to merge, only CI left -> clock; anything else running CI -> nothing.
        let pr = PullRequest {
            id: "mine".into(),
            state: "open".into(),
            mine: true,
            mergeable: true,
            checks: "pending".into(),
            required_checks: Some("pending".into()),
            review_decision: "approved".into(),
            ..PullRequest::default()
        };
        let row = |pr: &PullRequest| {
            let rows = rank(std::slice::from_ref(pr), &Preferences::default(), &[], 100);
            sections(rows.iter())[0]["rows"][0].clone()
        };
        assert_eq!(row(&pr)["inTransit"], json!({"kind": "checks"}));
        let unapproved = PullRequest { review_decision: "review_required".into(), ..pr.clone() };
        assert!(row(&unapproved)["inTransit"].is_null());
        let watched = PullRequest { mine: false, ..pr.clone() };
        assert!(row(&watched)["inTransit"].is_null());
        assert_eq!(row(&pr)["lastActivityAt"], json!(pr.updated));
    }

    #[test]
    fn a_pr_from_your_other_account_is_still_reviewable() {
        let pr = PullRequest {
            id: "other-account".into(),
            state: "open".into(),
            author: "second".into(),
            mine: false,
            checks: "success".into(),
            requested: true,
            ..PullRequest::default()
        };
        let accounts = [
            Account { login: "first".into(), enabled: true, ..Account::default() },
            Account { login: "second".into(), enabled: true, ..Account::default() },
        ];
        let rows = rank(std::slice::from_ref(&pr), &Preferences::default(), &accounts, 100);
        let row = rows[0].to_json();
        assert_eq!(row["mine"], true, "bucketed with your own pull requests");
        assert_eq!(row["viewerCanReview"], true, "viewerCanReview is per account");
        assert_eq!(row["viewerDidAuthor"], false);
        assert_ne!(row["phonePrimary"], "askForReview");
    }

    #[test]
    fn merge_blockers_are_ordered_and_bypass_must_match_the_current_reasons() {
        let mut pr = PullRequest {
            state: "open".into(),
            checks: "failure".into(),
            required_checks: Some("failure".into()),
            review_decision: "changes_requested".into(),
            unresolved_threads: 2,
            requires_resolving_threads: Some(true),
            mergeability: Some(Mergeability::Behind),
            base_ref: "main".into(),
            ..PullRequest::default()
        };
        let expected = json!([
            "Required checks are failing",
            "Changes requested",
            "2 unresolved threads",
            "Behind main — update the branch first"
        ]);
        assert_eq!(merge_status(&pr)["reasons"], expected);
        assert_eq!(merge_status(&pr)["showInVerdict"], true);
        assert_eq!(merge_status(&pr)["verdictIcon"], "lock");
        assert!(check_merge(&pr, &Value::Null).is_err());
        let confirmed = json!({"bypassReasons": expected});
        assert!(check_merge(&pr, &confirmed).is_ok());
        pr.unresolved_threads = 1;
        assert!(check_merge(&pr, &confirmed).is_err());
        pr.viewer_can_bypass = Some(false);
        assert!(check_merge(&pr, &Value::Null).is_ok());
        pr.draft = true;
        assert!(check_merge(&pr, &confirmed).is_err());
        pr.state = "merged".into();
        assert_eq!(merge_status(&pr)["reasons"], json!(["Already merged"]));

        let mut pending = PullRequest {
            state: "open".into(),
            mine: true,
            checks: "pending".into(),
            review_decision: "approved".into(),
            mergeability: Some(Mergeability::Blocked),
            ..PullRequest::default()
        };
        let prefs = Preferences::default();
        assert_ne!(
            rank(std::slice::from_ref(&pending), &prefs, &[], 100)[0].tier,
            0
        );
        pending.mergeability = None;
        pending.required_checks = Some("pending".into());
        assert_eq!(
            rank(std::slice::from_ref(&pending), &prefs, &[], 100)[0].tier,
            0
        );
        pending.checks = "success".into();
        pending.required_checks = None;
        assert_eq!(merge_status(&pending)["computing"], true);
        assert!(check_merge(&pending, &Value::Null).is_err());
    }

    #[test]
    fn a_failing_optional_check_does_not_require_a_bypass() {
        let mut pr = PullRequest {
            state: "open".into(),
            mine: true,
            approvals_required: Some(false),
            mergeable: true,
            mergeability: Some(Mergeability::Clear),
            checks: "failure".into(),
            viewer_can_bypass: Some(true),
            ..PullRequest::default()
        };
        assert_eq!(merge_status(&pr)["requiresBypass"], false);
        assert!(check_merge(&pr, &Value::Null).is_ok());
        assert!(is_ready(&pr));
        let rows = rank(std::slice::from_ref(&pr), &Preferences::default(), &[], 100);
        let groups = sections(rows.iter());
        assert_eq!(groups[0]["title"], "Ready to merge");
        let row = &groups[0]["rows"][0];
        assert_eq!(row["optionalChecksFailing"], true);
        assert_eq!(row["phonePrimary"], "merge");

        pr.required_checks = Some("failure".into());
        let rows = rank(std::slice::from_ref(&pr), &Preferences::default(), &[], 100);
        let groups = sections(rows.iter());
        assert_eq!(groups[0]["title"], "Checks failing");
        assert_eq!(groups[0]["rows"][0]["optionalChecksFailing"], false);
        pr.required_checks = None;

        pr.mergeability = Some(Mergeability::Computing);
        assert_eq!(merge_status(&pr)["requiresBypass"], false);
        assert!(check_merge(&pr, &Value::Null).is_err());
    }

    #[test]
    fn optional_wait_and_rule_bypass_require_distinct_confirmations() {
        let mut pr = PullRequest {
            state: "open".into(),
            mine: true,
            mergeable: true,
            mergeability: Some(Mergeability::Clear),
            approvals_required: Some(false),
            viewer_can_bypass: Some(false),
            checks: "failure".into(), // cached aggregate from before rollup normalization
            check_runs: vec![json!({"state":"waiting"}), json!({"state":"success"})],
            check_count: Some(2),
            ..PullRequest::default()
        };
        let finished = PullRequest { id: "done".into(), checks: "success".into(), check_runs: vec![], ..pr.clone() };
        let pulls = [pr.clone(), finished];
        let groups = sections(rank(&pulls, &Preferences::default(), &[], 100).iter());
        assert_eq!(groups[0]["title"], "Ready to merge");
        assert_eq!(groups[1]["title"], "Checks running");
        let row = &groups[1]["rows"][0];
        assert_eq!(row["checks"], "pending");
        assert_eq!(row["inTransit"]["kind"], "checks");
        assert_eq!(row["looksReadyToMerge"], false);
        assert_ne!(row["phonePrimary"], "merge");
        assert_eq!(row["mergeStatus"]["canOverrideChecks"], true);
        assert_eq!(row["mergeStatus"]["requiresBypass"], false);
        assert!(!is_ready(&pr));
        assert!(check_merge(&pr, &Value::Null).is_err());
        let optional = json!({"checksOverride": ["Checks still running"]});
        assert!(check_merge(&pr, &optional).is_ok());

        pr.mergeability = Some(Mergeability::Blocked);
        pr.required_checks = Some("queued".into());
        let reasons = json!(["Required checks still running"]);
        let with_bypass = json!({"checksOverride": reasons, "bypassReasons": reasons});
        assert_eq!(merge_status(&pr)["canOverrideChecks"], false);
        assert!(check_merge(&pr, &with_bypass).is_err());
        pr.viewer_can_bypass = Some(true);
        assert_eq!(merge_status(&pr)["canOverrideChecks"], true);
        assert_eq!(merge_status(&pr)["requiresBypass"], true);
        assert!(check_merge(&pr, &optional).is_err());
        assert!(check_merge(&pr, &json!({"bypassReasons":reasons})).is_err());
        assert!(check_merge(&pr, &json!({"checksOverride":reasons})).is_err());
        assert!(check_merge(&pr, &with_bypass).is_ok());

        pr.mergeability = Some(Mergeability::Computing);
        assert_eq!(merge_status(&pr)["canOverrideChecks"], false);
        assert!(check_merge(&pr, &with_bypass).is_err());
        pr.mergeability = Some(Mergeability::Clear);
        pr.required_checks = None;
        pr.check_runs[0]["state"] = json!("success");
        pr.checks = "success".into();
        assert!(is_ready(&pr));
        assert!(check_merge(&pr, &optional).is_err());
        assert!(check_merge(&pr, &Value::Null).is_ok());
    }

    #[test]
    fn bot_settling_expires_at_two_hours_and_new_commits_restore_the_rereview_tier() {
        let mut pr = PullRequest {
            id: "asked".into(),
            requested: true,
            state: "open".into(),
            checks: "success".into(),
            bot_reviewed_at: Some(50),
            head_committed_at: Some(100),
            ..PullRequest::default()
        };
        let bucket =
            |pr, now| rank(std::slice::from_ref(pr), &Preferences::default(), &[], now)[0].bucket;
        assert_eq!(bucket(&pr, 7299), "watching");
        assert_eq!(bucket(&pr, 7300), "needsMyReview");
        pr.requested = false;
        pr.bot_reviewed_at = None;
        pr.viewer_review_state = "changes_requested".into();
        pr.viewer_reviewed_at = Some(80);
        let rows = rank(
            std::slice::from_ref(&pr),
            &Preferences::default(),
            &[],
            3700,
        );
        assert_eq!(rows[0].tier, 3);
        assert_eq!(
            rows[0].reason,
            "Re-review requested 1 hours ago after you requested changes"
        );
    }

    #[test]
    fn combines_query_fields_and_preserves_quoted_terms() {
        let prs = demo::pull_requests();
        let at = now();
        let ranked = rank(&prs, &Preferences::default(), &[], at);
        let query = Query::new(r#"repo:acme/* author:sam author:ada -is:draft "card numbers""#);
        let found = ranked
            .iter()
            .filter(|row| query.admits(row, at, None))
            .map(|row| row.pr.number)
            .collect::<Vec<_>>();
        assert_eq!(found, [107]);
        let query = Query::new("is:stale is:approved");
        assert_eq!(
            ranked
                .iter()
                .filter(|row| query.admits(row, at, None))
                .map(|row| row.pr.number)
                .collect::<Vec<_>>(),
            [304]
        );
    }

    #[test]
    fn matches_fields_boundaries_and_literal_query_text() {
        let now = 1_800_000_000;
        let old = now - 3 * 86_400;
        let entries = [
            PullRequest {
                id: "match".into(),
                number: 107,
                title: "Fix login for path\\key".into(),
                owner: "Acme".into(),
                repo: "Acme/Widgets".into(),
                author: "Ada".into(),
                base_ref: "release/2026".into(),
                head_ref: "feature/login".into(),
                labels: vec![Label {
                    name: "Néeds review".into(),
                    ..Label::default()
                }],
                checks: "failure".into(),
                review_decision: "approved".into(),
                last_activity_at: Some(old - 1),
                updated: old - 10,
                ..PullRequest::default()
            },
            PullRequest {
                id: "boundary".into(),
                title: "Other change".into(),
                last_activity_at: Some(old),
                updated: old - 20,
                ..PullRequest::default()
            },
        ];
        let rows = rank(&entries, &Preferences::default(), &[], now);
        let find = |id| rows.iter().find(|row| row.pr.id == id).unwrap();
        let first = find("match");
        let edge = find("boundary");

        for token in [
            "REPO:widgets",
            "repo:ACME/* org:acme",
            "base:RELEASE/2026",
            "base:main target:release/* -base:release/2025",
            r#"AuThOr:aDa label:"néeds review""#,
            r#""fix login"#,
            r#"path\key"#,
            "#107",
            "author:@Ada",
            "typo:login typo:other",
            "repo: -label: -is:draft",
            "is:approved is:failing is:stale",
            "-author:sam -author:octocat",
        ] {
            assert!(Query::new(token).admits(first, now, None), "{token}");
        }
        for token in [
            "repo:ac*/wid*",
            "base:feature/login",
            "base:release",
            "-target:release/*",
            "author:a*",
            "label:néeds*",
            "is:unknown",
            "is:approved is:mine",
            "-label:wip -label:\"néeds review\"",
            "typo:login unrelated:missing",
        ] {
            assert!(!Query::new(token).admits(first, now, None), "{token}");
        }
        assert!(!Query::new("is:stale").admits(edge, now, None));
        assert!(Query::new("is:stale").admits(edge, now + 1, None));
    }

    #[test]
    fn path_terms_match_rules_and_globs_but_never_unknown_paths() {
        let row = |id: &str, repo: &str, paths: Option<(&[&str], bool)>| PullRequest {
            id: id.into(),
            repo: repo.into(),
            state: "open".into(),
            changed_paths: paths.map(|(files, complete)| ChangedPaths {
                files: files.iter().map(|path| ((*path).into(), None)).collect(),
                complete,
            }),
            ..PullRequest::default()
        };
        let prs = [
            row("hit", "acme/app", Some((&["db/Release_1.sql", "a.rs"], true))),
            row("miss", "acme/app", Some((&["a.rs"], true))),
            row("unknown", "acme/app", None),
            row("partial", "acme/app", Some((&["a.rs"], false))),
            row("uncovered", "other/app", None),
        ];
        let rule = PathRule {
            name: "Release SQL".into(),
            patterns: vec!["release_*.sql".into()],
            repo: "acme/*".into(),
            ..PathRule::default()
        };
        let prefs = Preferences { path_rules: vec![rule], ..Preferences::default() };
        let rows = rank(&prs, &prefs, &[], now());
        for (query, expected) in [
            (r#"touches:"release sql""#, vec!["hit"]),
            (r#"-touches:"Release SQL""#, vec!["miss", "uncovered"]),
            ("touches:nothing", vec![]),
            ("path:**/release_*.sql", vec!["hit"]),
            ("path:*.sql path:a.rs", vec!["hit", "miss", "partial"]),
            ("-path:*.sql", vec!["miss"]),
        ] {
            let query_match = Query::new(query);
            let mut found: Vec<_> =
                rows.iter().filter(|row| query_match.admits(row, now(), None)).map(|row| row.pr.id.as_str()).collect();
            found.sort_unstable();
            assert_eq!(found, expected, "{query}");
        }
        assert!(search_values(&rows, "all")["touches"].contains("Release SQL"));
        let hit = rows.iter().find(|row| row.pr.id == "hit").unwrap().to_json();
        assert_eq!(hit["pathRules"][0]["files"], 1);
        let unknown = rows.iter().find(|row| row.pr.id == "unknown").unwrap().to_json();
        assert!(unknown["pathRules"][0]["files"].is_null());
    }

    #[test]
    fn a_known_touches_match_wins_over_an_unknown_rule() {
        let prs = [PullRequest {
            id: "partial-hit".into(),
            repo: "acme/app".into(),
            state: "open".into(),
            changed_paths: Some(ChangedPaths {
                files: vec![("db/release.sql".into(), None)],
                complete: false,
            }),
            ..PullRequest::default()
        }];
        let rule = |name: &str, pattern: &str| PathRule {
            name: name.into(),
            patterns: vec![pattern.into()],
            ..PathRule::default()
        };
        let docs = rule("Docs", "*.md");
        let sql = rule("SQL", "*.sql");
        for path_rules in [vec![docs.clone(), sql.clone()], vec![sql.clone(), docs.clone()]] {
            let prefs = Preferences { path_rules, ..Preferences::default() };
            let rows = rank(&prs, &prefs, &[], now());
            let row = &rows[0];
            assert!(Query::new("touches:Docs touches:SQL").admits(row, now(), None));
            assert!(!Query::new("-touches:Docs -touches:SQL").admits(row, now(), None));
            assert!(!Query::new("touches:Docs").admits(row, now(), None));
            assert!(!Query::new("-touches:Docs").admits(row, now(), None));
        }
    }

    #[test]
    fn saved_path_rules_drop_what_could_never_match() {
        let rule = |name: &str, patterns: &[&str], repo: &str| PathRule {
            name: name.into(),
            color: "#D73A4A".into(),
            patterns: patterns.iter().map(|pattern| (*pattern).into()).collect(),
            repo: repo.into(),
        };
        let mut prefs = Preferences {
            path_rules: vec![
                rule(" Release  \"SQL\" ", &[" *.sql ", "*.sql", "", "! *_rollback.sql"], "HTTPS://github.com/Acme/App/pulls"),
                rule("release sql", &["*.md"], ""),
                rule("Only exclusions", &["!*.md"], ""),
                rule("Bad repository", &["*.md"], "acme"),
            ],
            ..Preferences::default()
        };
        prefs.normalize();
        assert_eq!(prefs.path_rules, [PathRule {
            name: "Release SQL".into(),
            color: "d73a4a".into(),
            patterns: vec!["*.sql".into(), "!*_rollback.sql".into()],
            repo: "acme/app".into(),
        }]);
    }

    #[test]
    fn scope_and_saved_filters_keep_the_owner_and_preserve_actionable_counts() {
        let row = |id: &str, owner: &str, title: &str| PullRequest {
            id: id.into(),
            owner: owner.into(),
            repo: format!("{owner}/widgets"),
            title: title.into(),
            requested: true,
            state: "open".into(),
            ..PullRequest::default()
        };
        let prs = [
            row("a", "Acme", "Fix login"),
            row("b", "acme", "Fix logout"),
            row("c", "Other", "Fix login"),
        ];
        let rows = rank(&prs, &Preferences::default(), &[], now());
        let query = toggle_filter(r#""Fix login""#, "is:blocked");
        let two_filters = toggle_filter(&query, "is:approved");
        assert_eq!(toggle_filter(&two_filters, "is:approved"), query);
        assert_eq!(toggle_filter(&query, "is:blocked"), r#""Fix login""#);
        let query = Query::new(&query);
        let visible_ids = |scope| {
            rows.iter()
                .filter(|row| {
                    row.waiting_on_viewer()
                        && owner_admits(row.pr, scope)
                        && query.admits(row, now(), None)
                })
                .map(|row| row.pr.id.as_str())
                .collect::<Vec<_>>()
        };
        assert_eq!(rows.iter().filter(|row| row.waiting_on_viewer()).count(), 3);
        assert_eq!(visible_ids("only:ACME"), ["a"]);
        assert_eq!(visible_ids("hide:acme"), ["c"]);
        assert_eq!(owner_options(&rows, "only:ACME"), ["ACME", "Other"]);
        assert_eq!(owner_options(&rows, "hide:Gone"), ["Acme", "Gone", "Other"]);
    }

    #[test]
    fn toggling_a_saved_query_preserves_quoted_phrases_and_reuses_existing_terms() {
        let filter = r#"base:main label:"needs review" is:failing"#;
        let query = r#"TARGET:main "mentions  is:failing""#;
        let added = toggle_filter(query, filter);
        assert_eq!(
            added,
            r#"TARGET:main "mentions  is:failing" label:"needs review" is:failing"#
        );
        assert!(!Query::new(query).contains_filter(filter));
        assert!(Query::new(&added).contains_filter(filter));
        assert_eq!(toggle_filter(&added, filter), r#""mentions  is:failing""#);
        assert_eq!(
            toggle_filter(r#""unfinished phrase"#, "base:main"),
            r#""unfinished phrase" base:main"#
        );
    }

    #[test]
    fn watch_follow_and_mute_precedence_uses_enabled_viewer_involvement() {
        let make = |id: &str, repo: &str| PullRequest {
            id: id.into(),
            repo: repo.into(),
            author: "person".into(),
            state: "open".into(),
            ..PullRequest::default()
        };
        let accounts = [
            Account {
                login: "ADA".into(),
                enabled: true,
                ..Account::default()
            },
            Account {
                login: "sam".into(),
                enabled: false,
                ..Account::default()
            },
        ];
        let preferences = Preferences {
            watched_repos: vec!["watched/*".into()],
            followed_repos: vec!["followed/*".into(), "muted/old".into()],
            muted_repos: vec!["muted/*".into()],
            muted_authors: vec!["botOther".into()],
            muted_labels: vec!["hidden".into()],
            hide_bot_authors: true,
            ..Preferences::default()
        };
        let prs = [
            PullRequest {
                requested: true,
                draft: true,
                bot: true,
                followed: true,
                author: "botOther".into(),
                ..make("protected", "muted/repo")
            },
            PullRequest {
                rerequested: true,
                labels: vec![Label {
                    name: "Hidden".into(),
                    ..Label::default()
                }],
                ..make("rereview", "muted/repo")
            },
            PullRequest {
                review_pending: true,
                ..make("pending", "muted/repo")
            },
            PullRequest {
                author: "Dependabot".into(),
                mine: true,
                ..make("own-bot", "watched/repo")
            },
            PullRequest {
                draft: true,
                author: "ada".into(),
                ..make("own-draft", "other/repo")
            },
            PullRequest {
                draft: true,
                ..make("other-draft", "watched/repo")
            },
            PullRequest {
                involved_logins: vec!["ada".into()],
                ..make("assigned", "other/repo")
            },
            PullRequest {
                involved_logins: vec!["sam".into()],
                ..make("disabled", "other/repo")
            },
            make("watched", "watched/repo"),
            make("bare", "other/repo"),
            PullRequest {
                followed: true,
                ..make("follow-slice", "followed/repo")
            },
            make("follow-involved", "followed/repo"),
            PullRequest {
                followed: true,
                ..make("follow-removed", "gone/repo")
            },
            PullRequest {
                followed: true,
                ..make("follow-muted", "muted/old")
            },
        ];
        let rows = rank(&prs, &preferences, &accounts, now());
        let mut ids = rows
            .iter()
            .map(|row| row.pr.id.as_str())
            .collect::<Vec<_>>();
        ids.sort_unstable();
        assert_eq!(
            ids,
            [
                "assigned",
                "follow-involved",
                "follow-slice",
                "own-draft",
                "protected",
                "rereview",
                "watched"
            ]
        );
        assert!(!rows
            .iter()
            .find(|row| row.pr.id == "own-draft")
            .is_some_and(|row| Query::new("is:mine").admits(row, now(), None)));
    }

    #[test]
    fn canonicalizes_settings_repository_patterns() {
        let mut prefs = Preferences {
            muted_repos: vec![
                " https://github.com/Acme/Widgets/pull/107 ".into(),
                "acme/widgets".into(),
                "acme/wid*".into(),
            ],
            watched_repos: vec!["ACME/*".into(), "bad".into()],
            followed_repos: vec![
                "example/repo/pull".into(),
                "https://example.test/owner/name/tree/topic".into(),
            ],
            ..Preferences::default()
        };
        prefs.normalize();
        assert_eq!(prefs.muted_repos, ["acme/widgets"]);
        assert_eq!(prefs.watched_repos, ["acme/*"]);
        assert_eq!(prefs.followed_repos, ["owner/name"]);
    }

    #[test]
    fn assigned_prs_move_to_mine_when_no_review_is_owed_and_exempt_bot_and_draft_hiding() {
        let accounts = vec![Account {
            id: "a".into(),
            login: "ada".into(),
            enabled: true,
            ..Account::default()
        }];
        let assignee = |login: &str| crate::model::Assignee {
            login: login.into(),
            name: login.into(),
            avatar_url: String::new(),
        };
        let base = PullRequest {
            account_id: "a".into(),
            repo: "acme/app".into(),
            owner: "acme".into(),
            state: "open".into(),
            checks: "success".into(),
            mergeable: true,
            review_decision: "approved".into(),
            has_approved_review: true,
            ..PullRequest::default()
        };
        let prs = vec![
            // Assigned to viewer with review still requested: stays in Needs my review.
            PullRequest {
                id: "review-first".into(),
                author: "dependabot[bot]".into(),
                bot: true,
                requested: true,
                review_decision: "review_required".into(),
                has_approved_review: false,
                assignees: Some(vec![assignee("ada")]),
                ..base.clone()
            },
            // Assigned to viewer with no review owed: moves into Mine, ready to merge, phone primary = merge.
            PullRequest {
                id: "owned-bot".into(),
                author: "dependabot[bot]".into(),
                bot: true,
                requested: false,
                assignees: Some(vec![assignee("ada")]),
                ..base.clone()
            },
            // Assigned draft by someone else: exempt from hide_drafts and lands on Mine phone tab.
            PullRequest {
                id: "assigned-draft".into(),
                author: "sam".into(),
                draft: true,
                assignees: Some(vec![assignee("ada")]),
                ..base.clone()
            },
            // Bot PR assigned to someone else: still hidden by hide_bot_authors.
            PullRequest {
                id: "other-bot".into(),
                author: "dependabot[bot]".into(),
                bot: true,
                assignees: Some(vec![assignee("priya")]),
                ..base.clone()
            },
        ];
        let prefs = Preferences {
            hide_bot_authors: true,
            hide_drafts: true,
            ..Preferences::default()
        };
        let rows = rank(&prs, &prefs, &accounts, now());
        let find = |id: &str| rows.iter().find(|row| row.pr.id == id);

        let review_first = find("review-first").expect("assigned review-requested bot PR stays visible");
        assert_eq!(review_first.bucket, "needsMyReview");
        assert!(review_first.viewer_can_review());

        let owned_bot = find("owned-bot").expect("assigned bot PR is exempt from hide_bot_authors");
        assert_eq!(owned_bot.bucket, "mine");
        assert_eq!(owned_bot.to_json()["accountId"], "a");
        assert!(owned_bot.ready);
        assert!(owned_bot.viewer_can_review());
        assert_eq!(owned_bot.phone_primary(), "merge");
        assert_eq!(owned_bot.explanation[0], "My pull requests: you are assigned to it.");

        let assigned_draft = find("assigned-draft").expect("assigned draft is exempt from hide_drafts");
        assert_eq!(assigned_draft.bucket, "drafts");
        assert_eq!(assigned_draft.phone_tab(), "mine");

        assert!(find("other-bot").is_none());

        // Search qualifiers: assignee:, assignee:@me, is:assigned, -is:assigned, and text search.
        assert!(Query::new("assignee:ada").admits(owned_bot, now(), None));
        assert!(Query::new("assignee:@Ada").admits(owned_bot, now(), None));
        assert!(Query::new("assignee:@me").admits(owned_bot, now(), None));
        assert!(Query::new("is:assigned").admits(owned_bot, now(), None));
        assert!(!Query::new("-is:assigned").admits(owned_bot, now(), None));
        assert!(!Query::new("assignee:sam").admits(owned_bot, now(), None));

        let values = search_values(&rows, "all");
        assert!(values.get("assignee").is_some_and(|set| set.contains("ada")));
    }

    #[test]
    fn removes_muted_rows_before_deriving_visible_stacks() {
        let base = PullRequest {
            id: "base".into(),
            repo: "acme/widgets".into(),
            head_ref: "feature".into(),
            labels: vec![Label {
                name: "mute me".into(),
                ..Label::default()
            }],
            ..PullRequest::default()
        };
        let top = PullRequest {
            id: "top".into(),
            repo: base.repo.clone(),
            base_ref: base.head_ref.clone(),
            head_ref: "feature-child".into(),
            mine: true,
            mergeable: true,
            review_decision: "approved".into(),
            ..PullRequest::default()
        };
        let prs = [base, top];
        let prefs = Preferences {
            muted_labels: vec!["mute me".into()],
            ..Preferences::default()
        };
        let visible = rank(&prs, &prefs, &[], now());
        assert_eq!(visible.len(), 1);
        assert_eq!(visible[0].pr.id, "top");
        assert!(visible[0].stack.is_empty());
        assert!(visible[0].ready);
    }
}
