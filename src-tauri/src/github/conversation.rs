use super::{
    activity, actor, count, nodes, required, text, verify_revision, GitHub, Paging, PullRequest,
    REVISION_CHANGED,
};
use serde_json::{json, Map, Value};

#[derive(Clone, Copy)]
enum Direction {
    After,
    Before,
}

impl Direction {
    fn name(self) -> &'static str {
        match self {
            Self::After => "after",
            Self::Before => "before",
        }
    }

    fn more_and_cursor_fields(self) -> (&'static str, &'static str) {
        match self {
            Self::After => ("hasNextPage", "endCursor"),
            Self::Before => ("hasPreviousPage", "startCursor"),
        }
    }
}

// Tuple fields are the detail key, the GraphQL connection name, and page direction.
const SECTIONS: [(&str, &str, Direction); 8] = [
    ("comments", "comments", Direction::After),
    ("reviews", "reviews", Direction::Before),
    ("threads", "reviewThreads", Direction::After),
    ("commits", "commits", Direction::After),
    ("timeline", "timelineItems", Direction::Before),
    ("labels", "labels", Direction::After),
    ("reviewers", "reviewRequests", Direction::After),
    ("assignees", "assignees", Direction::After),
];

pub(super) fn detail_variables(
    owner: &str,
    repo: &str,
    number: u32,
    page: Option<(&str, &str)>,
) -> Value {
    // GitHub rejects omitted non-null directive variables even with query defaults.
    let mut variables = json!({
        "owner": owner, "name": repo, "number": number, "initial": page.is_none(),
    });
    if let Some((_, cursor)) = page {
        variables["cursor"] = json!(cursor);
    }
    for (section, _, _) in SECTIONS {
        variables[section] = json!(page.is_none_or(|(selected, _)| selected == section));
    }
    variables
}

fn page(connection: &Value, direction: Direction, previous_cursor: Option<&str>) -> Value {
    let (has_more_field, cursor_field) = direction.more_and_cursor_fields();
    let more = connection["pageInfo"][has_more_field].as_bool();
    let cursor = connection["pageInfo"][cursor_field]
        .as_str()
        .filter(|cursor| !cursor.is_empty() && Some(*cursor) != previous_cursor);
    let total_count = connection["totalCount"].as_u64();
    let nodes_complete = connection["nodes"].as_array().is_some_and(|items| {
        items.iter().all(Value::is_object)
            && (previous_cursor.is_some()
                || total_count.is_none_or(|total| total == items.len() as u64))
    });
    json!({
        "complete": more == Some(false) && nodes_complete,
        "hasMore": more == Some(true),
        "cursor": if more == Some(true) {cursor} else {None},
        "direction": direction.name(),
        "totalCount": total_count,
    })
}

// The UI shows only the opening comment's hunk, so the query asks for that one alone.
pub(super) fn thread_comments(thread: &Value) -> Vec<Value> {
    let mut comments = nodes(&thread["comments"])
        .iter()
        .filter(|node| node.is_object())
        .map(activity)
        .collect::<Vec<_>>();
    if let Some(first) = comments.first_mut() {
        first["diffHunk"] = nodes(&thread["hunk"])
            .first()
            .map_or(Value::Null, |node| node["diffHunk"].clone());
    }
    comments
}

fn items(section: &str, connection: &Value) -> Vec<Value> {
    nodes(connection)
        .iter()
        .filter(|node| node.is_object())
        .filter_map(|node| match section {
            "comments" | "reviews" | "threadComments" => Some(activity(node)),
            "threads" => Some(json!({
                "id": node["id"], "path": node["path"], "line": node["line"],
                "side": node["diffSide"], "startLine": node["startLine"],
                "resolved": node["isResolved"], "outdated": node["isOutdated"],
                "subjectType": node["subjectType"].as_str().unwrap_or("LINE"),
                "viewerCanReply": node["viewerCanReply"],
                "viewerCanResolve": node["viewerCanResolve"],
                "viewerCanUnresolve": node["viewerCanUnresolve"],
                "comments": thread_comments(node),
                "commentsPage": page(&node["comments"], Direction::After, None),
            })),
            "commits" => node["commit"].as_object().map(|commit| {
                json!({
                    "sha": commit.get("oid"), "message": commit.get("message"),
                    "createdAt": commit.get("committedDate"), "author": commit.get("author"),
                })
            }),
            "reviewers" => {
                let reviewer = &node["requestedReviewer"];
                if !reviewer["login"].is_string() && !reviewer["slug"].is_string() {
                    return None;
                }
                let mut reviewer = actor(reviewer);
                reviewer["asCodeOwner"] = json!(node["asCodeOwner"] == true);
                Some(reviewer)
            }
            "assignees" => Some(actor(node)),
            "timeline" | "labels" => Some(node.clone()),
            _ => unreachable!("conversation section must be validated first"),
        })
        .collect()
}

pub(super) fn initial_sections(
    detail: &Value,
    all_labels: Option<Vec<Value>>,
) -> Map<String, Value> {
    let mut pages = Map::new();
    let mut result = Map::new();
    for (section, field, direction) in SECTIONS {
        let connection = &detail[field];
        pages.insert(section.into(), page(connection, direction, None));
        result.insert(section.into(), json!(items(section, connection)));
    }
    if let Some(labels) = all_labels {
        pages.insert(
            "labels".into(),
            json!({"complete": true, "hasMore": false, "cursor": null,
                   "direction": "after", "totalCount": labels.len()}),
        );
        result.insert("labels".into(), json!(labels));
    }
    result.insert("conversationPages".into(), Value::Object(pages));
    result
}

fn verify_page_pr(pull: &Value, pr: &PullRequest) -> Result<(), String> {
    if !pull.is_object() || (!pr.node_id.is_empty() && pull["id"] != pr.node_id) {
        return Err("GitHub did not return this pull request.".into());
    }
    if pull["state"] == "MERGED" {
        return Err(REVISION_CHANGED.into());
    }
    if !pr.updated_sha.is_empty() && !pr.base_ref.is_empty() {
        verify_revision(&pull["headRefOid"], &pull["baseRefName"], pr)?;
    }
    Ok(())
}

pub(super) async fn load_page(
    github: &GitHub<'_>,
    pr: &PullRequest,
    owner: &str,
    repo: &str,
    payload: &Value,
) -> Result<Value, String> {
    let section = required(payload, "section")?;
    let cursor = required(payload, "cursor")?;
    let (connection, direction, thread_id) = if section == "threadComments" {
        let thread_id = required(payload, "threadId")?;
        let data = github
            .graphql(
                query!("conversationThreadComments"),
                json!({"threadId": thread_id, "cursor": cursor}),
            )
            .await?;
        let thread = &data["node"];
        if thread["id"] != thread_id || pr.node_id.is_empty() {
            return Err("GitHub did not return this review thread.".into());
        }
        verify_page_pr(&thread["pullRequest"], pr)?;
        (
            thread["comments"].clone(),
            Direction::After,
            Some(thread_id),
        )
    } else {
        let (_, field, direction) = SECTIONS
            .into_iter()
            .find(|(key, _, _)| *key == section)
            .ok_or("Unknown GitHub conversation section.")?;
        let vars = detail_variables(owner, repo, pr.number, Some((section, cursor)));
        let data = github.graphql(query!("detail"), vars).await?;
        let pull = &data["repository"]["pullRequest"];
        verify_page_pr(pull, pr)?;
        (pull[field].clone(), direction, None)
    };
    if !connection["nodes"].is_array() {
        return Err("GitHub did not return this conversation page.".into());
    }
    let mut result = json!({
        "section": section,
        "items": items(section, &connection),
        "page": page(&connection, direction, Some(cursor)),
    });
    if let Some(thread_id) = thread_id {
        result["threadId"] = json!(thread_id);
    }
    Ok(result)
}

pub(super) async fn search_reviewers(
    github: &GitHub<'_>,
    pr: &PullRequest,
    owner: &str,
    repo: &str,
    query: &str,
) -> Result<Value, String> {
    let query = query.trim();
    if query.is_empty() {
        let data = github
            .graphql(
                query!("conversationReviewerSuggestions"),
                json!({"pullRequestId": pr.node_id}),
            )
            .await?;
        let suggestions = data["node"]["suggestedReviewers"]
            .as_array()
            .ok_or("GitHub did not return reviewer suggestions for this pull request.")?;
        return Ok(json!(suggested_reviewers(suggestions, &pr.author)));
    }

    let endpoint = github.endpoint(&["repos", owner, repo, "teams"])?;
    let (users, teams) = tokio::join!(
        github.graphql(
            query!("assignableUsers"),
            json!({"owner": owner, "name": repo, "q": query}),
        ),
        github.pages(
            Paging::Cached,
            "github.repository_teams",
            endpoint,
            3,
            usize::MAX
        ),
    );
    let mut matches = nodes(&users?["repository"]["users"])
        .iter()
        .filter(|node| {
            node["login"]
                .as_str()
                .is_some_and(|login| !login.eq_ignore_ascii_case(&pr.author))
        })
        .map(actor)
        .collect::<Vec<_>>();
    let needle = query.to_ascii_lowercase();
    matches.extend(
        teams
            .unwrap_or_default()
            .iter()
            .filter(|team| {
                text(&team["slug"]).to_ascii_lowercase().contains(&needle)
                    || text(&team["name"]).to_ascii_lowercase().contains(&needle)
            })
            .take(5)
            .map(actor),
    );
    Ok(json!(matches))
}

pub(super) async fn search_assignees(
    github: &GitHub<'_>,
    owner: &str,
    repo: &str,
    query: &str,
) -> Result<Value, String> {
    let data = github
        .graphql(
            query!("assignableUsers"),
            json!({"owner": owner, "name": repo, "q": query.trim()}),
        )
        .await?;
    let matches = nodes(&data["repository"]["users"])
        .iter()
        .filter(|node| node["login"].as_str().is_some_and(|login| !login.is_empty()))
        .map(actor)
        .collect::<Vec<_>>();
    Ok(json!(matches))
}

fn suggested_reviewers(suggestions: &[Value], author: &str) -> Vec<Value> {
    let mut seen = std::collections::HashSet::new();
    suggestions
        .iter()
        .filter_map(|suggestion| {
            let reviewer = &suggestion["reviewer"];
            let login = reviewer["login"].as_str()?;
            if login.is_empty()
                || login.eq_ignore_ascii_case(author)
                || !seen.insert(login.to_ascii_lowercase())
            {
                return None;
            }
            let mut reviewer = actor(reviewer);
            reviewer["isAuthor"] = json!(suggestion["isAuthor"] == true);
            reviewer["isCommenter"] = json!(suggestion["isCommenter"] == true);
            Some(reviewer)
        })
        .collect()
}

pub(super) fn review_thread(value: &Value) -> Result<Value, String> {
    let path = required(value, "path")?;
    let body = required(value, "body")?;
    match text(&value["subjectType"]).to_ascii_uppercase().as_str() {
        "FILE" => return Ok(json!({"path": path, "body": body, "subjectType": "FILE"})),
        "LINE" | "" => {}
        _ => return Err("Invalid review comment subject type".into()),
    }
    let line = count(&value["line"]);
    if line == 0 {
        return Err("An inline comment needs a diff line".into());
    }
    let side = match text(&value["side"]).to_ascii_uppercase().as_str() {
        "LEFT" | "OLD" => "LEFT",
        "RIGHT" | "NEW" | "" => "RIGHT",
        _ => return Err("Invalid inline comment side".into()),
    };
    let mut thread = json!({ "path": path, "body": body, "line": line, "side": side });
    let start = count(&value["startLine"]);
    if start > 0 && start < line {
        thread["startLine"] = json!(start);
        thread["startSide"] = json!(side);
    }
    Ok(thread)
}

pub(super) fn is_file_thread(thread: &Value) -> bool {
    thread["subjectType"] == "FILE"
}

pub(super) fn matches_thread_anchor(observed: &Value, requested: &Value) -> bool {
    if observed["path"] != requested["path"] {
        return false;
    }
    if is_file_thread(requested) {
        return is_file_thread(observed)
            && observed["line"].is_null()
            && observed["startLine"].is_null();
    }
    (observed["subjectType"].is_null() || observed["subjectType"] == "LINE")
        && observed["line"] == requested["line"]
        && observed["diffSide"] == requested["side"]
        && observed["startLine"] == requested["startLine"]
        && (requested["startLine"].is_null() || observed["startDiffSide"] == requested["startSide"])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::github::tests::replay;

    #[test]
    fn detail_variables_send_explicit_booleans_for_initial_load_and_pagination() {
        let initial = detail_variables("owner", "repo", 42, None);
        let page = detail_variables("owner", "repo", 42, Some(("reviews", "older")));
        assert_eq!(
            initial,
            json!({
                "owner": "owner", "name": "repo", "number": 42, "initial": true,
                "labels": true, "assignees": true, "reviewers": true, "threads": true,
                "reviews": true, "comments": true, "commits": true, "timeline": true,
            })
        );
        assert_eq!(
            page,
            json!({
                "owner": "owner", "name": "repo", "number": 42, "initial": false,
                "labels": false, "assignees": false, "reviewers": false, "threads": false,
                "reviews": true, "comments": false, "commits": false, "timeline": false,
                "cursor": "older",
            })
        );
    }

    #[test]
    fn initial_detail_preserves_section_directions_and_thread_permissions() {
        let result = initial_sections(
            &json!({
                "reviews": {"totalCount": 2, "nodes": [{"id": "recent"}],
                            "pageInfo": {"hasPreviousPage": true, "startCursor": "older"}},
                "reviewThreads": {"totalCount": 1, "pageInfo": {"hasNextPage": false}, "nodes": [{
                    "id": "thread", "path": "file.rs", "subjectType": "FILE",
                    "viewerCanReply": true, "viewerCanResolve": false, "viewerCanUnresolve": true,
                    "comments": {"totalCount": 2, "nodes": [{"id": "opener"}],
                                 "pageInfo": {"hasNextPage": true, "endCursor": "reply"}}
                }]},
                "reviewRequests": {"totalCount": 2, "pageInfo": {"hasNextPage": false}, "nodes": [
                    {"asCodeOwner": true, "requestedReviewer": {"slug": "team", "teamName": "Team"}},
                    {"asCodeOwner": false, "requestedReviewer": {"login": "user"}}
                ]},
                "comments": {"totalCount": 2, "nodes": [{"id": "one"}],
                             "pageInfo": {"hasNextPage": false}}
            }),
            Some(vec![json!({"name": "review", "color": "ffffff"})]),
        );
        let pages = &result["conversationPages"];
        assert_eq!(pages.as_object().unwrap().len(), SECTIONS.len());
        assert_eq!(
            pages["reviews"],
            json!({"complete": false, "hasMore": true, "cursor": "older",
                   "direction": "before", "totalCount": 2})
        );
        assert_eq!(pages["threads"]["complete"], true);
        assert_eq!(pages["labels"]["complete"], true);
        assert_eq!(pages["comments"]["complete"], false);
        assert_eq!(pages["assignees"]["complete"], false);
        assert_eq!(result["threads"][0]["subjectType"], "FILE");
        assert_eq!(result["threads"][0]["line"], Value::Null);
        assert_eq!(result["threads"][0]["viewerCanReply"], true);
        assert_eq!(result["threads"][0]["viewerCanResolve"], false);
        assert_eq!(result["threads"][0]["viewerCanUnresolve"], true);
        assert_eq!(result["threads"][0]["commentsPage"]["cursor"], "reply");
        assert_eq!(result["reviewers"][0]["asCodeOwner"], true);
        assert_eq!(result["reviewers"][1]["asCodeOwner"], false);
    }

    #[test]
    fn suggestions_preserve_the_reasons_and_exclude_the_pr_author() {
        let suggestions = suggested_reviewers(
            &[
                json!({"reviewer": {"login": "pr-author"}, "isAuthor": true}),
                json!({"reviewer": {"login": "Dev", "name": "A Dev"},
                       "isAuthor": true, "isCommenter": true}),
                json!({"reviewer": {"login": "dev"}}),
            ],
            "PR-AUTHOR",
        );
        assert_eq!(suggestions.len(), 1);
        assert_eq!(suggestions[0]["login"], "Dev");
        assert_eq!(suggestions[0]["isAuthor"], true);
        assert_eq!(suggestions[0]["isCommenter"], true);
        assert!(suggestions[0].get("asCodeOwner").is_none());
    }

    fn fixture_pr() -> PullRequest {
        PullRequest {
            node_id: "pull".into(),
            updated_sha: "head".into(),
            base_ref: "main".into(),
            ..PullRequest::default()
        }
    }

    fn ok(data: Value) -> (u16, &'static str, String) {
        (200, "", json!({"data": data}).to_string())
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn reply_51_is_reachable_and_a_thread_from_another_pr_is_rejected() {
        let pull = json!({"id": "pull", "headRefOid": "head", "baseRefName": "main"});
        let initial_comments = json!({
            "totalCount": 51, "pageInfo": {"hasNextPage": true, "endCursor": "after-comment-50"},
            "nodes": (1..=50).map(|index| json!({"id": index.to_string()})).collect::<Vec<_>>()
        });
        let result = initial_sections(
            &json!({"reviewThreads":{"nodes":[{"id": "thread", "comments": initial_comments}]}}),
            None,
        );
        let thread = &result["threads"][0];
        assert_eq!(thread["comments"].as_array().unwrap().len(), 50);
        let request = json!({
            "section": "threadComments", "threadId": thread["id"],
            "cursor": thread["commentsPage"]["cursor"],
        });
        let mut reply = json!({"node": {
            "id": "thread", "pullRequest": pull, "comments": {
                "totalCount": 51, "pageInfo": {"hasNextPage": false},
                "nodes": [{"id": "51", "bodyText": "Decisive reply"}]
            }
        }});
        let (github, server) = replay(vec![ok(reply.clone()), {
            reply["node"]["pullRequest"]["id"] = json!("other");
            ok(reply)
        }]);
        let pr = fixture_pr();
        let loaded = load_page(&github, &pr, "owner", "repo", &request)
            .await
            .unwrap();
        assert_eq!(loaded["threadId"], "thread");
        assert_eq!(loaded["items"][0]["body"], "Decisive reply");
        assert_eq!(loaded["page"]["complete"], true);
        assert!(load_page(&github, &pr, "owner", "repo", &request)
            .await
            .is_err());
        for (_, request) in server.join().unwrap() {
            assert_eq!(
                request["variables"],
                json!({"threadId": "thread", "cursor": "after-comment-50"})
            );
        }
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn file_draft_readback_recovers_a_lost_write_in_a_mixed_review() {
        let pending_page = |threads: Vec<Value>| {
            ok(json!({
                "review": {"id": "review", "state": "PENDING", "commit": {"oid": "head"}},
                "pull": {"headRefOid": "head", "baseRefName": "main", "reviewThreads": {
                    "totalCount": threads.len(), "nodes": threads, "pageInfo": {"hasNextPage": false}
                }}
            }))
        };
        let (github, server) = replay(vec![
            ok(
                json!({"addPullRequestReview": {"pullRequestReview": {"id": "review", "state": "PENDING"}}}),
            ),
            pending_page(vec![]),
            (502, "", "Lost the file thread response".into()),
            pending_page(vec![json!({
                "id": "file-thread", "subjectType": "FILE", "path": "file.rs",
                "line": null, "startLine": null, "diffSide": "RIGHT",
                "comments": {"nodes": [
                    {"state": "PENDING", "body": "Whole file", "pullRequestReview": {"id": "review"}}
                ]}
            })]),
            ok(json!({"addPullRequestReviewThread": {"thread": {"id": "line-thread"}}})),
            ok(
                json!({"submitPullRequestReview": {"pullRequestReview": {"id": "review", "state": "APPROVED"}}}),
            ),
        ]);
        github
            .review(
                &fixture_pr(),
                "APPROVE",
                &json!({"body": "Summary", "threads": [
                    {"path": "file.rs", "subjectType": "FILE", "body": "Whole file"},
                    {"path": "file.rs", "line": 18, "side": "LEFT", "body": "One line"}
                ]}),
                false,
            )
            .await
            .unwrap();
        let requests = server.join().unwrap();
        assert_eq!(
            requests[0].1["variables"],
            json!({"pullRequestId": "pull", "commitOID": "head"})
        );
        assert_eq!(
            requests[2].1["variables"],
            json!({
                "reviewId": "review", "path": "file.rs", "subjectType": "FILE", "body": "Whole file"
            })
        );
        assert_eq!(requests[4].1["variables"]["line"], 18);
        assert_eq!(requests[5].1["variables"]["event"], "APPROVE");
    }
}
