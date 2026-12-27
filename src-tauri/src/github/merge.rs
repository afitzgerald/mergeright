use super::*;
use crate::model::{MergeOutcome, NativeStack};
use crate::storage::MergeAttempt;
use std::collections::BTreeMap;

type SelectedRevision = (String, String, String, String);

fn selected_revision(github: &GitHub<'_>, pr: &PullRequest) -> SelectedRevision {
    (
        github.scope.clone(),
        format!("{}#{}", github.graphql, pr.node_id),
        pr.updated_sha.clone(),
        pr.base_ref.clone(),
    )
}

#[derive(Clone)]
struct ObservedQueueEntry {
    enqueued_at: DateTime<chrono::FixedOffset>,
    queue_id: String,
}

// A timeline removal has no entry ID. Only look for a reason after observing an entry
// on this exact revision in the selected detail.
static OBSERVED_QUEUE_ENTRIES: LazyLock<TtlCache<SelectedRevision, ObservedQueueEntry>> =
    LazyLock::new(TtlCache::new);

fn queue_timestamp(item: &Value, key: &str) -> Option<DateTime<chrono::FixedOffset>> {
    DateTime::parse_from_rfc3339(item[key].as_str()?).ok()
}

fn queue_exit_reason<'a>(
    item: &'a Value,
    entry: &ObservedQueueEntry,
    head: &str,
) -> Option<&'a str> {
    let events = item["timelineItems"]["nodes"].as_array()?;
    let [earlier @ .., added, removed] = events.as_slice() else {
        return None;
    };
    if added["__typename"] != "AddedToMergeQueueEvent"
        || removed["__typename"] != "RemovedFromMergeQueueEvent"
        || added["mergeQueue"]["id"] != entry.queue_id
        || removed["mergeQueue"]["id"] != entry.queue_id
        || removed["beforeCommit"]["oid"] != head
        || queue_timestamp(added, "createdAt")? != entry.enqueued_at
        || queue_timestamp(removed, "createdAt")? <= entry.enqueued_at
        || earlier.iter().any(|event| {
            queue_timestamp(event, "createdAt").is_none_or(|time| time >= entry.enqueued_at)
        })
    {
        return None;
    }
    required(removed, "reason").ok()
}

pub(crate) async fn queue_detail(
    account: &Account,
    token: &str,
    pr: &PullRequest,
) -> Result<Value, String> {
    read_queue_detail(&GitHub::for_account(account, token)?, pr).await
}

async fn read_queue_detail(github: &GitHub<'_>, pr: &PullRequest) -> Result<Value, String> {
    let variables = json!({"id":pr.node_id});
    let data = github
        .graphql(query!("queueDetail"), variables.clone())
        .await?;
    let item = &data["node"];
    verify_revision(&item["headRefOid"], &item["baseRefName"], pr)?;
    let in_queue = item["isInMergeQueue"]
        .as_bool()
        .ok_or("Missing merge queue status")?;
    let revision = selected_revision(github, pr);
    let mut detail = json!({"inQueue":in_queue});
    if in_queue {
        let entry = &item["mergeQueueEntry"];
        if entry["headCommit"]["oid"] != pr.updated_sha {
            return Ok(detail);
        }
        if let (Some(enqueued_at), Ok(queue_id)) = (
            queue_timestamp(entry, "enqueuedAt"),
            required(&entry["mergeQueue"], "id"),
        ) {
            OBSERVED_QUEUE_ENTRIES.put(
                revision,
                ObservedQueueEntry {
                    enqueued_at,
                    queue_id: queue_id.to_owned(),
                },
                Duration::from_secs(86_400),
            );
        }
        // A null entry or estimate just means GitHub has no detail to render yet.
        if let Some(position) = entry["position"].as_u64() {
            detail["position"] = json!(position);
        }
        if let Ok(state) = required(entry, "state") {
            detail["state"] = json!(state);
        }
        if let Some(seconds) = entry["estimatedTimeToMerge"].as_u64() {
            detail["estimatedTimeToMerge"] = json!(seconds);
        }
    } else if item["state"] == "OPEN" {
        if let Some(observed) = OBSERVED_QUEUE_ENTRIES.fresh(&revision) {
            if let Ok(data) = github.graphql(query!("queueExit"), variables).await {
                let node = &data["node"];
                verify_revision(&node["headRefOid"], &node["baseRefName"], pr)?;
                if node["state"] == "OPEN" && node["isInMergeQueue"] == false {
                    if let Some(reason) = queue_exit_reason(node, &observed, &pr.updated_sha) {
                        detail["exitReason"] = json!(reason);
                    }
                }
            }
        }
    }
    Ok(detail)
}

// A 202 does not promise a new head yet. Keep the action disabled briefly on the
// same revision while GitHub applies the update.
static BRANCH_UPDATES: LazyLock<TtlCache<SelectedRevision, ()>> = LazyLock::new(TtlCache::new);

pub(crate) async fn merge_later_options(
    account: &Account,
    token: &str,
    pr: &PullRequest,
) -> Result<Value, String> {
    read_merge_later_options(&GitHub::for_account(account, token)?, pr).await
}

async fn read_merge_later_options(github: &GitHub<'_>, pr: &PullRequest) -> Result<Value, String> {
    let data = github
        .graphql(query!("mergeLaterOptions"), json!({"id":pr.node_id}))
        .await?;
    let item = &data["node"];
    verify_revision(&item["headRefOid"], &item["baseRefName"], pr)?;
    let enabled = item["state"] == "OPEN"
        && item["isDraft"] == false
        && item["isInMergeQueue"] == false
        && !pr
            .merge_request
            .as_ref()
            .is_some_and(|request| request.active());
    let repo = &item["repository"];
    let queue = item["isMergeQueueEnabled"]
        .as_bool()
        .ok_or("Missing merge queue setting")?;
    let methods: Vec<_> = [
        ("merge", "mergeCommitAllowed"),
        ("squash", "squashMergeAllowed"),
        ("rebase", "rebaseMergeAllowed"),
    ]
    .into_iter()
    .filter_map(|(method, field)| (repo[field] == true && !queue).then_some(method))
    .collect();
    let updating = enabled
        && BRANCH_UPDATES
            .fresh(&selected_revision(github, pr))
            .is_some();
    let auto_merge_enabled = item["autoMergeRequest"].is_object();
    Ok(json!({
        "autoMerge": enabled && !updating
            && repo["autoMergeAllowed"] == true && item["viewerCanEnableAutoMerge"] == true
            && item.get("autoMergeRequest").is_some_and(Value::is_null)
            && (queue || !methods.is_empty()),
        "autoMergeEnabled": auto_merge_enabled,
        "methods": methods,
        "queue": queue,
        "updateBranch": enabled && !updating && item["viewerCanUpdateBranch"] == true,
        "updatingBranch": updating,
    }))
}

pub(crate) async fn merge_later_action(
    account: &Account,
    token: &str,
    pr: &PullRequest,
    kind: &str,
    payload: &Value,
) -> Result<Value, String> {
    apply_merge_later_action(&GitHub::for_account(account, token)?, pr, kind, payload).await
}

async fn apply_merge_later_action(
    github: &GitHub<'_>,
    pr: &PullRequest,
    kind: &str,
    payload: &Value,
) -> Result<Value, String> {
    let expected_field = match kind {
        "updateBranch" => "expected_head_sha",
        "autoMerge" => "expectedHeadOid",
        _ => return Err("Unknown merge action".into()),
    };
    let head = payload.get(expected_field).map_or_else(
        || required(payload, "head"),
        |_| required(payload, expected_field),
    )?;
    if head != pr.updated_sha || payload.get("base").is_some_and(|base| base != &pr.base_ref) {
        return Err(REVISION_CHANGED.into());
    }
    let options = read_merge_later_options(github, pr).await?;
    if options[kind] != true {
        return Err("GitHub no longer allows this action. Refresh the pull request.".into());
    }
    if kind == "updateBranch" {
        let (owner, repo) = repository(pr)?;
        let url = github.endpoint(&[
            "repos",
            owner,
            repo,
            "pulls",
            &pr.number.to_string(),
            "update-branch",
        ])?;
        let request = github
            .request(Method::PUT, url)?
            .json(&json!({"expected_head_sha":head}));
        let reply = json_request(&github.scope, "github.update_branch", request, false)
            .await
            .map_err(|error| error.message)?;
        if reply.status != StatusCode::ACCEPTED {
            reply.checked(github.token).map_err(|error| error.message)?;
            return Err("GitHub did not confirm that the branch update was accepted.".into());
        }
        BRANCH_UPDATES.put(selected_revision(github, pr), (), Duration::from_secs(60));
        return Ok(json!({"accepted":true,"updatingBranch":true}));
    }

    let mut input = json!({"pullRequestId":pr.node_id,"expectedHeadOid":head,"includeStack":false});
    if options["queue"] == false {
        let method = required(payload, "method")?.to_ascii_lowercase();
        if !options["methods"]
            .as_array()
            .is_some_and(|methods| methods.contains(&json!(method)))
        {
            return Err("GitHub no longer allows the selected merge method.".into());
        }
        input["mergeMethod"] = json!(method.to_ascii_uppercase());
        for (from, to) in [("headline", "commitHeadline"), ("body", "commitBody")] {
            if let Some(value) = payload[from].as_str().filter(|value| !value.is_empty()) {
                input[to] = json!(value);
            }
        }
    }
    let data = github
        .graphql(query!("enableSinglePullAutoMerge"), json!({"input":input}))
        .await?;
    if data["enablePullRequestAutoMerge"]["pullRequest"]["id"] != pr.node_id {
        return Err(
            "GitHub did not confirm that auto-merge was enabled. Refresh the pull request.".into(),
        );
    }
    Ok(json!({"autoMergeEnabled":true}))
}

#[derive(Clone, Copy)]
pub(super) struct PullFields {
    stacks: bool,
    queue: bool,
}

impl PullFields {
    pub(super) fn membership(&self) -> String {
        let mut fields = String::new();
        if self.stacks {
            fields.push_str("stack { id size baseRefName } stackEntry { position } ");
        }
        if self.queue {
            fields.push_str("isInMergeQueue isMergeQueueEnabled");
        }
        fields
    }
}

// Per host, not per account: a schema says nothing about anyone's repositories.
static PULL_FIELDS: LazyLock<TtlCache<String, PullFields>> = LazyLock::new(TtlCache::new);

/// Fixture servers reuse localhost ports, so each one starts without a cached schema.
#[cfg(test)]
pub(super) fn forget_pull_fields(graphql: &Url) {
    PULL_FIELDS.remove(&graphql.to_string());
}

impl GitHub<'_> {
    pub(super) async fn pull_fields(&self) -> Result<PullFields, ProviderFailure> {
        if self.rest.host_str() == Some("api.github.com") {
            return Ok(PullFields {
                stacks: true,
                queue: true,
            });
        }
        // A host's schema changes only with a server upgrade.
        let key = self.graphql.to_string();
        if let Some(fields) = PULL_FIELDS.fresh(&key) {
            return Ok(fields);
        }
        let request = self
            .request(Method::POST, self.graphql.clone())?
            .json(&json!({
                "query": "query PullFields { __type(name: \"PullRequest\") { fields { name } } }"
            }));
        let reply = json_request(&self.scope, "github.pull_fields", request, true).await?;
        let data = reply.checked(self.token)?["data"].take();
        let fields = data["__type"]["fields"]
            .as_array()
            .filter(|f| !f.is_empty())
            .ok_or_else(|| "GitHub did not return the pull request schema".to_string())?;
        let has = |name: &str| fields.iter().any(|f| f["name"] == name);
        let fields = PullFields {
            stacks: has("stack") && has("stackEntry"),
            queue: has("isInMergeQueue") && has("isMergeQueueEnabled"),
        };
        PULL_FIELDS.put(key, fields, Duration::from_secs(3600));
        Ok(fields)
    }
}

pub(super) fn native_stack(item: &Value) -> Option<NativeStack> {
    let stack = &item["stack"];
    Some(NativeStack {
        id: required(stack, "id").ok()?.to_owned(),
        position: usize::try_from(item["stackEntry"]["position"].as_u64()?)
            .ok()
            .filter(|p| *p > 0)?,
        size: usize::try_from(stack["size"].as_u64()?).ok()?,
        base_ref: required(stack, "baseRefName").ok()?.to_owned(),
    })
}

struct MergeScope {
    preview: Value,
    enqueued: bool,
}

impl GitHub<'_> {
    async fn merge_scope(&self, pr: &PullRequest) -> Result<MergeScope, String> {
        let fields = self.pull_fields().await.map_err(|e| e.message)?;
        let query = format!(
            "query MergeScope($id: ID!) {{ node(id: $id) {{ ... on PullRequest {{
            headRefOid baseRefName {} }} }} }}",
            fields.membership()
        );
        let data = self.graphql(&query, json!({"id":pr.node_id})).await?;
        let item = &data["node"];
        verify_revision(&item["headRefOid"], &item["baseRefName"], pr)?;
        let (mut queue, enqueued) = if fields.queue {
            (
                item["isMergeQueueEnabled"]
                    .as_bool()
                    .ok_or("Missing merge queue setting")?,
                item["isInMergeQueue"]
                    .as_bool()
                    .ok_or("Missing merge queue status")?,
            )
        } else {
            (false, false)
        };
        let stack = if fields.stacks {
            if item.get("stack").is_none() || item.get("stackEntry").is_none() {
                return Err("GitHub omitted stack membership. Refresh before merging.".into());
            }
            if item["stack"].is_null() && item["stackEntry"].is_null() {
                Value::Null
            } else {
                let stack =
                    native_stack(item).ok_or("GitHub returned incomplete stack membership")?;
                let affected = self
                    .affected_pulls(&stack, pr, fields.queue, &mut queue)
                    .await?;
                json!({"id":stack.id,"base":stack.base_ref,"pulls":affected})
            }
        } else if pr.native_stack.is_some() {
            return Err("GitHub could not verify the pull request's stack".into());
        } else {
            Value::Null
        };
        Ok(MergeScope {
            preview: json!({"stack":stack,"queue":queue}),
            enqueued,
        })
    }

    async fn affected_pulls(
        &self,
        stack: &NativeStack,
        pr: &PullRequest,
        queue_fields: bool,
        queue: &mut bool,
    ) -> Result<Vec<Value>, String> {
        let query = query!("stackEntries").replace(
            "# queue setting",
            if queue_fields {
                "isMergeQueueEnabled"
            } else {
                ""
            },
        );
        let mut entries = BTreeMap::new();
        let mut cursor = Value::Null;
        let mut cursors = HashSet::new();
        loop {
            let data = self
                .graphql(&query, json!({"id":stack.id,"after":cursor}))
                .await?;
            if data["node"]["baseRefName"] != stack.base_ref {
                return Err("The stack base changed. Open the merge confirmation again.".into());
            }
            let page = &data["node"]["entries"];
            for entry in nodes(page) {
                let pos = entry["position"]
                    .as_u64()
                    .filter(|p| *p > 0)
                    .ok_or("Missing stack position")? as usize;
                if pos > stack.position {
                    continue;
                }
                let pull = &entry["pullRequest"];
                if pos == 1 && queue_fields {
                    *queue = pull["isMergeQueueEnabled"]
                        .as_bool()
                        .ok_or("Missing stack base merge queue setting")?;
                }
                if pos == stack.position
                    && (pull["id"] != pr.node_id
                        || pull["number"] != pr.number
                        || pull["headRefOid"] != pr.updated_sha
                        || pull["state"] != "OPEN")
                {
                    return Err(REVISION_CHANGED.into());
                }
                let open = match required(pull, "state")? {
                    "OPEN" => Some(
                        json!({"number":pull["number"].as_u64().filter(|n| *n>0).ok_or("Missing PR number")?,
                        "title":required(pull,"title")?, "head":required(pull,"headRefOid")?}),
                    ),
                    "CLOSED" | "MERGED" => None,
                    _ => return Err("Unknown stack member state".into()),
                };
                if entries.insert(pos, open).is_some() {
                    return Err(
                        "Stack positions changed. Open the merge confirmation again.".into(),
                    );
                }
            }
            if entries.len() == stack.position {
                break;
            }
            cursor = page["pageInfo"]["endCursor"].clone();
            if page["pageInfo"]["hasNextPage"] != true
                || !cursors.insert(required(&page["pageInfo"], "endCursor")?.to_owned())
            {
                return Err("GitHub did not return all downstack pull requests".into());
            }
        }
        Ok(entries.into_values().flatten().collect())
    }
}

pub(crate) async fn merge_preview(
    account: &Account,
    token: &str,
    pr: &PullRequest,
) -> Result<Value, String> {
    let github = GitHub::for_account(account, token)?;
    let (preflight, early) = github.preflight_and_scope(pr, account).await;
    let (fresh, _) = preflight?;
    if fresh.state == "merged" {
        return Ok(json!({"merged":true}));
    }
    let status = crate::triage::merge_status(&fresh);
    let mut preview = if status["final"] == true || status["computing"] == true {
        json!({})
    } else {
        github.scope_after(pr, early).await?.preview
    };
    preview["mergeStatus"] = status;
    Ok(preview)
}

impl GitHub<'_> {
    /// The scope `preflight_and_scope` read early, or a fresh read when it did not.
    async fn scope_after(
        &self,
        pr: &PullRequest,
        early: Option<Result<MergeScope, String>>,
    ) -> Result<MergeScope, String> {
        match early {
            Some(scope) => scope,
            None => self.merge_scope(pr).await,
        }
    }

    /// The preflight, plus the merge scope alongside it when the inbox row suggests the merge
    /// can go ahead. A row that is closed, draft, conflicted, still computing, queued or
    /// already merging usually ends at the preflight, so its scope waits until the preflight
    /// says it is needed.
    async fn preflight_and_scope(
        &self,
        pr: &PullRequest,
        account: &Account,
    ) -> (
        Result<(PullRequest, Vec<&'static str>), String>,
        Option<Result<MergeScope, String>>,
    ) {
        let likely = pr.state == "open"
            && !pr.draft
            && !pr.conflicted
            && pr.mergeability != Some(Mergeability::Computing)
            && !pr.in_merge_queue
            && !pr
                .merge_request
                .as_ref()
                .is_some_and(|request| request.active());
        if likely {
            let (preflight, scope) =
                tokio::join!(self.merge_preflight(pr, account), self.merge_scope(pr));
            (preflight, Some(scope))
        } else {
            (self.merge_preflight(pr, account).await, None)
        }
    }
}

pub(crate) enum PreparedMerge<'a> {
    Complete(MergeOutcome),
    Submit {
        request: RequestBuilder,
        token: &'a str,
        scope: String,
        body: Value,
    },
}

pub(crate) async fn prepare_merge<'a>(
    account: &Account,
    token: &'a str,
    pr: &PullRequest,
    payload: &Value,
) -> Result<PreparedMerge<'a>, String> {
    let github = GitHub::for_account(account, token)?;
    prepare(github, account, pr, payload).await
}

async fn prepare<'a>(
    github: GitHub<'a>,
    account: &Account,
    pr: &PullRequest,
    payload: &Value,
) -> Result<PreparedMerge<'a>, String> {
    if BRANCH_UPDATES
        .fresh(&selected_revision(&github, pr))
        .is_some()
    {
        return Err("GitHub accepted the branch update. Refresh before merging.".into());
    }
    let (preflight, early) = github.preflight_and_scope(pr, account).await;
    let (fresh, methods) = preflight?;
    if fresh.state == "merged" {
        return Ok(PreparedMerge::Complete(MergeOutcome::Merged));
    }
    let scope = github.scope_after(pr, early).await?;
    if scope.enqueued {
        return Ok(PreparedMerge::Complete(MergeOutcome::Enqueued));
    }
    if scope.preview["stack"] != payload["stack"]
        || flag(&scope.preview["queue"]) != flag(&payload["queue"])
    {
        return Err("The merge target changed. Open the merge confirmation again.".into());
    }
    crate::triage::check_merge(&fresh, payload)?;
    let status = crate::triage::merge_status(&fresh);
    let reasons = &status["reasons"];
    if let Some(reason) = reasons[0].as_str() {
        if *reasons != crate::triage::merge_status(pr)["reasons"]
            && *reasons != payload["bypassReasons"]
            && *reasons != payload["checksOverride"]
        {
            return Err(format!(
                "{reason} — merge requirements changed. Reload the pull request before merging."
            ));
        }
    }
    let mut body = json!({"sha":pr.updated_sha});
    let queue = flag(&scope.preview["queue"]);
    if !queue {
        let method = required(payload, "method")?.to_ascii_lowercase();
        if !methods.contains(&method.as_str()) {
            return Err("This repository no longer allows the selected merge method. Reload the pull request and choose another method.".into());
        }
        body["merge_method"] = json!(method);
        for (from, to) in [("headline", "commit_title"), ("body", "commit_message")] {
            if let Some(value) = payload[from].as_str().filter(|v| !v.is_empty()) {
                body[to] = json!(value);
            }
        }
    }
    body["merge_action"] = json!(if queue { "merge_queue" } else { "default" });
    if status["requiresBypass"] == true {
        if scope.preview["stack"]["pulls"]
            .as_array()
            .is_some_and(|pulls| pulls.len() > 1)
        {
            return Err(
                "Resolve the stack's merge requirements before merging multiple pull requests."
                    .into(),
            );
        }
        body["bypass_rules"] = json!(true);
    }
    let (owner, repo) = repository(pr)?;
    let url = github.endpoint(&[
        "repos",
        owner,
        repo,
        "pulls",
        &pr.number.to_string(),
        "merge-async",
    ])?;
    let request = github
        .request(Method::PUT, url)?
        .header("X-GitHub-Api-Version", "2026-03-10")
        .json(&body);
    Ok(PreparedMerge::Submit {
        request,
        token: github.token,
        scope: github.scope,
        body,
    })
}

fn matches_merge_options(details: &Value, submitted: &Value) -> bool {
    let expected_method = submitted["merge_method"].as_str().unwrap_or("default");
    let expected_bypass = submitted["bypass_rules"].as_bool().unwrap_or(false);
    // GitHub documents false as the default for an omitted bypass flag.
    let bypass = match details.get("bypass_rules") {
        None => Some(false),
        Some(value) => value.as_bool(),
    };
    let matches_text = ["commit_title", "commit_message"].into_iter().all(|field| {
        // Custom text must be echoed to be verifiable.
        details[field] == submitted[field]
    });
    details["expected_head_sha"].as_str() == submitted["sha"].as_str()
        && details["merge_method"].as_str() == Some(expected_method)
        && details["merge_action"].as_str() == submitted["merge_action"].as_str()
        && bypass == Some(expected_bypass)
        && matches_text
}

fn existing_request_message(details: &Value) -> String {
    let action = match (
        details["merge_action"].as_str(),
        details["merge_method"].as_str(),
    ) {
        (Some("merge_queue"), _) => "queue request",
        (_, Some("squash")) => "squash merge request",
        (_, Some("rebase")) => "rebase merge request",
        (_, Some("merge")) => "merge-commit request",
        _ => "merge request",
    };
    let revision = details["expected_head_sha"]
        .as_str()
        .filter(|sha| sha.len() == 40 && sha.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .map(|sha| format!(" for {}", &sha[..7]))
        .unwrap_or_default();
    format!("GitHub already has a pending {action}{revision}. Its options do not match or could not be verified. Monitoring it.")
}

fn outcome(body: &Value, token: &str) -> MergeOutcome {
    match text(&body["status"]) {
        "merged" => MergeOutcome::Merged,
        "enqueued" => MergeOutcome::Enqueued,
        "pending" => required(&body["details"], "uuid")
            .ok()
            .and_then(|id| uuid::Uuid::parse_str(id).ok())
            .map(|id| MergeOutcome::Pending {
                uuid: id.to_string(),
            })
            .unwrap_or(MergeOutcome::Unknown),
        "failed" => MergeOutcome::Failed {
            message: provider_error(StatusCode::BAD_REQUEST, &body["details"], token),
        },
        _ => MergeOutcome::Unknown,
    }
}

impl PreparedMerge<'_> {
    pub(crate) async fn submit(self) -> MergeOutcome {
        let (request, token, scope, submitted) = match self {
            Self::Complete(result) => return result,
            Self::Submit {
                request,
                token,
                scope,
                body,
            } => (request, token, scope, body),
        };
        let reply = match json_reply(&scope, "github.merge_submit", request, 1).await {
            Ok(reply) => reply,
            Err(error) if error.retry_at.is_some() => {
                return MergeOutcome::Failed {
                    message: error.message,
                }
            }
            Err(_) => return MergeOutcome::Unknown,
        };
        let body = reply.body.unwrap_or(Value::Null);
        if reply.status.is_success() || reply.status == StatusCode::CONFLICT {
            let result = outcome(&body, token);
            return match (&result, reply.status) {
                (MergeOutcome::Pending { uuid }, StatusCode::CONFLICT)
                    if !matches_merge_options(&body["details"], &submitted) =>
                {
                    MergeOutcome::Existing {
                        uuid: uuid.clone(),
                        message: existing_request_message(&body["details"]),
                    }
                }
                (MergeOutcome::Pending { .. }, StatusCode::ACCEPTED | StatusCode::CONFLICT)
                | (MergeOutcome::Merged | MergeOutcome::Enqueued, StatusCode::OK) => result,
                _ => MergeOutcome::Unknown,
            };
        }
        if reply.status.is_client_error() && reply.status != StatusCode::REQUEST_TIMEOUT {
            let error = if body["status"] == "failed" {
                &body["details"]
            } else {
                &body
            };
            return MergeOutcome::Failed {
                message: provider_error(reply.status, error, token),
            };
        }
        MergeOutcome::Unknown
    }
}

pub(crate) async fn poll_merge(
    account: &Account,
    token: &str,
    attempt: &MergeAttempt,
) -> Result<Option<MergeOutcome>, ProviderFailure> {
    let github = GitHub::for_account(account, token)?;
    optional_inbox_data(poll(&github, attempt).await)
}

async fn poll(
    github: &GitHub<'_>,
    attempt: &MergeAttempt,
) -> Result<MergeOutcome, ProviderFailure> {
    let token = github.token;
    let mut still_pending = false;
    if let MergeOutcome::Pending { uuid } | MergeOutcome::Existing { uuid, .. } = &attempt.outcome {
        let (owner, repo) = attempt
            .repo
            .split_once('/')
            .ok_or_else(|| "Missing repository".to_string())?;
        let url = github.endpoint(&[
            "repos",
            owner,
            repo,
            "pulls",
            &attempt.number.to_string(),
            "merge-async",
            uuid,
        ])?;
        let reply = json_request(
            &github.scope,
            "github.merge_poll",
            github
                .request(Method::GET, url)?
                .header("X-GitHub-Api-Version", "2026-03-10"),
            true,
        )
        .await?;
        if reply.status != StatusCode::NOT_FOUND {
            let result = outcome(&reply.checked(token)?, token);
            // Keep the UUID on a malformed poll response so the next refresh can read it again.
            still_pending = matches!(result, MergeOutcome::Unknown | MergeOutcome::Pending { .. });
            if !still_pending {
                return Ok(result);
            }
        }
    }
    // The async endpoint can keep saying "pending" after GitHub merged the pull request,
    // so the pull request's own state decides.
    let fields = github.pull_fields().await?;
    let query = format!("query MergeState($id: ID!) {{ node(id:$id) {{ ... on PullRequest {{ state headRefOid {} }} }} }}",
        if fields.queue { "isInMergeQueue" } else { "" });
    let data = github
        .graphql_request("github.merge_state", &query, json!({"id":attempt.node_id}))
        .await?;
    let item = &data["node"];
    Ok(match required(item, "state")? {
        "MERGED" => MergeOutcome::Merged,
        "CLOSED" => MergeOutcome::Failed {
            message: "Pull request closed".into(),
        },
        "OPEN" if item["isInMergeQueue"] == true => MergeOutcome::Enqueued,
        "OPEN" if attempt.outcome == MergeOutcome::Enqueued && item["isInMergeQueue"] == false => {
            MergeOutcome::Failed {
                message: "Pull request left the merge queue".into(),
            }
        }
        // The other request may target a different head than our confirmation.
        "OPEN" if still_pending && matches!(attempt.outcome, MergeOutcome::Existing { .. }) => {
            attempt.outcome.clone()
        }
        "OPEN" if required(item, "headRefOid")? != attempt.head => MergeOutcome::Failed {
            message: "Pull request head changed".into(),
        },
        _ if still_pending => attempt.outcome.clone(),
        _ => MergeOutcome::Unknown,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::github::tests::{replay, replay_routed};

    const UUID: &str = "630b9d5e-3f2a-4f7e-8b0c-2d5f9a8c1e42";
    type Reply = (u16, &'static str, String);

    fn gql(data: Value) -> Reply {
        (200, "", json!({"data":data}).to_string())
    }

    fn fixture() -> PullRequest {
        PullRequest {
            node_id: "top".into(),
            owner: "example".into(),
            repo: "example/widgets".into(),
            number: 17,
            updated_sha: "head".into(),
            base_ref: "feature".into(),
            mergeable: true,
            state: "open".into(),
            review_decision: "approved".into(),
            ..Default::default()
        }
    }

    fn account() -> Account {
        Account {
            host: "localhost".into(),
            ..Default::default()
        }
    }

    fn preflight_data() -> Value {
        json!({"repository":{"squashMergeAllowed":true,"pullRequest":{
            "state":"OPEN","isDraft":false,"headRefOid":"head","baseRefName":"feature",
            "mergeable":"MERGEABLE","mergeStateStatus":"CLEAN","reviewDecision":"APPROVED",
            "reviewThreads":{"totalCount":0,"nodes":[]},
            "commits":{"nodes":[{"commit":{"oid":"head"}}]}
        }}})
    }

    fn preflight() -> Reply {
        gql(preflight_data())
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn preflight_keeps_the_pr_authors_thread_when_github_requires_resolution() {
        let mut data = preflight_data();
        data["repository"]["pullRequest"]["mergeStateStatus"] = json!("BLOCKED");
        data["repository"]["pullRequest"]["reviewThreads"] = json!({
            "totalCount": 1, "pageInfo": {"hasPreviousPage": false},
            "nodes": [{"id": "thread", "isResolved": false}]
        });
        let rules = json!([{"type": "pull_request", "parameters": {
            "required_review_thread_resolution": true
        }}]);
        let (github, server) = replay_routed(vec![
            (PREFLIGHT, gql(data)), ("rules/branches", (200, "", rules.to_string()))
        ]);
        let pr = PullRequest { author: "author".into(), ..fixture() };
        let (fresh, _) = github.merge_preflight(&pr, &account()).await.unwrap();
        assert_eq!(fresh.unresolved_threads, 1);
        assert_eq!(fresh.requires_resolving_threads, Some(true));
        assert_eq!(crate::triage::merge_status(&fresh)["reasons"], json!(["1 unresolved thread"]));
        assert_eq!(server.join().unwrap().len(), 2);
    }

    // Keys for `replay_routed`: the preflight and the merge scope run concurrently.
    const PREFLIGHT: &str = "MergePreflight";
    const FIELDS: &str = "PullFields";
    const SCOPE: &str = "MergeScope";
    const STACK: &str = "StackEntries";

    fn schema() -> Reply {
        gql(
            json!({"__type":{"fields":(["stack","stackEntry","isInMergeQueue","isMergeQueueEnabled"].map(|name| json!({"name":name})))}}),
        )
    }

    fn scope(stack: bool) -> Reply {
        let mut node = json!({"headRefOid":"head","baseRefName":"feature","isMergeQueueEnabled":false,
            "isInMergeQueue":false,"stack":null,"stackEntry":null});
        if stack {
            node["stack"] = json!({"id":"stack","baseRefName":"main","size":4});
            node["stackEntry"] = json!({"position":3});
        }
        gql(json!({"node":node}))
    }

    fn stack_page() -> Reply {
        let member = |position, number, id, title, state, head| {
            json!({"position":position,
            "pullRequest":{"id":id,"number":number,"title":title,"state":state,"headRefOid":head,"isMergeQueueEnabled":true}})
        };
        gql(json!({"node":{"baseRefName":"main","entries":{"nodes":[
            member(4,18,"above","Above","OPEN","later"),
            member(3,17,"top","Selected","OPEN","head"),
            member(2,16,"closed","Closed","CLOSED","old"),
            member(1,15,"base","Outside inbox","OPEN","base-head")
        ]}}}))
    }

    fn attempt(outcome: MergeOutcome) -> MergeAttempt {
        MergeAttempt {
            attempt_id: uuid::Uuid::new_v4().to_string(),
            host: "localhost".into(),
            account_id: "demo".into(),
            repo: "example/widgets".into(),
            number: 17,
            node_id: "top".into(),
            head: "head".into(),
            outcome,
            affected: vec![17],
        }
    }

    #[test]
    fn overlapping_requests_to_the_same_repository_share_a_guard_across_accounts() {
        let mut base = attempt(MergeOutcome::Unknown);
        base.number = 15;
        base.affected = vec![15];
        let mut top = attempt(MergeOutcome::Unknown);
        top.affected = vec![15, 17];
        top.account_id = "another account".into();
        assert!(base.overlaps(&top));
        top.host = "other.example.test".into();
        assert!(!base.overlaps(&top));
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn a_conflicted_row_asks_only_the_preflight() {
        let mut conflicting = preflight_data();
        conflicting["repository"]["pullRequest"]["mergeable"] = json!("CONFLICTING");
        let (github, server) = replay_routed(vec![(PREFLIGHT, gql(conflicting))]);
        let pr = PullRequest {
            conflicted: true,
            ..fixture()
        };
        let (preflight, scope) = github.preflight_and_scope(&pr, &account()).await;
        assert!(preflight.unwrap().0.conflicted);
        assert!(scope.is_none());
        assert_eq!(server.join().unwrap().len(), 1);
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn bypass_http_replay() {
        let mut blocked = preflight_data();
        blocked["repository"]["pullRequest"]["mergeStateStatus"] = json!("BLOCKED");
        let reasons = json!(["Branch rules are not satisfied yet"]);
        for (permission, confirmed, expected_bypass) in [
            ("pull_requests_only", false, None),
            ("pull_requests_only", true, Some(true)),
            ("never", false, Some(false)),
        ] {
            let mut responses = vec![
                (PREFLIGHT, gql(blocked.clone())),
                (
                    "rules/branches",
                    (
                        200,
                        "",
                        json!([{"type":"required_signatures","ruleset_id":7}]).to_string(),
                    ),
                ),
                (
                    "rulesets/7",
                    (
                        200,
                        "",
                        json!({"current_user_can_bypass":permission}).to_string(),
                    ),
                ),
                (FIELDS, schema()),
                (SCOPE, scope(false)),
            ];
            if expected_bypass.is_some() {
                responses.push(("PUT ", (200, "", json!({"status":"merged"}).to_string())));
            }
            let (github, server) = replay_routed(responses);
            let mut payload = json!({"method":"squash"});
            if confirmed {
                payload["bypassReasons"] = reasons.clone();
            }
            let mut pr = fixture();
            if permission == "never" {
                pr.mergeability = Some(Mergeability::Blocked);
            }
            let result = prepare(github, &account(), &pr, &payload).await;
            if expected_bypass.is_some() {
                assert_eq!(result.unwrap().submit().await, MergeOutcome::Merged);
            } else {
                assert!(result
                    .err()
                    .unwrap()
                    .contains("confirm bypassing the rules"));
            }
            let requests = server.join().unwrap();
            let at = |line: &str| requests.iter().position(|(request, _)| request == line);
            let rules = at("GET /repos/example/widgets/rules/branches/feature HTTP/1.1");
            let ruleset = at("GET /repos/example/widgets/rulesets/7 HTTP/1.1");
            assert!(rules.is_some() && rules < ruleset, "{requests:?}");
            match expected_bypass {
                Some(true) => assert_eq!(requests.last().unwrap().1["bypass_rules"], true),
                Some(false) => {
                    assert!(requests.last().unwrap().0.starts_with("PUT "));
                    assert!(requests.last().unwrap().1["bypass_rules"].is_null());
                }
                None => assert!(requests.iter().all(|(line, _)| !line.starts_with("PUT "))),
            }
        }
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn unfinished_checks_http_replay() {
        let mut pending = preflight_data();
        pending["repository"]["pullRequest"]["commits"]["nodes"][0]["commit"]["statusCheckRollup"] =
            json!({"state":"SUCCESS","contexts":{"totalCount":2,"pageInfo":{"hasNextPage":true,"endCursor":"first"},
                "nodes":[{"id":"unit","name":"unit","conclusion":"SUCCESS","isRequired":false}]}});
        let next = json!({"repository":{"object":{"statusCheckRollup":{"contexts":{
            "totalCount":2,"pageInfo":{"hasNextPage":false},
            "nodes":[{"id":"slow","name":"slow","status":"QUEUED","isRequired":false}]
        }}}}});

        // The cached inbox sees green. The running check only appears on the second fresh page.
        for override_wait in [false, true] {
            let mut replies = vec![
                (PREFLIGHT, gql(pending.clone())),
                ("MergeChecksPage", gql(next.clone())),
                (FIELDS, schema()),
                (SCOPE, scope(false)),
            ];
            let mut payload = json!({"method":"squash"});
            if override_wait {
                payload["checksOverride"] = json!(["Checks still running"]);
                replies.push(("PUT ", (200, "", json!({"status":"merged"}).to_string())));
            }
            let (github, server) = replay_routed(replies);
            let pr = PullRequest { viewer_can_bypass: Some(false), checks: "success".into(), ..fixture() };
            let result = prepare(github, &account(), &pr, &payload).await;
            if override_wait {
                assert_eq!(result.unwrap().submit().await, MergeOutcome::Merged);
            } else {
                assert!(result.err().unwrap().contains("Checks still running"));
            }
            let requests = server.join().unwrap();
            let writes: Vec<_> = requests.iter().filter(|(line, _)| line.starts_with("PUT ")).collect();
            assert_eq!(writes.len(), usize::from(override_wait));
            if let Some((_, body)) = writes.first() {
                assert!(body["bypass_rules"].is_null());
            }
        }

        // The test merge revision is authoritative for required checks, even with a green head.
        let mut test_merge = preflight_data();
        test_merge["repository"]["pullRequest"]["mergeStateStatus"] = json!("BLOCKED");
        test_merge["repository"]["pullRequest"]["potentialMergeCommit"] = json!({
            "oid":"test-merge","statusCheckRollup":{"state":"PENDING","contexts":{"totalCount":1,
                "nodes":[{"id":"required","name":"required","status":"WAITING","isRequired":true}]}}
        });
        let reasons = json!(["Required checks still running"]);
        for permission in ["never", "pull_requests_only"] {
            let mut replies = vec![
                (PREFLIGHT, gql(test_merge.clone())),
                ("rules/branches", (200, "", json!([{"type":"required_status_checks","ruleset_id":7}]).to_string())),
                ("rulesets/7", (200, "", json!({"current_user_can_bypass":permission}).to_string())),
                (FIELDS, schema()),
                (SCOPE, scope(false)),
            ];
            if permission != "never" {
                replies.push(("PUT ", (200, "", json!({"status":"merged"}).to_string())));
            }
            let (github, server) = replay_routed(replies);
            let confirmed = json!({"method":"squash","checksOverride":reasons,"bypassReasons":reasons});
            let result = prepare(github, &account(), &fixture(), &confirmed).await;
            if permission == "never" {
                assert!(result.err().unwrap().contains("Required checks still running"));
            } else {
                assert_eq!(result.unwrap().submit().await, MergeOutcome::Merged);
            }
            let requests = server.join().unwrap();
            let write = requests.iter().find(|(line, _)| line.starts_with("PUT "));
            assert_eq!(write.map(|(_, body)| &body["bypass_rules"]),
                (permission != "never").then_some(&Value::Bool(true)));
        }

        // A stale pending inbox does not block a normal merge once preflight sees completion.
        let (github, server) = replay_routed(vec![(PREFLIGHT, preflight()), (FIELDS, schema()), (SCOPE, scope(false))]);
        let pr = PullRequest { checks: "pending".into(), ..fixture() };
        assert!(matches!(prepare(github, &account(), &pr, &json!({"method":"squash"})).await,
            Ok(PreparedMerge::Submit { .. })));
        server.join().unwrap();
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn stack_queue_http_replay() {
        for code in [202, 409] {
            let pending = json!({"status":"pending","details":{
                "uuid":UUID,"expected_head_sha":"head","merge_method":"default","merge_action":"merge_queue"
            }}).to_string();
            let (github, server) = replay_routed(vec![
                (FIELDS, schema()),
                (SCOPE, scope(true)),
                (STACK, stack_page()),
                (PREFLIGHT, preflight()),
                (SCOPE, scope(true)),
                (STACK, stack_page()),
                ("", (code, "", pending.clone())),
                ("", (200, "", pending)),
                (
                    "",
                    gql(
                        json!({"node":{"state":"OPEN","headRefOid":"head","isInMergeQueue":false}}),
                    ),
                ),
                ("", (200, "", json!({"status":"enqueued"}).to_string())),
                ("", gql(json!({"node":{"state":"MERGED"}}))),
            ]);
            let pr = fixture();
            let preview = github.merge_scope(&pr).await.unwrap().preview;
            assert_eq!(
                preview["stack"]["pulls"],
                json!([
                    {"number":15,"title":"Outside inbox","head":"base-head"},
                    {"number":17,"title":"Selected","head":"head"}
                ])
            );
            let merge = prepare(github.clone(), &account(), &pr, &preview)
                .await
                .unwrap();
            let submitted = merge.submit().await;
            assert_eq!(submitted, MergeOutcome::Pending { uuid: UUID.into() });
            let mut saved = attempt(submitted);
            assert_eq!(poll(&github, &saved).await.unwrap(), saved.outcome);
            saved.outcome = poll(&github, &saved).await.unwrap();
            assert_eq!(saved.outcome, MergeOutcome::Enqueued);
            assert_eq!(poll(&github, &saved).await.unwrap(), MergeOutcome::Merged);
            let requests = server.join().unwrap();
            let writes: Vec<_> = requests
                .iter()
                .filter(|(line, _)| line.starts_with("PUT "))
                .collect();
            assert_eq!(writes.len(), 1);
            assert_eq!(
                writes[0].0,
                "PUT /repos/example/widgets/pulls/17/merge-async HTTP/1.1"
            );
            assert_eq!(
                writes[0].1,
                json!({"sha":"head","merge_action":"merge_queue"})
            );
            assert_eq!(
                requests
                    .iter()
                    .filter(|(line, _)| line.contains(&format!("merge-async/{UUID}")))
                    .count(),
                2
            );
        }
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn merge_safeguards_http_replay() {
        let pr = fixture();
        let (github, server) = replay_routed(vec![
            (PREFLIGHT, preflight()),
            (FIELDS, schema()),
            (SCOPE, scope(true)),
            (STACK, stack_page()),
        ]);
        let stale = json!({"method":"squash","stack":{"pulls":[]}});
        assert!(prepare(github, &account(), &pr, &stale).await.is_err());
        assert!(server
            .join()
            .unwrap()
            .iter()
            .all(|(line, _)| !line.starts_with("PUT ")));

        for (status, body, expected) in [
            (200, json!({"status":"merged"}), MergeOutcome::Merged),
            (200, json!({"status":"enqueued"}), MergeOutcome::Enqueued),
            (
                400,
                json!({"status":"failed","details":{"message":"Rules failed"}}),
                MergeOutcome::Failed {
                    message: "Rules failed".into(),
                },
            ),
            (202, json!({}), MergeOutcome::Unknown),
            (502, json!({}), MergeOutcome::Unknown),
        ] {
            let (github, server) = replay_routed(vec![
                (PREFLIGHT, preflight()),
                (FIELDS, schema()),
                (SCOPE, scope(false)),
                ("PUT ", (status, "", body.to_string())),
            ]);
            let merge = prepare(github, &account(), &pr, &json!({"method":"squash"}))
                .await
                .unwrap();
            assert_eq!(merge.submit().await, expected);
            let requests = server.join().unwrap();
            assert_eq!(
                requests.last().unwrap().1,
                json!({"sha":"head","merge_method":"squash","merge_action":"default"})
            );
            assert_eq!(
                requests
                    .iter()
                    .filter(|(line, _)| line.starts_with("PUT "))
                    .count(),
                1
            );
        }

        for (field, value) in [
            ("headRefOid", json!("new-head")),
            ("isDraft", json!(true)),
            ("reviewDecision", json!("CHANGES_REQUESTED")),
        ] {
            let mut response: Value = serde_json::from_str(&preflight().2).unwrap();
            let pull = &mut response["data"]["repository"]["pullRequest"];
            pull[field] = value;
            // The scope is read alongside the preflight even when the preflight then fails.
            let mut replies = vec![(FIELDS, schema()), (SCOPE, scope(false))];
            if field == "reviewDecision" {
                pull["mergeStateStatus"] = json!("BLOCKED");
                replies.push(("rules/branches", (404, "", "{}".to_owned())));
            }
            replies.push((PREFLIGHT, (200, "", response.to_string())));
            let (github, server) = replay_routed(replies);
            assert!(
                prepare(github, &account(), &pr, &json!({"method":"squash"}))
                    .await
                    .is_err()
            );
            assert!(server
                .join()
                .unwrap()
                .iter()
                .all(|(line, _)| !line.starts_with("PUT ")));
        }

        let minimal_schema = gql(json!({"__type":{"fields":[{"name":"state"}]}}));
        let (github, server) = replay_routed(vec![
            (PREFLIGHT, preflight()),
            (FIELDS, minimal_schema),
            (SCOPE, scope(false)),
            ("PUT ", (200, "", json!({"status":"merged"}).to_string())),
        ]);
        let merge = prepare(github, &account(), &pr, &json!({"method":"squash"}))
            .await
            .unwrap();
        assert_eq!(merge.submit().await, MergeOutcome::Merged);
        let requests = server.join().unwrap();
        let scope_query = requests
            .iter()
            .find(|(_, body)| text(&body["query"]).contains(SCOPE))
            .unwrap();
        assert!(!text(&scope_query.1["query"]).contains("stackEntry"));
        assert_eq!(
            *requests.last().unwrap(),
            (
                "PUT /repos/example/widgets/pulls/17/merge-async HTTP/1.1".into(),
                json!({"sha":"head","merge_method":"squash","merge_action":"default"})
            )
        );
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn conflict_monitors_the_other_request_even_when_its_head_differs() {
        let pending = json!({"status":"pending","details":{
            "uuid":UUID,"expected_head_sha":"other-head","merge_method":"rebase","merge_action":"default"
        }});
        let (github, server) = replay_routed(vec![
            (PREFLIGHT, preflight()),
            (FIELDS, schema()),
            (SCOPE, scope(false)),
            ("PUT ", (409, "", pending.to_string())),
            ("GET ", (200, "", pending.to_string())),
            (
                "MergeState",
                gql(
                    json!({"node":{"state":"OPEN","headRefOid":"other-head","isInMergeQueue":false}}),
                ),
            ),
            ("GET ", (200, "", json!({"status":"merged"}).to_string())),
        ]);
        let merge = prepare(
            github.clone(),
            &account(),
            &fixture(),
            &json!({"method":"squash"}),
        )
        .await
        .unwrap();
        let result = merge.submit().await;
        assert!(matches!(&result, MergeOutcome::Existing { uuid, .. } if uuid == UUID));
        let attempt = attempt(result);
        assert_eq!(poll(&github, &attempt).await.unwrap(), attempt.outcome);
        assert_eq!(poll(&github, &attempt).await.unwrap(), MergeOutcome::Merged);
        let requests = server.join().unwrap();
        assert_eq!(
            requests
                .iter()
                .filter(|(line, _)| line.starts_with("PUT "))
                .count(),
            1
        );
        assert_eq!(
            requests
                .iter()
                .filter(|(line, _)| line.contains(&format!("merge-async/{UUID}")))
                .count(),
            2
        );
    }

    #[test]
    fn a_conflict_requires_verifiable_options() {
        let submitted = json!({"sha":"head","merge_method":"squash","merge_action":"default"});
        let matching =
            json!({"expected_head_sha":"head","merge_method":"squash","merge_action":"default"});
        assert!(matches_merge_options(&matching, &submitted));
        for (field, replacement) in [
            ("expected_head_sha", json!("different")),
            ("merge_method", json!("rebase")),
            ("merge_action", Value::Null),
            ("bypass_rules", json!(true)),
            ("commit_title", json!("Someone else's title")),
        ] {
            let mut different = matching.clone();
            different[field] = replacement;
            assert!(!matches_merge_options(&different, &submitted), "{field}");
        }
        let mut custom = submitted;
        custom["commit_message"] = json!("Custom body");
        assert!(!matches_merge_options(&matching, &custom));
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn queue_detail_only_attributes_a_correlated_removal() {
        let enqueued_at = "2026-12-06T12:00:00Z";
        let mut queued = json!({"state":"OPEN","headRefOid":"head","baseRefName":"feature",
            "isInMergeQueue":true,"mergeQueueEntry":{"position":2,"state":"AWAITING_CHECKS",
                "estimatedTimeToMerge":120,"enqueuedAt":enqueued_at,
                "headCommit":{"oid":"head"},"mergeQueue":{"id":"queue"}}});
        let exited = json!({"state":"OPEN","headRefOid":"head","baseRefName":"feature","isInMergeQueue":false});
        let mut matched = exited.clone();
        matched["timelineItems"]["nodes"] = json!([
            {"__typename":"AddedToMergeQueueEvent","createdAt":enqueued_at,"mergeQueue":{"id":"queue"}},
            {"__typename":"RemovedFromMergeQueueEvent","createdAt":"2026-12-06T12:01:00Z",
                "beforeCommit":{"oid":"head"},"mergeQueue":{"id":"queue"},"reason":"Merge group checks failed"}
        ]);
        let mut later_attempt = matched.clone();
        // Re-queueing the same head cannot lend its removal to the previous attempt.
        later_attempt["timelineItems"]["nodes"][0]["createdAt"] = json!("2026-12-06T12:00:30Z");
        let visible = gql(json!({"node":queued}));
        queued["mergeQueueEntry"]["estimatedTimeToMerge"] = Value::Null;
        let (github, server) = replay(vec![
            gql(json!({"node":exited})),
            visible,
            gql(json!({"node":queued})),
            gql(json!({"node":exited})),
            gql(json!({"node":later_attempt})),
            gql(json!({"node":exited})),
            gql(json!({"node":matched})),
        ]);
        let pr = fixture();
        assert_eq!(
            read_queue_detail(&github, &pr).await.unwrap(),
            json!({"inQueue":false})
        );
        assert_eq!(
            read_queue_detail(&github, &pr).await.unwrap(),
            json!({"inQueue":true,"position":2,"state":"AWAITING_CHECKS","estimatedTimeToMerge":120})
        );
        assert_eq!(
            read_queue_detail(&github, &pr).await.unwrap(),
            json!({"inQueue":true,"position":2,"state":"AWAITING_CHECKS"})
        );
        assert_eq!(
            read_queue_detail(&github, &pr).await.unwrap(),
            json!({"inQueue":false})
        );
        assert_eq!(
            read_queue_detail(&github, &pr).await.unwrap(),
            json!({"inQueue":false,"exitReason":"Merge group checks failed"})
        );
        assert_eq!(server.join().unwrap().len(), 7);
    }

    fn options_node() -> Value {
        json!({"state":"OPEN","isDraft":false,"headRefOid":"head","baseRefName":"feature",
            "isInMergeQueue":false,"isMergeQueueEnabled":false,"viewerCanEnableAutoMerge":true,
            "viewerCanUpdateBranch":true,"autoMergeRequest":null,
            "repository":{"autoMergeAllowed":true,"squashMergeAllowed":true}})
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn update_branch_uses_expected_head_and_waits_for_a_refresh() {
        let options = gql(json!({"node":options_node()}));
        let mut new_head = options_node();
        new_head["headRefOid"] = json!("new-head");
        let (github, server) = replay(vec![
            options.clone(),
            (202, "", "{}".into()),
            options,
            gql(json!({"node":new_head})),
        ]);
        let pr = fixture();
        let payload = json!({"head":"head","base":"feature"});
        assert_eq!(
            apply_merge_later_action(&github, &pr, "updateBranch", &payload)
                .await
                .unwrap(),
            json!({"accepted":true,"updatingBranch":true})
        );
        let waiting = read_merge_later_options(&github, &pr).await.unwrap();
        assert_eq!(waiting["updatingBranch"], true);
        assert_eq!(waiting["updateBranch"], false);
        assert_eq!(waiting["autoMerge"], false);
        assert_eq!(
            read_merge_later_options(&github, &pr).await.unwrap_err(),
            REVISION_CHANGED
        );
        let requests = server.join().unwrap();
        assert_eq!(
            requests[1],
            (
                "PUT /repos/example/widgets/pulls/17/update-branch HTTP/1.1".into(),
                json!({"expected_head_sha":"head"})
            )
        );
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn auto_merge_checks_fresh_capabilities_and_never_expands_the_stack() {
        let mut denied = options_node();
        denied["viewerCanEnableAutoMerge"] = json!(false);
        let mut queue = options_node();
        queue["isMergeQueueEnabled"] = json!(true);
        let options = gql(json!({"node":options_node()}));
        let enabled = gql(json!({"enablePullRequestAutoMerge":{"pullRequest":{"id":"top"}}}));
        let (github, server) = replay(vec![
            gql(json!({"node":denied})),
            options.clone(),
            options,
            enabled.clone(),
            gql(json!({"node":queue})),
            enabled,
        ]);
        let pr = fixture();
        for payload in [
            json!({"head":"stale","method":"squash"}),
            json!({"head":"head","method":"squash"}), // fresh permission denied
            json!({"head":"head","method":"rebase"}), // repository only allows squash
        ] {
            assert!(
                apply_merge_later_action(&github, &pr, "autoMerge", &payload)
                    .await
                    .is_err()
            );
        }
        let payload = json!({"head":"head","method":"squash","includeStack":true});
        assert_eq!(
            apply_merge_later_action(&github, &pr, "autoMerge", &payload)
                .await
                .unwrap(),
            json!({"autoMergeEnabled":true})
        );
        assert_eq!(
            apply_merge_later_action(&github, &pr, "autoMerge", &json!({"head":"head"}))
                .await
                .unwrap(),
            json!({"autoMergeEnabled":true})
        );
        let requests = server.join().unwrap();
        assert_eq!(
            requests[3].1["variables"]["input"],
            json!({"pullRequestId":"top","expectedHeadOid":"head","includeStack":false,"mergeMethod":"SQUASH"})
        );
        assert_eq!(
            requests[5].1["variables"]["input"],
            json!({"pullRequestId":"top","expectedHeadOid":"head","includeStack":false})
        );
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn reconcile_merge_http_replay() {
        let (github, server) = replay(vec![
            (
                200,
                "",
                json!({"status":"failed","details":{"message":"Required check failed"}})
                    .to_string(),
            ),
            (404, "", "{}".into()),
            schema(),
            gql(json!({"node":{"state":"OPEN","headRefOid":"head","isInMergeQueue":false}})),
            // The host's schema is cached after the first read.
            gql(json!({"node":{"state":"OPEN","headRefOid":"head","isInMergeQueue":true}})),
        ]);
        let pending = attempt(MergeOutcome::Pending { uuid: UUID.into() });
        assert_eq!(
            poll(&github, &pending).await.unwrap(),
            MergeOutcome::Failed {
                message: "Required check failed".into()
            }
        );
        assert_eq!(
            poll(&github, &pending).await.unwrap(),
            MergeOutcome::Unknown
        );
        assert_eq!(
            poll(&github, &attempt(MergeOutcome::Unknown))
                .await
                .unwrap(),
            MergeOutcome::Enqueued
        );
        assert!(server
            .join()
            .unwrap()
            .iter()
            .all(|(line, _)| !line.starts_with("PUT ")));
    }
}
