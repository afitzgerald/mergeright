use super::{
    fetch_checks, json_request, next_page, positive_id, repository, required, GitHub,
    REVISION_CHANGED,
};
use crate::model::{Account, PullRequest};
use reqwest::{Method, StatusCode};
use serde_json::{json, Value};
use url::Url;

const PAGE_SIZE: usize = 100;
const PAGE_LIMIT: usize = 10;

pub(crate) async fn check_diagnostics(
    account: &Account,
    token: &str,
    pr: &PullRequest,
    payload: &Value,
) -> Result<Value, String> {
    let check_id = required(payload, "checkId")?;
    let check = selected_check(account, token, pr, check_id).await?;
    let github = GitHub::for_account(account, token)?;
    let (owner, repo) = repository(pr)?;
    let (annotations, rerun) = tokio::join!(
        fetch_annotations(&github, owner, repo, &check),
        verified_job(&github, owner, repo, pr, &check),
    );
    Ok(json!({
        "headSha": pr.updated_sha,
        "checkId": check_id,
        "annotations": annotations.rows,
        "annotationError": annotations.error,
        "annotationsTruncated": annotations.truncated,
        "canRerun": matches!(&rerun, Ok(Some(_))),
        "rerunError": rerun.err(),
        "providerUrl": provider_url(&check),
    }))
}

pub(crate) async fn rerun_verified_job(
    account: &Account,
    token: &str,
    pr: &PullRequest,
    payload: &Value,
) -> Result<Value, String> {
    let check_id = required(payload, "checkId")?;
    let check = selected_check(account, token, pr, check_id).await?;
    let github = GitHub::for_account(account, token)?;
    let (owner, repo) = repository(pr)?;
    let job = verified_job(&github, owner, repo, pr, &check)
        .await?
        .ok_or("Only verified GitHub Actions jobs can be re-run here.")?;
    let url = github.endpoint(&["repos", owner, repo, "actions", "jobs", &job, "rerun"])?;
    let reply = json_request(
        &github.scope,
        "github.rerun_verified_job",
        github.request(Method::POST, url)?,
        false,
    )
    .await
    .map_err(|error| error.message)?;
    if reply.status == StatusCode::CREATED {
        return Ok(json!({"rerunRequested": true}));
    }
    reply.checked(token).map_err(|error| error.message)?;
    Err("GitHub did not confirm the job re-run request.".into())
}

async fn selected_check(
    account: &Account,
    token: &str,
    pr: &PullRequest,
    check_id: &str,
) -> Result<Value, String> {
    let checks = fetch_checks(account, token, pr)
        .await
        .map_err(|error| error.message)?;
    if !checks.head_matches {
        return Err(REVISION_CHANGED.into());
    }
    checks
        .runs
        .into_iter()
        .find(|check| check["id"] == check_id)
        .ok_or_else(|| {
            "GitHub no longer lists this check on the selected pull request head.".into()
        })
}

fn provider_url(check: &Value) -> Option<&str> {
    let link = check["url"].as_str()?;
    let url = Url::parse(link).ok()?;
    (url.scheme() == "https"
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none())
    .then_some(link)
}

#[derive(Default)]
struct Annotations {
    rows: Vec<Value>,
    error: Option<String>,
    truncated: bool,
}

async fn fetch_annotations(
    github: &GitHub<'_>,
    owner: &str,
    repo: &str,
    check: &Value,
) -> Annotations {
    let mut annotations = Annotations::default();
    if let Err(error) = read_annotation_pages(github, owner, repo, check, &mut annotations).await {
        annotations.error = Some(error);
    }
    annotations
}

async fn read_annotation_pages(
    github: &GitHub<'_>,
    owner: &str,
    repo: &str,
    check: &Value,
    annotations: &mut Annotations,
) -> Result<(), String> {
    let id = positive_id(check, "databaseId")
        .map_err(|_| "GitHub did not provide a check run ID for annotations.".to_owned())?;
    let endpoint = github.endpoint(&["repos", owner, repo, "check-runs", &id, "annotations"])?;
    let per_page = PAGE_SIZE.to_string();
    for page in 1..=PAGE_LIMIT {
        // Follow the continuation signal while keeping every request on the selected check.
        let mut url = endpoint.clone();
        url.query_pairs_mut()
            .append_pair("per_page", &per_page)
            .append_pair("page", &page.to_string());
        let reply = json_request(
            &github.scope,
            "github.check_annotations",
            github.request(Method::GET, url.clone())?,
            true,
        )
        .await
        .map_err(|error| error.message)?;
        let more = annotation_next_page(reply.header("link"), &url, page + 1);
        let data = reply.checked(github.token).map_err(|error| error.message)?;
        let rows = data
            .as_array()
            .ok_or("GitHub returned an invalid annotation list.")?;
        annotations.truncated |= rows.len() > PAGE_SIZE;
        for row in rows.iter().take(PAGE_SIZE) {
            match annotation(row) {
                Some(row) => annotations.rows.push(row),
                None => annotations.error = Some("GitHub returned an invalid annotation.".into()),
            }
        }
        if !more? {
            return Ok(());
        }
    }
    annotations.truncated = true;
    Ok(())
}

fn annotation_next_page(link: Option<&str>, url: &Url, expected: usize) -> Result<bool, String> {
    let Some(link) = link.filter(|value| value.contains("rel=\"next\"")) else {
        return Ok(false);
    };
    if next_page(link, url).is_some_and(|next| {
        next.query_pairs()
            .any(|(key, value)| key == "page" && value.parse::<usize>() == Ok(expected))
    }) {
        return Ok(true);
    }
    Err("GitHub returned an invalid annotation continuation.".into())
}

fn annotation(row: &Value) -> Option<Value> {
    let path = required(row, "path").ok()?;
    let start = row["start_line"].as_u64()?;
    let end = row["end_line"].as_u64()?;
    let level = required(row, "annotation_level").ok()?;
    let message = row["message"].as_str()?;
    (start > 0 && start <= end).then(|| {
        json!({
            "path": path, "startLine": start, "endLine": end, "level": level, "message": message,
        })
    })
}

async fn verified_job(
    github: &GitHub<'_>,
    owner: &str,
    repo: &str,
    pr: &PullRequest,
    check: &Value,
) -> Result<Option<String>, String> {
    if check["producer"] != "github-actions" {
        return Ok(None);
    }
    let check_id = positive_id(check, "databaseId")?;
    let run_id = positive_id(check, "runId")?;
    let job_id = positive_id(check, "jobId")?;
    let check_path = ["repos", owner, repo, "check-runs", &check_id];
    let job_path = ["repos", owner, repo, "actions", "jobs", &job_id];
    let check_url = github.endpoint(&check_path)?;
    let (check_run, job) = tokio::try_join!(github.get(&check_path), github.get(&job_path))?;
    if check_run["app"]["slug"] != "github-actions"
        || positive_id(&check_run, "id").as_deref() != Ok(check_id.as_str())
        || check_run["head_sha"] != pr.updated_sha
        || check_run["status"] != "completed"
    {
        return Err("GitHub did not verify a completed Actions check on this revision.".into());
    }
    if positive_id(&job, "id").as_deref() != Ok(job_id.as_str())
        || positive_id(&job, "run_id").as_deref() != Ok(run_id.as_str())
        || job["head_sha"] != pr.updated_sha
        || job["status"] != "completed"
        || !job_links_check(&job, &check_url)
    {
        return Err("GitHub did not verify the Actions job for this check and revision.".into());
    }
    let attempt = positive_id(&job, "run_attempt")
        .map_err(|_| "GitHub did not identify the Actions job’s run attempt.")?;

    // Read the live head, viewer role and latest attempt after resolving the specific job ID.
    let run_path = ["repos", owner, repo, "actions", "runs", &run_id];
    let (scope, run) = tokio::try_join!(
        github.graphql(
            include_str!("../provider_queries/checkRerunScope.graphql"),
            json!({"id": pr.node_id}),
        ),
        github.get(&run_path),
    )?;
    let node = &scope["node"];
    if node["headRefOid"] != pr.updated_sha {
        return Err(REVISION_CHANGED.into());
    }
    let repository = format!("{owner}/{repo}");
    if !matches_repository(&node["repository"]["nameWithOwner"], &repository)
        || !matches!(
            node["repository"]["viewerPermission"].as_str(),
            Some("ADMIN" | "MAINTAIN" | "WRITE")
        )
    {
        return Err("Re-running an Actions job requires write access to this repository.".into());
    }
    verify_latest_run(&run, &run_id, &attempt, &pr.updated_sha, &repository)?;
    Ok(Some(job_id))
}

fn matches_repository(value: &Value, repository: &str) -> bool {
    value
        .as_str()
        .is_some_and(|name| name.eq_ignore_ascii_case(repository))
}

fn job_links_check(job: &Value, expected: &Url) -> bool {
    job["check_run_url"]
        .as_str()
        .and_then(|link| Url::parse(link).ok())
        .is_some_and(|url| {
            url.origin() == expected.origin()
                && url.path().eq_ignore_ascii_case(expected.path())
                && url.query().is_none()
                && url.fragment().is_none()
                && url.username().is_empty()
                && url.password().is_none()
        })
}

fn verify_latest_run(
    run: &Value,
    id: &str,
    attempt: &str,
    head: &str,
    repository: &str,
) -> Result<(), String> {
    if positive_id(run, "id").as_deref() != Ok(id)
        || run["head_sha"] != head
        || !matches_repository(&run["repository"]["full_name"], repository)
    {
        return Err(
            "GitHub did not verify the workflow run for this repository and revision.".into(),
        );
    }
    if positive_id(run, "run_attempt").as_deref() != Ok(attempt) || run["status"] != "completed" {
        return Err(
            "This check is not from the latest completed attempt. Refresh the checks.".into(),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn annotation_retains_exact_path_and_inclusive_range() {
        let mut row = json!({
            "path": "source files/é/index.ts", "start_line": 3, "end_line": 5,
            "annotation_level": "failure", "message": "Line one\nLine two",
        });
        assert_eq!(
            annotation(&row),
            Some(json!({
                "path": "source files/é/index.ts", "startLine": 3, "endLine": 5,
                "level": "failure", "message": "Line one\nLine two",
            })),
        );
        row["end_line"] = json!(2);
        assert!(annotation(&row).is_none());
    }

    #[test]
    fn continuation_is_forward_and_keeps_requests_on_the_check() {
        let url = Url::parse("https://api.github.com/repos/a/b/check-runs/7/annotations").unwrap();
        let next = r#"<https://api.github.com/repositories/1/check-runs/7/annotations?per_page=100&page=2>; rel="next""#;
        assert_eq!(annotation_next_page(Some(next), &url, 2), Ok(true));
        assert_eq!(annotation_next_page(None, &url, 2), Ok(false));
        assert!(annotation_next_page(Some(next), &url, 3).is_err());
        let external = next.replace("api.github.com", "elsewhere.example");
        assert!(annotation_next_page(Some(&external), &url, 2).is_err());
    }

    #[tokio::test]
    #[ignore = "binds a local HTTP fixture server"]
    async fn annotations_keep_earlier_pages_when_a_later_page_fails() {
        let (github, server) = super::super::tests::replay_routed(vec![
            (
                "page=1 ",
                (
                    200,
                    "Link: <?per_page=100&page=2>; rel=\"next\"\r\n",
                    json!([{
                        "path": "src/index.ts", "start_line": 3, "end_line": 5,
                        "annotation_level": "warning", "message": "Check this range",
                    }])
                    .to_string(),
                ),
            ),
            (
                "page=2 ",
                (403, "", json!({"message": "Access denied"}).to_string()),
            ),
        ]);
        let annotations =
            fetch_annotations(&github, "a", "b", &json!({"databaseId": "1234"})).await;
        assert_eq!(annotations.rows.len(), 1);
        assert_eq!(annotations.rows[0]["path"], "src/index.ts");
        assert_eq!(annotations.error.as_deref(), Some("Access denied"));
        assert!(!annotations.truncated);
        assert_eq!(server.join().unwrap().len(), 2);
    }

    #[test]
    fn job_check_link_must_match_api_origin_repository_and_id() {
        let expected = Url::parse("https://api.github.com/repos/Owner/Repo/check-runs/7").unwrap();
        assert!(job_links_check(
            &json!({"check_run_url": "https://api.github.com/repos/owner/repo/check-runs/7"}),
            &expected,
        ));
        for link in [
            "https://example.org/repos/Owner/Repo/check-runs/7",
            "https://api.github.com/repos/other/Repo/check-runs/7",
            "https://api.github.com/repos/Owner/Repo/check-runs/8",
        ] {
            assert!(!job_links_check(&json!({"check_run_url": link}), &expected));
        }
    }

    #[test]
    fn old_attempt_moved_head_and_active_run_cannot_rerun() {
        let mut run = json!({
            "id": 5, "head_sha": "head", "run_attempt": 2, "status": "completed",
            "repository": {"full_name": "Owner/Repo"},
        });
        assert!(verify_latest_run(&run, "5", "2", "head", "owner/repo").is_ok());
        assert!(verify_latest_run(&run, "5", "1", "head", "owner/repo").is_err());
        assert!(verify_latest_run(&run, "5", "2", "new-head", "owner/repo").is_err());
        assert!(verify_latest_run(&run, "5", "2", "head", "other/repo").is_err());
        run["status"] = json!("in_progress");
        assert!(verify_latest_run(&run, "5", "2", "head", "owner/repo").is_err());
    }
}
