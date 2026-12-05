use std::{sync::LazyLock, time::Duration};

use regex::Regex;
use reqwest::header;
use serde_json::{json, Value};

use crate::{
    github::{authorization, client, nodes, response_json, text},
    model::PullRequest,
    ttl_cache::{self, TtlCache},
};

const ENDPOINT: &str = "https://api.linear.app/graphql";
const ISSUE: &str = include_str!("provider_queries/linearIssue.graphql");
const EXTRAS: &str = include_str!("provider_queries/linearExtras.graphql");
const TEAM: &str = r#"query TicketTeam($id: String!) { team(id: $id) {
    states { nodes { id name type color position } }
    members(first: 250) { nodes { id name displayName url active } }

} }"#;

const LABEL_CHOICES: &str = r#"query($team: ID!, $after: String) {
  issueLabels(first: 250, after: $after, filter: { or: [{ team: { id: { eq: $team } } }, { team: { null: true } }] }) {
    nodes { id name color isGroup parent { id name } } pageInfo { hasNextPage endCursor }
  }
}"#;
const RELEASE_CHOICES: &str = r#"query { releases(first: 100, filter: { stage: { type: { nin: [completed, canceled] } } }) {
    nodes { id name stage { color } }
} }"#;

// A team's states, members and labels change rarely and only feed the ticket editor, so every
// ticket of the team reads them from here for a while. Releases are workspace-wide and a new
// one must show up at once, so they are asked for on every ticket, alongside.
const TEAM_CHOICES_TTL: Duration = Duration::from_secs(15 * 60);
static TEAM_CHOICES: LazyLock<TtlCache<(String, String), Value>> = LazyLock::new(TtlCache::new);

/// Drops the cached team choices, for a changed or removed Linear key.
pub(crate) fn forget_team_choices() {
    TEAM_CHOICES.retain(|_| false);
}

async fn team_choices(token: &str, team: &str) -> Result<Value, String> {
    let key = (ttl_cache::scope(token), team.to_owned());
    let cached = async {
        if let Some(choices) = TEAM_CHOICES.fresh(&key) {
            return Ok(choices);
        }
        let (team_result, labels) = tokio::join!(
            post(token, TEAM, json!({ "id": team }), true),
            label_choices(token, team),
        );
        let mut data = team_result?;
        if let (true, Ok(labels)) = (data["team"].is_object(), &labels) {
            data["team"]["labels"] = labels.clone();
            TEAM_CHOICES.put(key.clone(), data.clone(), TEAM_CHOICES_TTL);
        }
        // Without labels the answer is shown but not kept, so the next ticket asks again.
        Ok::<_, String>(data)
    };
    let (data, releases) = tokio::join!(cached, post(token, RELEASE_CHOICES, json!({}), false));
    let mut data = data?;
    if let (true, Ok(releases)) = (data["team"].is_object(), releases) {
        data["team"]["releases"] = releases["releases"].clone();
    }
    Ok(data)
}

async fn label_choices(token: &str, team: &str) -> Result<Value, String> {
    let mut labels = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut cursor: Option<String> = None;
    loop {
        let page = post(
            token,
            LABEL_CHOICES,
            json!({"team":team,"after":cursor}),
            false,
        )
        .await?;
        let page = &page["issueLabels"];
        labels.extend(
            page["nodes"]
                .as_array()
                .ok_or("Linear label choices did not load.")?
                .iter()
                .cloned(),
        );
        match page["pageInfo"]["hasNextPage"].as_bool() {
            Some(false) => return Ok(json!({"nodes":labels})),
            Some(true) => {
                let next = page["pageInfo"]["endCursor"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .ok_or("Linear returned an empty label cursor.")?;
                if !seen.insert(next.to_owned()) {
                    return Err("Linear repeated a label cursor.".into());
                }
                cursor = Some(next.into());
            }
            None => return Err("Linear label pagination is unavailable.".into()),
        }
    }
}

async fn post(token: &str, query: &str, variables: Value, partial: bool) -> Result<Value, String> {
    if token.trim().is_empty() {
        return Err("A Linear API key is required".into());
    }
    let response = client()?
        .post(ENDPOINT)
        .header(header::AUTHORIZATION, authorization(token)?)
        .json(&json!({ "query": query, "variables": variables }))
        .send()
        .await
        .map_err(|_| "Could not connect to Linear")?;
    let status = response.status();
    let mut body = response_json(response, "linear.graphql", 1).await?;
    let errors = body["errors"].as_array();
    if !status.is_success()
        || (!partial && errors.is_some_and(|errors| !errors.is_empty()))
        || body["data"].is_null()
    {
        let message = errors.into_iter().flatten().find_map(|error| {
            error["extensions"]["userPresentableMessage"]
                .as_str()
                .or_else(|| error["userPresentableMessage"].as_str())
                .or_else(|| error["message"].as_str())
        });
        return Err(message
            .map(|message| {
                message
                    .replace(token, "[redacted]")
                    .chars()
                    .take(600)
                    .collect()
            })
            .unwrap_or_else(|| format!("Linear returned HTTP {status}")));
    }
    Ok(body["data"].take())
}

pub async fn verify(token: &str) -> Result<(), String> {
    let viewer = post(token, "query { viewer { id } }", json!({}), false).await?;
    if text(&viewer["viewer"]["id"]).is_empty() {
        return Err("Linear did not return an account".into());
    }
    Ok(())
}

static ISSUE_KEY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)(?:^|[^a-z0-9])([a-z][a-z0-9]{0,6})-([0-9]+)(?:$|[^a-z0-9])").unwrap()
});

/// An issue key such as `APP-12` in the title or branch: the detail will likely find a ticket.
pub(crate) fn mentions_issue(title: &str, head_ref: &str) -> bool {
    ISSUE_KEY.is_match(title) || ISSUE_KEY.is_match(head_ref)
}

fn issue_key(pr: &PullRequest) -> Option<(String, u32)> {
    [&pr.title, &pr.head_ref].into_iter().find_map(|value| {
        let found = ISSUE_KEY.captures(value)?;
        Some((found[1].to_ascii_uppercase(), found[2].parse().ok()?))
    })
}

pub fn url_issue_key(url: &url::Url) -> Option<String> {
    url_issue_ref(url).map(|(_, key)| key)
}

pub(crate) fn url_issue_ref(url: &url::Url) -> Option<(&str, String)> {
    if url.scheme() != "https"
        || url.host_str() != Some("linear.app")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let mut parts = url.path_segments()?;
    let workspace = parts.next()?;
    let page = parts.next()?;
    let key = parts.next()?;
    if workspace.is_empty() || page != "issue" {
        return None;
    }
    // Linear issue URLs may include a title slug and a trailing slash.
    if !matches!(parts.collect::<Vec<_>>().as_slice(), [] | [_] | [_, ""]) {
        return None;
    }
    let identifier = key.rsplit_once('-').is_some_and(|(team, number)| {
        team.starts_with(|ch: char| ch.is_ascii_alphabetic())
            && team.bytes().all(|byte| byte.is_ascii_alphanumeric())
            && !number.is_empty()
            && number.bytes().all(|byte| byte.is_ascii_digit())
    });
    (identifier || uuid::Uuid::parse_str(key).is_ok())
        .then(|| (workspace, key.to_ascii_uppercase()))
}

pub(crate) fn references_issue(pr: &PullRequest, key: &str) -> bool {
    [&pr.title, &pr.head_ref, &pr.body].into_iter().any(|text| {
        let upper = text.to_ascii_uppercase();
        let bytes = upper.as_bytes();
        upper.match_indices(key).any(|(start, _)| {
            (start == 0 || !bytes[start - 1].is_ascii_alphanumeric())
                && !bytes
                    .get(start + key.len())
                    .is_some_and(u8::is_ascii_alphanumeric)
        })
    })
}

pub async fn lookup_references(
    token: &str,
    pulls: &[PullRequest],
) -> Result<Vec<Result<Option<String>, ()>>, String> {
    let mut declarations = Vec::new();
    let mut fields = Vec::new();
    let mut variables = serde_json::Map::new();
    for (index, pr) in pulls.iter().enumerate() {
        declarations.push(format!("$url{index}: String!"));
        fields.push(format!("p{index}: attachmentsForURL(url: $url{index}, first: 1) {{ nodes {{ issue {{ url }} }} }}"));
        variables.insert(format!("url{index}"), json!(pr.url));
        if let Some((team, number)) = issue_key(pr) {
            declarations.extend([
                format!("$team{index}: String!"),
                format!("$number{index}: Float!"),
            ]);
            fields.push(format!("k{index}: issues(first: 1, filter: {{ team: {{ key: {{ eq: $team{index} }} }}, number: {{ eq: $number{index} }} }}) {{ nodes {{ url }} }}"));
            variables.insert(format!("team{index}"), json!(team));
            variables.insert(format!("number{index}"), json!(number));
        }
    }
    let query = format!(
        "query TicketLinks({}) {{ {} }}",
        declarations.join(", "),
        fields.join(" ")
    );
    let data = post(token, &query, variables.into(), true).await?;
    Ok(reference_results(&data, pulls.len()))
}

fn reference_results(data: &Value, count: usize) -> Vec<Result<Option<String>, ()>> {
    (0..count)
        .map(|index| {
            let attachment = &data[format!("p{index}")];
            let key = &data[format!("k{index}")];
            let url = nodes(attachment)
                .iter()
                .find_map(|node| node["issue"]["url"].as_str())
                .or_else(|| nodes(key).iter().find_map(|node| node["url"].as_str()))
                .filter(|value| {
                    url::Url::parse(value)
                        .ok()
                        .and_then(|url| url_issue_key(&url))
                        .is_some()
                })
                .map(str::to_owned);
            if url.is_some() || attachment["nodes"].is_array() {
                Ok(url)
            } else {
                Err(())
            }
        })
        .collect()
}

#[cfg(test)]
mod reference_tests {
    use super::*;

    #[test]
    fn prefers_attachments_and_distinguishes_missing_and_failed_aliases() {
        let data = json!({
            "p0":{"nodes":[{"issue":{"url":"https://linear.app/example/issue/APP-1"}}]},
            "k0":{"nodes":[{"url":"https://linear.app/example/issue/APP-2"}]},
            "p1":null,
            "k1":{"nodes":[{"url":"https://linear.app/example/issue/APP-3"}]},
            "p2":{"nodes":[]},
            "p3":null,
            "p4":{"nodes":[{"issue":{"url":"https://example.test/example/issue/APP-4"}}]}
        });
        assert_eq!(
            reference_results(&data, 5),
            vec![
                Ok(Some("https://linear.app/example/issue/APP-1".into())),
                Ok(Some("https://linear.app/example/issue/APP-3".into())),
                Ok(None),
                Err(()),
                Ok(None),
            ]
        );
    }

    #[test]
    fn matches_the_title_first_and_accepts_lowercase_branch_identifiers() {
        let mut pr = PullRequest {
            title: "[Release] APP-2 Fix".into(),
            head_ref: "example/app-4-fix".into(),
            body: "APP-8".into(),
            ..Default::default()
        };
        assert_eq!(issue_key(&pr), Some(("APP".into(), 2)));
        pr.title = "Fix a project".into();
        assert_eq!(issue_key(&pr), Some(("APP".into(), 4)));
        pr.head_ref = "example/fix".into();
        assert_eq!(issue_key(&pr), None);
        assert!(mentions_issue("Fix APP-8 crash", ""));
        assert!(!mentions_issue("Fix a project", "example/fix"));
    }
}

pub async fn lookup(token: &str, pr: &PullRequest) -> Result<Value, String> {
    let (query, vars) = if let Some((team, number)) = issue_key(pr) {
        (
            format!(
                r#"query Ticket($url: String!, $team: String!, $number: Float!) {{
            linked: attachmentsForURL(url: $url, first: 1) {{ nodes {{ issue {{ ...Issue }} }} }}
            named: issues(first: 1, filter: {{ team: {{ key: {{ eq: $team }} }}, number: {{ eq: $number }} }}) {{ nodes {{ ...Issue }} }}
        }} {ISSUE}"#
            ),
            json!({ "url": pr.url, "team": team, "number": number }),
        )
    } else {
        (
            format!(
                r#"query Ticket($url: String!) {{ linked: attachmentsForURL(url: $url, first: 1) {{ nodes {{ issue {{ ...Issue }} }} }} }} {ISSUE}"#
            ),
            json!({ "url": pr.url }),
        )
    };
    let data = post(token, &query, vars, true).await?;
    let issue = nodes(&data["linked"])
        .first()
        .and_then(|node| node["issue"].as_object())
        .or_else(|| nodes(&data["named"]).first().and_then(Value::as_object));
    let Some(issue) = issue else {
        return Ok(Value::Null);
    };
    let mut issue = issue.clone();
    let id = issue
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let team = issue
        .get("team")
        .and_then(|team| team["id"].as_str())
        .unwrap_or_default()
        .to_owned();
    let (extras, choices) = tokio::join!(post(token, EXTRAS, json!({ "id": id }), false), async {
        if team.is_empty() {
            Ok(Value::Null)
        } else {
            team_choices(token, &team).await
        }
    });
    match extras {
        Ok(extras) => {
            if let Some(extra) = extras["issue"].as_object() {
                for (key, value) in extra {
                    if !value.is_null() || !issue.contains_key(key) {
                        issue.insert(key.clone(), value.clone());
                    }
                }
            }
            if extras["viewer"].is_object() {
                issue.insert("viewer".into(), extras["viewer"].clone());
            }
        }
        Err(error) => {
            issue.insert("activityError".into(), json!(error));
        }
    }
    if let Ok(choices) = choices {
        issue.insert("teamChoices".into(), choices["team"].clone());
    }
    Ok(Value::Object(issue))
}

pub async fn action(token: &str, id: &str, name: &str, payload: Value) -> Result<Value, String> {
    let (query, variables, field) = mutation_request(id, name, payload)?;
    let input = variables["input"].clone();
    let comment_id = if field == "commentCreate" {
        input["id"].as_str()
    } else {
        None
    };
    let failure = match post(token, query, variables, false).await {
        Ok(result)
            if result[field]["success"] == true
                && (comment_id.is_none()
                    || matches_created_comment(&result[field]["comment"], &input)) =>
        {
            return Ok(result[field].clone());
        }
        Ok(_) => "Linear could not apply the change".into(),
        Err(error) => error,
    };
    if let Some(comment_id) = comment_id {
        // This UUID identifies a particular draft, even if an unanswered create reached Linear.
        let lookup = post(
            token,
            "query CreatedComment($id: String!) { comment(id: $id) { id issueId parentId } }",
            json!({ "id": comment_id }),
            false,
        );
        if let Ok(Ok(result)) = tokio::time::timeout(Duration::from_secs(4), lookup).await {
            let comment = &result["comment"];
            if matches_created_comment(comment, &input) {
                return Ok(json!({ "success": true, "comment": comment }));
            }
        }
    }
    Err(failure)
}

fn matches_created_comment(comment: &Value, input: &Value) -> bool {
    comment["id"].is_string()
        && comment["id"] == input["id"]
        && comment["issueId"] == input["issueId"]
        && comment["parentId"] == input["parentId"]
}

fn mutation_request(
    id: &str,
    name: &str,
    payload: Value,
) -> Result<(&'static str, Value, &'static str), String> {
    if id.trim().is_empty() {
        return Err("No Linear issue is selected".into());
    }
    Ok(match name {
        "update" | "linearUpdate" => {
            let input = payload.get("input").unwrap_or(&payload);
            let mut input = input
                .as_object()
                .ok_or("Missing Linear issue changes")?
                .clone();
            input.retain(|key, _| {
                matches!(
                    key.as_str(),
                    "title"
                        | "description"
                        | "stateId"
                        | "priority"
                        | "assigneeId"
                        | "projectId"
                        | "labelIds"
                        | "releaseIds"
                        | "addedLabelIds"
                        | "removedLabelIds"
                        | "addedReleaseIds"
                        | "removedReleaseIds"
                        | "dueDate"
                        | "estimate"
                )
            });
            if input.is_empty() {
                return Err("No Linear issue changes are selected".into());
            }
            ("mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }", json!({"id": id, "input": input}), "issueUpdate")
        }
        "comment" | "linearComment" => {
            let body = payload["body"]
                .as_str()
                .or_else(|| payload["text"].as_str())
                .filter(|body| !body.trim().is_empty())
                .ok_or("Enter a Linear comment first")?;
            let mut input = json!({ "issueId": id, "body": body });
            if let Some(parent) = payload["parentId"].as_str() {
                input["parentId"] = json!(parent);
            }
            if let Some(comment_id) = payload.get("commentId") {
                let comment_id = comment_id
                    .as_str()
                    .and_then(|id| uuid::Uuid::parse_str(id).ok())
                    .filter(|id| id.get_version() == Some(uuid::Version::Random))
                    .ok_or("The Linear comment ID must be a UUID v4.")?;
                input["id"] = json!(comment_id.to_string());
            }
            ("mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id issueId parentId } } }", json!({"input": input}), "commentCreate")
        }
        "subscribe" | "linearSubscribe" | "unsubscribe" | "linearUnsubscribe" => {
            let user = payload["userId"]
                .as_str()
                .ok_or("Choose a Linear subscriber")?;
            let vars = json!({ "id": id, "user": user });
            if matches!(name, "subscribe" | "linearSubscribe") {
                ("mutation($id: String!, $user: String!) { issueSubscribe(id: $id, userId: $user) { success } }", vars, "issueSubscribe")
            } else {
                ("mutation($id: String!, $user: String!) { issueUnsubscribe(id: $id, userId: $user) { success } }", vars, "issueUnsubscribe")
            }
        }
        _ => return Err(format!("Unsupported Linear action: {name}")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn comment_recovery_matches_the_client_uuid_and_thread() {
        let uuid = "8d2b1b55-8edd-4c9b-971b-6f5db52e26e6";
        let (query, variables, field) = mutation_request(
            "issue-fixture",
            "comment",
            json!({"commentId":uuid,"body":"A reply","parentId":"root"}),
        )
        .unwrap();
        assert_eq!(field, "commentCreate");
        assert!(query.contains("comment { id issueId parentId }"));
        assert_eq!(
            variables["input"],
            json!({"id":uuid,"issueId":"issue-fixture","body":"A reply","parentId":"root"})
        );
        assert!(mutation_request(
            "issue-fixture",
            "comment",
            json!({"commentId":"invalid","body":"A reply"}),
        )
        .is_err());
        let input = &variables["input"];
        let mut comment = json!({"id":uuid,"issueId":"issue-fixture","parentId":"root"});
        assert!(matches_created_comment(&comment, input));
        comment["parentId"] = Value::Null;
        assert!(!matches_created_comment(&comment, input));
        comment["parentId"] = json!("root");
        comment["issueId"] = json!("other issue");
        assert!(!matches_created_comment(&comment, input));
        assert!(!matches_created_comment(&Value::Null, input));
    }

    #[test]
    fn ticket_edits_produce_only_the_selected_issue_field_or_subscriber() {
        let id = "issue-fixture";
        for input in [
            json!({"stateId":"started"}),
            json!({"stateId":"completed"}),
            json!({"stateId":"unstarted"}),
            json!({"priority":2}),
            json!({"assigneeId":"ada"}),
            json!({"assigneeId":null}),
        ] {
            let (query, variables, field) =
                mutation_request(id, "update", json!({"input":input})).unwrap();
            assert_eq!(field, "issueUpdate");
            assert!(query.contains("issueUpdate(id: $id, input: $input)"));
            assert_eq!(variables, json!({"id":id, "input":input}));
        }
        for (name, expected) in [
            ("subscribe", "issueSubscribe"),
            ("unsubscribe", "issueUnsubscribe"),
        ] {
            let (query, variables, field) =
                mutation_request(id, name, json!({"userId":"bea"})).unwrap();
            assert_eq!(field, expected);
            assert!(query.contains(&format!("{expected}(id: $id, userId: $user)")));
            assert_eq!(variables, json!({"id":id,"user":"bea"}));
        }
    }

    #[test]
    fn reads_a_ticket_key_from_title_or_branch() {
        let mut pr = PullRequest {
            title: "Add snapshot support".into(),
            head_ref: "feature/APP2-42-snapshots".into(),
            ..Default::default()
        };
        assert_eq!(issue_key(&pr), Some(("APP2".into(), 42)));
        pr.title = "MERGE-12 Add snapshot support".into();
        assert_eq!(issue_key(&pr), Some(("MERGE".into(), 12)));
    }
}
