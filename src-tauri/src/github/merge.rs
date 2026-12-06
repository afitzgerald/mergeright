use super::*;
use crate::model::{MergeOutcome, NativeStack};
use crate::storage::MergeAttempt;
use std::collections::BTreeMap;

#[derive(Clone, Copy)]
pub(super) struct PullFields {
    stacks: bool,
    queue: bool,
    legacy_merge: bool,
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
                legacy_merge: false,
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
        // GHES through 3.23 documents only synchronous REST merge. Select the endpoint
        // before submitting: a 404 from a write can also mean the PR is inaccessible.
        let enterprise_version = reply.header("x-github-enterprise-version").and_then(|v| {
            let mut parts = v.split('.');
            Some((
                parts.next()?.parse::<u32>().ok()?,
                parts.next()?.parse::<u32>().ok()?,
            ))
        });
        let data = reply.checked(self.token)?["data"].take();
        let fields = data["__type"]["fields"]
            .as_array()
            .filter(|f| !f.is_empty())
            .ok_or_else(|| "GitHub did not return the pull request schema".to_string())?;
        let has = |name: &str| fields.iter().any(|f| f["name"] == name);
        let stacks = has("stack") && has("stackEntry");
        let fields = PullFields {
            legacy_merge: enterprise_version.map_or(!stacks, |version| version <= (3, 23)),
            stacks,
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
    use_async: bool,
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
            use_async: !fields.legacy_merge || !stack.is_null(),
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
            && !pr.merge_request.as_ref().is_some_and(|request| request.active());
        if likely {
            let (preflight, scope) =
                tokio::join!(self.merge_preflight(pr, account), self.merge_scope(pr));
            (preflight, Some(scope))
        } else {
            (self.merge_preflight(pr, account).await, None)
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum MergeApi {
    Async,
    LegacyDirect,
    LegacyQueue,
}

pub(crate) enum PreparedMerge<'a> {
    Complete(MergeOutcome),
    Submit {
        request: RequestBuilder,
        token: &'a str,
        scope: String,
        api: MergeApi,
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
    crate::triage::check_merge(&fresh, &payload["bypassReasons"])?;
    let status = crate::triage::merge_status(&fresh);
    let reasons = &status["reasons"];
    if let Some(reason) = reasons[0].as_str() {
        if *reasons != crate::triage::merge_status(pr)["reasons"]
            && *reasons != payload["bypassReasons"]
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
    if scope.use_async {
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
    }
    let (request, api) = if queue && !scope.use_async {
        let request = github.request(Method::POST, github.graphql.clone())?.json(&json!({
            "query":query!("enqueuePullRequest"),"variables":{"id":pr.node_id,"head":pr.updated_sha}
        }));
        (request, MergeApi::LegacyQueue)
    } else {
        let (owner, repo) = repository(pr)?;
        let endpoint = if scope.use_async {
            "merge-async"
        } else {
            "merge"
        };
        let url = github.endpoint(&[
            "repos",
            owner,
            repo,
            "pulls",
            &pr.number.to_string(),
            endpoint,
        ])?;
        let request = github.request(Method::PUT, url)?.json(&body);
        if scope.use_async {
            (
                request.header("X-GitHub-Api-Version", "2026-03-10"),
                MergeApi::Async,
            )
        } else {
            (request, MergeApi::LegacyDirect)
        }
    };
    Ok(PreparedMerge::Submit {
        request,
        token: github.token,
        scope: github.scope,
        api,
    })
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
        let (request, token, scope, api) = match self {
            Self::Complete(result) => return result,
            Self::Submit {
                request,
                token,
                scope,
                api,
            } => (request, token, scope, api),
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
        if api == MergeApi::LegacyQueue && reply.status.is_success() {
            return if body["data"]["enqueuePullRequest"]["mergeQueueEntry"]["id"].is_string() {
                MergeOutcome::Enqueued
            } else {
                // A partial GraphQL mutation response can arrive after the queue entry was created.
                MergeOutcome::Unknown
            };
        }
        if api == MergeApi::Async
            && (reply.status.is_success() || reply.status == StatusCode::CONFLICT)
        {
            let result = outcome(&body, token);
            return match (&result, reply.status) {
                (MergeOutcome::Pending { .. }, StatusCode::ACCEPTED | StatusCode::CONFLICT)
                | (MergeOutcome::Merged | MergeOutcome::Enqueued, StatusCode::OK) => result,
                _ => MergeOutcome::Unknown,
            };
        }
        if api == MergeApi::LegacyDirect && reply.status == StatusCode::OK {
            return match body["merged"].as_bool() {
                Some(true) => MergeOutcome::Merged,
                Some(false) => MergeOutcome::Failed {
                    message: body["message"]
                        .as_str()
                        .map(|_| provider_error(reply.status, &body, token))
                        .unwrap_or_else(|| "GitHub declined the merge".into()),
                },
                None => MergeOutcome::Unknown,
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
    if let MergeOutcome::Pending { uuid } = &attempt.outcome {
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
            "mergeable":"MERGEABLE","reviewDecision":"APPROVED","reviewThreads":{"nodes":[]},
            "commits":{"nodes":[{"commit":{"oid":"head"}}]}
        }}})
    }

    fn preflight() -> Reply {
        gql(preflight_data())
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
        let pr = PullRequest { conflicted: true, ..fixture() };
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
                assert!(result.err().unwrap().contains("confirm bypassing the rules"));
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
    async fn stack_queue_http_replay() {
        for code in [202, 409] {
            let pending =
                json!({"status":"pending","details":{"uuid":UUID,"expected_head_sha":"head"}})
                    .to_string();
            let (github, server) = replay_routed(vec![
                (FIELDS, schema()),
                (SCOPE, scope(true)),
                (STACK, stack_page()),
                (PREFLIGHT, preflight()),
                (SCOPE, scope(true)),
                (STACK, stack_page()),
                ("", (code, "", pending.clone())),
                ("", (200, "", pending)),
                ("", gql(json!({"node":{"state":"OPEN","headRefOid":"head","isInMergeQueue":false}}))),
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
            response["data"]["repository"]["pullRequest"][field] = value;
            // The scope is read alongside the preflight even when the preflight then fails.
            let (github, server) = replay_routed(vec![
                (PREFLIGHT, (200, "", response.to_string())),
                (FIELDS, schema()),
                (SCOPE, scope(false)),
            ]);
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

        let mut old_schema = gql(json!({"__type":{"fields":[{"name":"state"}]}}));
        old_schema.1 = "X-GitHub-Enterprise-Version: 3.20.1\r\n";
        let (github, server) = replay_routed(vec![
            (PREFLIGHT, preflight()),
            (FIELDS, old_schema),
            (SCOPE, scope(false)),
            ("PUT ", (200, "", json!({"merged":true}).to_string())),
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
                "PUT /repos/example/widgets/pulls/17/merge HTTP/1.1".into(),
                json!({"sha":"head","merge_method":"squash"})
            )
        );
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn legacy_queue_http_replay() {
        let mut fields = schema();
        fields.1 = "X-GitHub-Enterprise-Version: 3.22.1\r\n";
        let mut member: Value = serde_json::from_str(&scope(false).2).unwrap();
        member["data"]["node"]["isMergeQueueEnabled"] = json!(true);
        let (github, server) = replay_routed(vec![
            (PREFLIGHT, preflight()),
            (FIELDS, fields),
            (SCOPE, (200, "", member.to_string())),
            ("enqueuePullRequest", gql(json!({"enqueuePullRequest":{"mergeQueueEntry":{"id":"entry"}}}))),
        ]);
        let merge = prepare(github, &account(), &fixture(), &json!({"queue":true}))
            .await
            .unwrap();
        assert_eq!(merge.submit().await, MergeOutcome::Enqueued);
        let requests = server.join().unwrap();
        let enqueue = requests.last().unwrap();
        assert_eq!(enqueue.0, "POST /graphql HTTP/1.1");
        assert!(text(&enqueue.1["query"]).contains("expectedHeadOid: $head"));
        assert_eq!(
            enqueue.1["variables"],
            json!({"id":"top","head":"head"})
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
