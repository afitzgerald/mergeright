use crate::model::{Account, Assignee, ChangedPaths, Label, PullRequest, now};
use serde_json::{json, Value};
use std::collections::HashMap;
use uuid::Uuid;

pub fn account() -> Account {
    Account {
        id: "demo".into(),
        host: "https://github.com".into(),
        login: "octocat".into(),
        display_name: "The Octocat".into(),
        enabled: true,
        ..Account::default()
    }
}

#[derive(Default)]
struct Fixture {
    number: u32,
    repo: &'static str,
    title: &'static str,
    author: &'static str,
    hours: (f64, f64),
    size: (u32, u32, u32),
    labels: &'static [&'static str],
    assignees: &'static [&'static str],
    reviewers: &'static [&'static str],
    reviews: &'static [(&'static str, &'static str)],
    /// Hours before now for each review.
    review_hours: &'static [f64],
    comments: u32,
    threads: u32,
    decision: &'static str,
    check_status: &'static str,
    state: &'static str,
    base: &'static str,
    head: &'static str,
    draft: bool,
    requested: bool,
    rerequested: bool,
    conflict: bool,
    following: bool,
    bot_settling: bool,
}

fn fixtures() -> Vec<Fixture> {
    vec![
        Fixture {
            number: 102,
            repo: "acme/web",
            title: "Add empty state to the billing history table",
            author: "sam",
            hours: (3.0, 3.0),
            size: (24, 2, 2),
            labels: &["ui"],
            reviewers: &["developers"],
            requested: true,
            ..Fixture::default()
        },
        Fixture {
            number: 107,
            repo: "acme/platform",
            title: "Stop logging full card numbers in the payment webhook",
            author: "ada",
            hours: (2.0, 1.0),
            size: (9, 3, 1),
            labels: &["security"],
            reviewers: &["developers"],
            requested: true,
            ..Fixture::default()
        },
        Fixture {
            number: 110,
            repo: "acme/platform",
            title: "Paginate the audit log API",
            author: "priya",
            hours: (3.0, 2.0),
            size: (130, 22, 6),
            reviews: &[("kenji", "approved")],
            review_hours: &[2.0],
            requested: true,
            ..Fixture::default()
        },
        Fixture {
            number: 105,
            repo: "acme/web",
            title: "Extract the invoice PDF renderer into its own module",
            author: "kenji",
            hours: (60.0, 8.0),
            size: (190, 175, 11),
            reviewers: &["octocat"],
            reviews: &[("dana", "approved")],
            review_hours: &[6.0],
            comments: 4,
            requested: true,
            ..Fixture::default()
        },
        Fixture {
            number: 104,
            repo: "acme/infra",
            title: "Bump aws-sdk from 3.590.0 to 3.601.0",
            author: "dependabot[bot]",
            hours: (14.0, 14.0),
            size: (6, 6, 1),
            labels: &["dependencies"],
            assignees: &["priya"],
            reviewers: &["developers"],
            requested: true,
            ..Fixture::default()
        },
        Fixture {
            number: 108,
            repo: "acme/infra",
            title: "Move the staging database to the new cluster",
            author: "lee",
            hours: (30.0, 20.0),
            size: (64, 20, 4),
            labels: &["on-hold"],
            assignees: &["sam"],
            reviewers: &["developers"],
            requested: true,
            ..Fixture::default()
        },
        Fixture {
            number: 106,
            repo: "acme/web",
            title: "Cache the currency conversion table per request",
            author: "zoe",
            hours: (80.0, 6.0),
            size: (48, 12, 3),
            reviewers: &["octocat"],
            reviews: &[("octocat", "approved")],
            review_hours: &[30.0],
            comments: 3,
            requested: true,
            rerequested: true,
            ..Fixture::default()
        },
        Fixture {
            number: 109,
            repo: "acme/platform",
            title: "Retry webhook deliveries with exponential backoff",
            author: "sam",
            hours: (40.0, 5.0),
            size: (88, 14, 5),
            reviews: &[("priya", "approved"), ("octocat", "dismissed")],
            review_hours: &[30.0, 20.0],
            requested: true,
            rerequested: true,
            ..Fixture::default()
        },
        Fixture {
            number: 101,
            repo: "acme/platform",
            title: "Fix the token refresh race that logs people out mid-session",
            author: "priya",
            hours: (96.0, 30.0),
            size: (64, 23, 7),
            check_status: "failure",
            labels: &["bug", "priority"],
            reviewers: &["octocat"],
            reviews: &[("octocat", "changes_requested")],
            review_hours: &[50.0],
            comments: 9,
            threads: 3,
            requested: true,
            rerequested: true,
            ..Fixture::default()
        },
        Fixture {
            number: 112,
            repo: "acme/web",
            title: "Debounce the search box on the members page",
            author: "kenji",
            hours: (6.0, 0.5),
            size: (21, 8, 2),
            reviewers: &["octocat"],
            reviews: &[("coderabbitai", "commented")],
            review_hours: &[3.0],
            comments: 4,
            requested: true,
            bot_settling: true,
            ..Fixture::default()
        },
        Fixture {
            number: 111,
            repo: "acme/platform",
            title: "Sketch: per-tenant rate limits",
            author: "zoe",
            hours: (20.0, 4.0),
            size: (210, 4, 9),
            draft: true,
            reviewers: &["octocat"],
            requested: true,
            ..Fixture::default()
        },
        Fixture {
            number: 201,
            repo: "acme/platform",
            title: "Introduce the retry budget type",
            author: "octocat",
            hours: (50.0, 5.0),
            size: (120, 14, 5),
            assignees: &["octocat"],
            head: "octocat/retry-budget",
            decision: "approved",
            reviews: &[("dana", "approved"), ("sam", "approved")],
            review_hours: &[6.0, 4.0],
            ..Fixture::default()
        },
        Fixture {
            number: 205,
            repo: "acme/platform",
            title: "Rename the tenant id column",
            author: "octocat",
            hours: (90.0, 20.0),
            size: (55, 55, 12),
            decision: "approved",
            conflict: true,
            reviews: &[("dana", "approved"), ("kenji", "approved")],
            review_hours: &[30.0, 28.0],
            ..Fixture::default()
        },
        Fixture {
            number: 203,
            repo: "acme/web",
            title: "Tighten the CSP so inline scripts stop being allowed",
            author: "octocat",
            hours: (70.0, 26.0),
            size: (30, 9, 3),
            decision: "changes_requested",
            check_status: "failure",
            reviews: &[("dana", "changes_requested")],
            review_hours: &[24.0],
            comments: 6,
            threads: 2,
            ..Fixture::default()
        },
        Fixture {
            number: 206,
            repo: "acme/web",
            title: "Show the plan limits on the upgrade screen",
            author: "octocat",
            hours: (40.0, 3.0),
            size: (88, 21, 5),
            decision: "approved",
            reviews: &[("sam", "approved"), ("dana", "approved")],
            review_hours: &[3.0, 3.0],
            comments: 5,
            threads: 3,
            ..Fixture::default()
        },
        Fixture {
            number: 207,
            repo: "acme/platform",
            title: "Batch the audit log writes",
            author: "octocat",
            hours: (30.0, 9.0),
            size: (70, 30, 4),
            decision: "changes_requested",
            reviews: &[("kim", "changes_requested")],
            review_hours: &[9.0],
            ..Fixture::default()
        },
        Fixture {
            number: 202,
            repo: "acme/platform",
            title: "Apply the retry budget to the sync engine",
            author: "octocat",
            hours: (48.0, 4.0),
            size: (78, 40, 3),
            base: "octocat/retry-budget",
            head: "octocat/retry-budget-apply",
            ..Fixture::default()
        },
        Fixture {
            number: 208,
            repo: "acme/infra",
            title: "Alert on queue depth instead of queue age",
            author: "octocat",
            hours: (52.0, 50.0),
            size: (26, 8, 2),
            reviewers: &["priya"],
            ..Fixture::default()
        },
        Fixture {
            number: 209,
            repo: "acme/web",
            title: "Lazy-load the analytics bundle",
            author: "octocat",
            hours: (6.0, 1.0),
            size: (15, 4, 2),
            decision: "approved",
            check_status: "pending",
            reviews: &[("zoe", "approved"), ("dana", "approved")],
            review_hours: &[1.0, 1.0],
            ..Fixture::default()
        },
        Fixture {
            number: 210,
            repo: "acme/platform",
            title: "Move session cleanup to a background job",
            author: "octocat",
            hours: (30.0, 3.0),
            size: (60, 25, 4),
            decision: "changes_requested",
            reviewers: &["kim"],
            reviews: &[("kim", "changes_requested")],
            review_hours: &[20.0],
            ..Fixture::default()
        },
        Fixture {
            number: 204,
            repo: "octocat/homelab",
            title: "Spike: move the log shipper off Fluentd",
            author: "octocat",
            hours: (8.0, 8.0),
            size: (210, 4, 9),
            draft: true,
            check_status: "none",
            ..Fixture::default()
        },
        Fixture {
            number: 211,
            repo: "acme/platform",
            title: "WIP: move sessions to Redis",
            author: "octocat",
            hours: (26.0, 2.0),
            size: (140, 60, 8),
            draft: true,
            check_status: "failure",
            ..Fixture::default()
        },
        Fixture {
            number: 100,
            repo: "acme/platform",
            title: "Split the billing worker out of the monolith",
            author: "priya",
            hours: (120.0, 4.0),
            size: (940, 210, 27),
            decision: "changes_requested",
            labels: &["infra"],
            reviewers: &["dana", "sam"],
            reviews: &[
                ("dana", "approved"),
                ("kim", "changes_requested"),
                ("octocat", "approved"),
                ("lee", "approved"),
                ("lee", "dismissed"),
                ("robo", "commented"),
            ],
            review_hours: &[40.0, 30.0, 28.0, 26.0, 8.0, 5.0],
            comments: 12,
            threads: 2,
            ..Fixture::default()
        },
        Fixture {
            number: 301,
            repo: "acme/platform",
            title: "Drop support for the v1 webhook payload",
            author: "dana",
            hours: (130.0, 10.0),
            size: (44, 260, 8),
            decision: "approved",
            labels: &["breaking"],
            reviews: &[("octocat", "approved"), ("sam", "approved")],
            review_hours: &[12.0, 10.0],
            comments: 11,
            ..Fixture::default()
        },
        Fixture {
            number: 304,
            repo: "acme/platform",
            title: "Replace the feature flag client",
            author: "kim",
            hours: (300.0, 170.0),
            size: (410, 380, 19),
            decision: "approved",
            reviews: &[("octocat", "approved"), ("dana", "approved")],
            review_hours: &[172.0, 171.0],
            comments: 7,
            ..Fixture::default()
        },
        Fixture {
            number: 302,
            repo: "acme/docs",
            title: "Rewrite the onboarding guide for the new CLI",
            author: "sam",
            hours: (34.0, 12.0),
            size: (300, 288, 16),
            reviews: &[("octocat", "commented")],
            review_hours: &[11.0],
            comments: 3,
            ..Fixture::default()
        },
        Fixture {
            number: 103,
            repo: "acme/platform",
            title: "Rewrite the scheduler to use a monotonic clock",
            author: "dana",
            hours: (220.0, 96.0),
            size: (840, 310, 27),
            check_status: "pending",
            conflict: true,
            labels: &["needs-rebase"],
            reviewers: &["octocat"],
            comments: 2,
            requested: true,
            ..Fixture::default()
        },
        Fixture {
            number: 303,
            repo: "acme/infra",
            title: "Pin the Terraform provider versions",
            author: "kenji",
            hours: (200.0, 100.0),
            size: (12, 12, 2),
            state: "merged",
            decision: "approved",
            reviews: &[("octocat", "approved")],
            review_hours: &[102.0],
            ..Fixture::default()
        },
        Fixture {
            number: 305,
            repo: "acme/web",
            title: "Try SQLite for the local cache",
            author: "lee",
            hours: (150.0, 60.0),
            size: (220, 40, 7),
            state: "closed",
            reviews: &[("octocat", "commented")],
            review_hours: &[70.0],
            comments: 5,
            ..Fixture::default()
        },
        Fixture {
            number: 401,
            repo: "openkit/tokens",
            title: "Add dark-mode tokens",
            author: "mira",
            hours: (2.0, 1.0),
            size: (80, 10, 6),
            check_status: "pending",
            following: true,
            ..Fixture::default()
        },
        Fixture {
            number: 402,
            repo: "openkit/ui",
            title: "Release 4.2.0",
            author: "ren",
            hours: (30.0, 6.0),
            size: (20, 5, 3),
            decision: "approved",
            reviews: &[("mira", "approved")],
            review_hours: &[6.0],
            following: true,
            ..Fixture::default()
        },
        Fixture {
            number: 403,
            repo: "openkit/ui",
            title: "Update dependency typescript to v6",
            author: "renovate[bot]",
            hours: (10.0, 9.0),
            size: (4, 4, 2),
            check_status: "failure",
            labels: &["dependencies"],
            following: true,
            ..Fixture::default()
        },
    ]
}

pub fn pull_requests() -> Vec<PullRequest> {
    let time = now();
    fixtures()
        .into_iter()
        .map(|fixture| {
            let mine = fixture.author == "octocat";
            let created = time - (fixture.hours.0 * 3600.0) as i64;
            let updated = time - (fixture.hours.1 * 3600.0) as i64;
            let protected = matches!(fixture.repo, "acme/platform" | "acme/web" | "acme/infra");
            PullRequest {
                id: format!("demo:{}", fixture.number),
                node_id: format!("demo-node-{}", fixture.number),
                account_id: "demo".into(),
                title: fixture.title.into(),
                url: format!(
                    "https://github.com/{}/pull/{}",
                    fixture.repo, fixture.number
                ),
                owner: fixture.repo.split('/').next().unwrap_or_default().into(),
                repo: fixture.repo.into(),
                author: fixture.author.into(),
                author_display_name: display_name(fixture.author),
                body: body(fixture.number).into(),
                updated_sha: format!("sha{}", fixture.number),
                base_ref: value(fixture.base, "main").into(),
                head_ref: if fixture.head.is_empty() {
                    format!("{}/pr-{}", fixture.author, fixture.number)
                } else {
                    fixture.head.into()
                },
                checks: value(fixture.check_status, "success").into(),
                review_decision: value(fixture.decision, "review_required").into(),
                has_approved_review: has_approved_review(fixture.reviews),
                state: value(fixture.state, "open").into(),
                number: fixture.number,
                additions: fixture.size.0,
                deletions: fixture.size.1,
                changed_files: fixture.size.2,
                unresolved_threads: fixture.threads,
                comment_count: fixture.comments,
                updated,
                created,
                review_requested_at: match fixture.number {
                    109 => time - 20 * 3600,
                    _ if fixture.rerequested => updated,
                    _ => created,
                },
                last_reviewed_sha: if fixture.number == 106 {
                    "previous-head".into()
                } else {
                    String::new()
                },
                reviewer_count: fixture.reviewers.len() as u32,
                review_count: fixture.reviews.len() as u32,
                draft: fixture.draft,
                conflicted: fixture.conflict,
                requested: fixture.requested,
                rerequested: fixture.rerequested,
                mine,
                watched: !mine && !fixture.following,
                assignees: Some(fixture
                    .assignees
                    .iter()
                    .map(|login| Assignee {
                        login: (*login).into(),
                        name: display_name(login),
                        avatar_url: String::new(),
                    })
                    .collect()),
                involved_logins: fixture
                    .assignees
                    .iter()
                    .chain(fixture.reviewers.iter())
                    .map(|login| (*login).into())
                    .collect(),
                followed: fixture.following,
                bot: fixture.author.ends_with("[bot]"),
                bot_settling: fixture.bot_settling,
                awaiting_rereview: fixture.number == 210,
                awaiting_reviewer: (fixture.number == 210).then(|| "kim".into()),
                mergeable: !fixture.conflict
                    && !fixture.draft
                    && !matches!(fixture.number, 203 | 206 | 207 | 210),
                mergeability: match fixture.number {
                    209 => Some(crate::model::Mergeability::Clear),
                    203 | 206 | 207 | 210 => Some(crate::model::Mergeability::Blocked),
                    _ => None,
                },
                viewer_can_bypass: Some(protected),
                can_update: !fixture.following,
                approvals_required: Some(protected),
                requires_resolving_threads: Some(protected),
                labels: fixture
                    .labels
                    .iter()
                    .map(|name| Label {
                        name: (*name).into(),
                        color: label_color(name).into(),
                    })
                    .collect(),
                ..PullRequest::default()
            }
        })
        .map(|mut pr| {
            let paths = crate::github::paths_of(&fixture_files(&pr), &pr);
            pr.changed_paths = Some(ChangedPaths { complete: true, ..paths });
            pr
        })
        .collect()
}

fn has_approved_review(reviews: &[(&str, &str)]) -> bool {
    let mut latest: HashMap<String, &str> = HashMap::new();
    for (login, state) in reviews {
        if !login.ends_with("[bot]") {
            latest.insert(login.to_ascii_lowercase(), *state);
        }
    }
    latest.values().any(|state| *state == "approved")
}

fn value<'a>(provided: &'a str, fallback: &'a str) -> &'a str {
    if provided.is_empty() {
        fallback
    } else {
        provided
    }
}

fn display_name(login: &str) -> String {
    // Capitalize the first letter of every run of letters, the rest lowercased.
    let mut start = true;
    login
        .chars()
        .map(|c| {
            let out: String = if start { c.to_uppercase().collect() } else { c.to_lowercase().collect() };
            start = !c.is_alphabetic();
            out
        })
        .collect()
}

const REVIEW_USERS: &[&str] = &["ada", "dana", "priya", "sam", "zoe"];
const ASSIGNABLE_USERS: &[&str] = &["octocat", "ada", "dana", "priya", "sam", "zoe"];
const REVIEW_TEAM: &str = "developers";

fn demo_has_review_team(pr: &PullRequest) -> bool {
    fixtures()
        .iter()
        .any(|item| item.repo == pr.repo && item.reviewers.contains(&REVIEW_TEAM))
}

fn reviewer_info(login: &str, team: bool) -> Value {
    json!({"login":login, "name":display_name(login), "state":"requested", "isTeam":team})
}

fn assignee_choices(query: &str) -> Vec<Value> {
    let needle = query.trim().trim_start_matches('@').to_ascii_lowercase();
    ASSIGNABLE_USERS
        .iter()
        .copied()
        .filter(|login| {
            needle.is_empty()
                || login.starts_with(&needle)
                || display_name(login).to_ascii_lowercase().starts_with(&needle)
        })
        .map(|login| {
            json!({
                "id": format!("demo-user-{login}"),
                "login": login,
                "name": if login == "octocat" { "The Octocat".to_owned() } else { display_name(login) },
                "avatarUrl": ""
            })
        })
        .collect()
}

pub(crate) fn set_assignee(
    pr: &mut PullRequest,
    conversation: &mut Vec<Value>,
    payload: &Value,
) -> Result<Value, String> {
    let login = payload["login"]
        .as_str()
        .unwrap_or_default()
        .trim()
        .trim_start_matches('@')
        .trim()
        .to_ascii_lowercase();
    if login.is_empty() {
        return Err("Choose a user to assign.".into());
    }
    let assigned = payload["assigned"]
        .as_bool()
        .ok_or("Missing assignee state.")?;
    if !ASSIGNABLE_USERS.contains(&login.as_str()) {
        return Err(format!("Could not assign @{login}."));
    }
    let name = if login == "octocat" {
        "The Octocat".to_owned()
    } else {
        display_name(&login)
    };
    let assignees = pr.assignees.get_or_insert_default();
    let present = assignees
        .iter()
        .any(|assignee| assignee.login.eq_ignore_ascii_case(&login));
    if present != assigned {
        if assigned {
            assignees.push(Assignee {
                login: login.clone(),
                name: name.clone(),
                avatar_url: String::new(),
            });
            if !pr
                .involved_logins
                .iter()
                .any(|item| item.eq_ignore_ascii_case(&login))
            {
                pr.involved_logins.push(login.clone());
            }
        } else {
            assignees
                .retain(|assignee| !assignee.login.eq_ignore_ascii_case(&login));
            if !pr
                .requested_logins
                .iter()
                .any(|item| item.eq_ignore_ascii_case(&login))
            {
                pr.involved_logins
                    .retain(|item| !item.eq_ignore_ascii_case(&login));
            }
        }
        conversation.push(json!({
            "fixtureType": "assigneeEvent",
            "__typename": if assigned { "AssignedEvent" } else { "UnassignedEvent" },
            "actor": { "login": "octocat", "name": "The Octocat" },
            "assignee": { "login": login, "name": name },
            "createdAt": timestamp(now()),
        }));
    }
    Ok(json!(assignees))
}

fn reviewer_choices(pr: &PullRequest, query: &str) -> Vec<Value> {
    let needle = query.trim().to_ascii_lowercase();
    // The user roster by prefix, never a team.
    REVIEW_USERS
        .iter()
        .copied()
        .filter(|login| *login != pr.author && login.starts_with(&needle))
        .map(|login| reviewer_info(login, false))
        .collect()
}

pub(crate) fn request_review(
    pr: &mut PullRequest,
    conversation: &mut Vec<Value>,
    payload: &Value,
) -> Result<Value, String> {
    let handles = |field: &str| {
        payload[field]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(str::to_ascii_lowercase)
    };
    let mut targets = handles("users")
        .map(|login| (login, false))
        .collect::<Vec<_>>();
    let has_team = demo_has_review_team(pr);
    targets.extend(handles("teams").map(|login| (login, true)));
    for login in handles("logins")
        .chain(handles("reviewers"))
        .chain(payload["login"].as_str().map(str::to_ascii_lowercase))
    {
        let team = has_team && login == REVIEW_TEAM;
        targets.push((login, team));
    }
    if targets.is_empty() {
        return Err("Choose at least one reviewer.".into());
    }
    for (login, team) in &targets {
        let valid = if *team {
            has_team && login == REVIEW_TEAM
        } else {
            REVIEW_USERS.contains(&login.as_str()) && !login.eq_ignore_ascii_case(&pr.author)
        };
        if !valid {
            return Err(format!("Could not request a review from {login}."));
        }
    }
    let fixtures = fixtures();
    let mut requested = fixtures
        .iter()
        .find(|item| item.number == pr.number)
        .map(|item| {
            item.reviewers
                .iter()
                .map(|login| login.to_string())
                .collect::<std::collections::HashSet<_>>()
        })
        .unwrap_or_default();
    requested.extend(conversation.iter().filter_map(|event| {
        (event["fixtureType"] == "reviewRequest")
            .then(|| event["reviewer"]["login"].as_str().map(str::to_owned))
            .flatten()
    }));
    for (login, team) in targets {
        if requested.insert(login.clone()) {
            conversation.push(
                json!({"fixtureType":"reviewRequest","reviewer":reviewer_info(&login, team)}),
            );
            pr.reviewer_count += 1;
        }
    }
    Ok(json!(true))
}

fn label_color(label: &str) -> &'static str {
    match label {
        "bug" => "d73a4a",
        "dependencies" => "0366d6",
        "security" => "b60205",
        "priority" => "d93f0b",
        "ui" => "c5def5",
        "infra" => "5319e7",
        "breaking" => "e99695",
        "needs-rebase" => "fbca04",
        "on-hold" => "bfd4f2",
        _ => "ededed",
    }
}

fn body(number: u32) -> &'static str {
    match number {
        101 => r##"## Problem

The refresh call and the request that triggered it both write `credentials`, and nothing orders them. Under a slow network the stale write lands last and the session is thrown away.

## Solution

- A single-flight refresh, so concurrent callers await one refresh rather than racing.
  - Concurrent callers await the same promise.
  - The lock is released before the network call.
- `session_refresh_timeout` raised from 5s to 15s; the old value tripped on mobile.

| Case | Before | After |
|---|---|---|
| Two racing requests | one session dropped | one session kept |
| Refresh fails | session cleared | previous session kept |

![Session timeline](https://github.githubassets.com/images/modules/open_graph/github-logo.png)

<video src="https://devstreaming-cdn.apple.com/videos/streaming/examples/bipbop_4x3/bipbop_4x3_variant.m3u8"></video>

> The integration failure is a pre-existing flake in `session_spec`, filed as #98.

### Test cases

- [x] Two racing requests end with one session.
- [x] A refresh failure leaves the previous session intact.
- [ ] Soak test on staging overnight."##,
        103 => r##"Replaces every `Date()` in the scheduler with a monotonic clock. Wall clock time moves backwards across NTP corrections and daylight saving, which is how a job scheduled for 02:30 ran twice last spring.

Large, but almost all of it is mechanical. The interesting part is `Deadline`.

```mermaid
flowchart LR
    J[Job scheduled] --> D{Deadline passed?}
    D -- monotonic clock --> R[Run once]
    D -- not yet --> W[Wait]
    W --> D
```"##,
        201 | 202 => "Part of the retry budget stack. Merge the base first.",
        204 => "Spike, do not merge. Parking it so the numbers are somewhere findable.",
        207 => "Writes to the audit log go through a buffer flushed every 200 ms instead of one insert per event.",
        210 => "Session cleanup moves out of the request path into a scheduled job.",
        _ => "Straightforward change; see the diff.",
    }
}

pub(crate) fn fixture_files(pr: &PullRequest) -> Vec<Value> {
    if pr.number == 101 {
        let mut files = vec![
            file(
                "app/models/session_refresh.rb",
                "modified",
                34,
                11,
                Some(
                    r##"@@ -12,11 +12,23 @@ class SessionRefresh
   def initialize(store)
     @store = store
-    @refreshing = false
+    @inflight = nil
+    @mutex = Mutex.new
   end

   def call
-    return @store.current unless expired?
-    token = fetch_token
-    @store.current = Session.new(token)
+    return @store.current unless expired?
+
+    task = @mutex.synchronize { @inflight ||= start_refresh }
+    task.value
   end

+  private
+
+  def start_refresh
+    Concurrent::Promise.execute do
+      token = fetch_token
+      @store.current = Session.new(token)
+    ensure
+      @mutex.synchronize { @inflight = nil }
+    end
+  end"##,
                ),
                false,
            ),
            file(
                "spec/session_spec.rb",
                "modified",
                22,
                3,
                Some(
                    r##"@@ -136,6 +136,25 @@ RSpec.describe SessionRefresh do
   end

+  it "keeps one session when two requests race" do
+    session = Session.new("s_8f21")
+    allow(subject).to receive(:fetch_token).and_return(session.token)
+
+    [Thread.new { subject.call }, Thread.new { subject.call }].each(&:join)
+
+    expect(store.current).to eq(session)
+  end
+
 end"##,
                ),
                false,
            ),
            file(
                "config/initializers/session.rb",
                "modified",
                4,
                4,
                Some(
                    r##"@@ -1,8 +1,8 @@
-Rails.application.config.session_refresh_timeout = 5
+Rails.application.config.session_refresh_timeout = 15"##,
                ),
                false,
            ),
            file(
                "docs/sessions.md",
                "modified",
                2,
                1,
                Some(
                    r##"@@ -1,4 +1,5 @@
 # Sessions

-A session is refreshed whenever it expires.
+A session is refreshed when it expires, **once**: concurrent requests
+share the refresh in flight rather than each starting their own."##,
                ),
                false,
            ),
            file("db/schema.rb", "modified", 2, 1, None, false),
            file("docs/sessions.png", "added", 0, 0, None, true),
            file(
                "lib/session_sweeper.rb",
                "removed",
                0,
                3,
                Some(
                    r##"@@ -1,3 +0,0 @@
-class SessionSweeper
-  def call = Session.expired.delete_all
-end"##,
                ),
                false,
            ),
        ];
        let old = (1..=48).map(|n| format!("-    old-gem-{n} (1.0.{n})"));
        let new = (1..=1612).map(|n| format!("+    gem-{n} (2.{}.{n})", n % 10));
        let patch = format!(
            "@@ -1,48 +1,1612 @@\n{}",
            old.chain(new).collect::<Vec<_>>().join("\n")
        );
        files.push(file(
            "Gemfile.lock",
            "modified",
            1612,
            48,
            Some(&patch),
            false,
        ));
        return files;
    }
    let dirs = [
        "Sources/Core",
        "Sources/Sync",
        "Sources/UI",
        "Tests",
        "Config",
    ];
    let names = [
        "Scheduler.swift",
        "Deadline.swift",
        "MonotonicClock.swift",
        "JobQueue.swift",
        "RetryBudget.swift",
        "Settings.swift",
    ];
    let total = pr.changed_files as usize;
    (0..total).map(|i| {
        let prefix = if i >= dirs.len() { format!("{}-", i / dirs.len()) } else { String::new() };
        let path = format!("{}/{}{}", dirs[i % dirs.len()], prefix, names[i % names.len()]);
        file(&path, "modified", (pr.additions / pr.changed_files).max(1), pr.deletions / pr.changed_files,
            Some(r##"@@ -18,7 +18,7 @@ extension Scheduler {
     func fire() {
-        let now = Date()
+        let now = clock.now
         run(dueAt: now)
+        log.debug("fired", metadata: ["at": .string(now.description), "queue": .string(queue.label), "pending": .string(String(pending.count))])
     }"##), false)
    }).collect()
}

pub(crate) fn fixture_file_contents(path: &str, at_head: bool) -> Option<Vec<u8>> {
    let text = match (path, at_head) {
        ("docs/sessions.md", false) =>
            "# Sessions\n\nA session is refreshed whenever it expires.\n\n- Tokens last an hour.\n".into(),
        ("docs/sessions.md", true) =>
            "# Sessions\n\nA session is refreshed when it expires, **once**: concurrent requests share the refresh in flight rather than each starting their own.\n\n- Tokens last an hour.\n".into(),
        ("docs/sessions.png", true) => return Some(include_bytes!("fixtures/sessions.png").to_vec()),
        ("app/models/session_refresh.rb", true) => r#"require "concurrent"

# Refreshes the current session's token when it expires.
#
# Callers share one store; see SessionStore for how it persists.
class SessionRefresh
  # How long before expiry a token counts as expired.
  LEEWAY = 30

  attr_reader :store

  def initialize(store)
    @store = store
    @inflight = nil
    @mutex = Mutex.new
  end

  def call
    return @store.current unless expired?

    task = @mutex.synchronize { @inflight ||= start_refresh }
    task.value
  end

  private

  def start_refresh
    Concurrent::Promise.execute do
      token = fetch_token
      @store.current = Session.new(token)
    ensure
      @mutex.synchronize { @inflight = nil }
    end
  end

  def expired?
    @store.current.nil? || @store.current.expires_at < Time.now + LEEWAY
  end

  def fetch_token
    TokenClient.new.fetch
  end
end
"#.into(),
        ("db/schema.rb", _) => {
            let columns = if at_head {
                "    t.string :refresh_token\n    t.datetime :refreshed_at\n"
            } else {
                "    t.string :token\n"
            };
            format!("ActiveRecord::Schema.define do\n  create_table :sessions do |t|\n{columns}    t.timestamps\n  end\nend\n")
        }
        _ => return None,
    };
    Some(text.into_bytes())
}

fn file(
    path: &str,
    status: &str,
    additions: u32,
    deletions: u32,
    patch: Option<&str>,
    binary: bool,
) -> Value {
    json!({"path":path,"status":status,"additions":additions,"deletions":deletions,"patch":patch,"binary":binary})
}

fn timestamp(epoch: i64) -> Option<String> {
    chrono::DateTime::from_timestamp(epoch, 0).map(|date| date.to_rfc3339())
}

fn commit(pr: &PullRequest, sha: &str, message: &str, seconds_ago: i64) -> Value {
    json!({"sha":sha,"message":message,"author":pr.author,"createdAt":timestamp(pr.updated - seconds_ago)})
}

const REVIEW_BOT_COMMENT: &str = r##"**1 finding.** The mutex is held across the network call.

<details>
<summary>Supported by static analysis</summary>

```ruby
@mutex.synchronize { @inflight ||= start_refresh }
```

`start_refresh` returns immediately, so the lock is only held for the assignment. No change needed.

</details>"##;

/// The raw HTML a summary bot posts.
const SUMMARY_BOT_COMMENT: &str = r##"<!-- This is an auto-generated comment: summarize by coderabbit.ai -->

<a href="https://example.com/change-stack/101?a=1&amp;b=2"><picture><source media="(prefers-color-scheme: dark)" srcset="https://example.com/stack-dark.svg"><img src="https://example.com/stack.svg" alt="Review in Change Stack →" height="32"></picture></a>

<details>
<summary><strong>📝 Walkthrough</strong></summary>
<dl>
<dd>

## Walkthrough

Session refresh is single-flighted, so two requests that race share one refresh.

|Layer / File(s)|Summary|
|:---|:---|
|**Refresh** <br> `session_store.rb`|One in-flight promise per store.|

**Suggested reviewers:** `dana`

<hr>

</dd>
</dl>
</details>

**Merge Risk:** **🔵 Low** · up to `9c1f2ab`

The refresh timeout moves to 15s; confirm the load balancer allows it before merging.

<details>
<summary><strong>Pre-merge checks | <sup><picture><img src="https://example.com/passed.svg" width="14" alt="Passed"></picture></sup> 2</strong></summary>
<dl>
<dd>

| Check name | Status | Explanation |
| :--- | :---: | :--- |
| Title check | ![Passed](https://example.com/passed.svg) | The title names the change. |
| Description Check | ![Passed](https://example.com/passed.svg) | Skipped. |

</dd>
</dl>
</details>

- [ ] <!-- {"checkboxId":"x"} --> <strong title="Keep fixing findings">Autofix</strong> · Keep fixing findings and required CI

---

<sub>Comment `@coderabbitai help` to get the list of available commands.</sub>"##;

fn conversation(pr: &PullRequest, initial_count: u32) -> Vec<Value> {
    if initial_count == 0 {
        return vec![];
    }
    let messages: &[(&str, &str, i64)] = if pr.number == 101 {
        &[
            (
                "dana",
                "Nice — the single-flight bit is the part I was worried about.",
                7200,
            ),
            ("reviewbot", REVIEW_BOT_COMMENT, 3600),
            ("coderabbitai", SUMMARY_BOT_COMMENT, 3000),
            (
                "priya",
                "Pushed a fix for the naming, and rebased on main.",
                0,
            ),
        ]
    } else {
        &[
            ("dana", "Looks reasonable — one question inline.", 7200),
            (&pr.author, "Answered, and pushed a follow-up.", 0),
        ]
    };
    messages.iter().enumerate().map(|(index, (author, body, seconds))| {
        json!({"id":format!("{}-c{index}",pr.id),"author":author,"authorIsBot":matches!(*author, "reviewbot" | "coderabbitai"),
            "body":body,"createdAt":timestamp(pr.updated - seconds)})
    }).collect()
}

pub(crate) fn checks(pr: &PullRequest) -> Vec<Value> {
    let failing = match pr.number {
        101 => "integration",
        203 => "security-scan",
        _ => "test",
    };
    let checks: Vec<(&str, &str, &str)> = match pr.checks.as_str() {
        "none" => vec![],
        "failure" => vec![
            ("build", "success", "CI"),
            ("lint", "success", "CI"),
            (failing, "failure", "CI"),
        ],
        "pending" if pr.number == 209 => vec![
            ("build", "success", "CI"),
            ("lint", "success", "CI"),
            ("types", "success", "CI"),
            ("unit", "success", "CI"),
            ("e2e", "in_progress", "CI"),
            ("bundle-size", "queued", "CI"),
        ],
        "pending" => vec![("build", "success", ""), ("e2e", "pending", "CI")],
        _ => vec![
            ("build", "success", ""),
            ("test", "success", ""),
            ("lint", "success", ""),
        ],
    };
    checks.into_iter().enumerate().map(|(index, (name, state, workflow))| {
        json!({"id": format!("check-{name}"),"name":name,"state":state,"jobId":index+1,"runId":1,"workflow":workflow,
            "actionsJob":true,"startedAt": timestamp(now()),"completedAt": timestamp(now() + 60)})
    }).collect()
}

pub(crate) fn check_report(pr: &PullRequest, check: &Value) -> Value {
    let name = check["name"].as_str().unwrap_or("Check");
    let log = match (pr.number, name) {
        (101, "integration") => {
            r#"Run bundle exec rspec
  bundle exec rspec
  shell: /usr/bin/bash -e {0}
Randomized with seed 51234
........................................................................
......................F.................................................

Failures:

  1) SessionRefresh keeps one session when two requests race
     Failure/Error: expect(store.current).to eq(session)

       expected: #<Session id: "s_8f21">
            got: nil

       (compared using ==)
     # ./spec/session_spec.rb:142:in `block (3 levels) in <top (required)>'

Finished in 48.3 seconds (files took 2.1 seconds to load)
412 examples, 1 failure

Failed examples:

rspec ./spec/session_spec.rb:138 # SessionRefresh keeps one session when two requests race
Error: Process completed with exit code 1."#
        }
        (203, "security-scan") => {
            r#"Run npx csp-lint public/
public/index.html
  31:5  error  Inline <script> is not permitted under the new policy  no-inline-script

✖ 1 problem (1 error, 0 warnings)
Error: Process completed with exit code 1."#
        }
        _ => "No log available.",
    };
    crate::check_log::analyze_log(log, name)
}

pub(crate) fn base_changed_paths(pr: &PullRequest) -> Vec<String> {
    fixture_files(pr)
        .first()
        .and_then(|file| file["path"].as_str())
        .map(str::to_owned)
        .into_iter()
        .collect()
}

fn original_threads(
    pr: &PullRequest,
    count: u32,
    files: &[Value],
    reviews: &[(&str, &str)],
) -> Vec<Value> {
    let paths = files
        .iter()
        .filter(|file| file["patch"].is_string())
        .filter_map(|file| file["path"].as_str())
        .collect::<Vec<_>>();
    if paths.is_empty() {
        return vec![];
    }
    let copy = if pr.number == 206 {
        [
            "**Potential nil dereference.** `limits` can be empty before the plan loads.",
            "**Nitpick:** extract the upgrade copy into the strings file.",
            "**Missing test** for the free plan, which has no limits at all.",
        ]
    } else {
        [
            "Can this ever be called before the store is populated?",
            "Worth asserting this is only fetched once.",
            "That is a long time to hold the request open — deliberate?",
        ]
    };
    let mut open = (0..count as usize)
        .map(|i| {
            let author = if pr.number == 206 {
                "coderabbitai"
            } else if i % 2 == 0 {
                "octocat"
            } else {
                "dana"
            };
            let review_id = reviews
                .iter()
                .position(|&(login, state)| login == author && state == "changes_requested")
                .map(|index| format!("{}-review-{index}", pr.id));
            json!({"id":format!("{}-t{i}",pr.id),"path":paths[i % paths.len()],"side":"RIGHT",
            "line":(i != 2).then_some(24+i*13),"resolved":false,"outdated":i==2,
            "comments":[{"id":format!("{}-tc{i}",pr.id),"author":author,"authorName":display_name(author),"body":copy[i%3],
                "createdAt":timestamp(pr.updated-5400),"reviewId":review_id,
                "diffHunk":(i==2).then_some("@@ -48,3 +48,4 @@\n let timeout = 30\n+let retries = 5")}]})
        })
        .collect::<Vec<_>>();
    if pr.number == 101 {
        for (i, (path, line)) in [
            (paths[0], Some(24)),
            (paths[0], Some(30)),
            ("db/schema.rb", None),
        ]
        .into_iter()
        .enumerate()
        {
            open.push(json!({"id":format!("{}-r{i}",pr.id),"path":path,"line":line,"side":"RIGHT","resolved":true,"outdated":line.is_none(),
                "comments":[{"id":format!("{}-rc{i}",pr.id),"author":"dana","authorName":display_name("dana"),
                    "body":"Fixed in the next commit.","createdAt":timestamp(pr.updated-7200)}]}));
        }
    }
    open
}

pub fn detail(pr: &PullRequest, comments: &[Value]) -> Value {
    let fixture = fixtures()
        .into_iter()
        .find(|item| item.number == pr.number)
        .unwrap_or_default();
    let mut discussion = conversation(pr, fixture.comments);
    discussion.extend(
        comments
            .iter()
            .filter(|item| item["fixtureType"].is_null())
            .cloned(),
    );
    let files = fixture_files(pr);
    let mut threads = original_threads(pr, fixture.threads, &files, fixture.reviews);
    threads.extend(
        comments
            .iter()
            .filter(|item| item["fixtureType"] == "thread")
            .cloned(),
    );
    for event in comments {
        let Some(id) = event["threadId"].as_str() else {
            continue;
        };
        if let Some(thread) = threads.iter_mut().find(|thread| thread["id"] == id) {
            match event["fixtureType"].as_str() {
                Some("resolution") => thread["resolved"] = event["resolved"].clone(),
                Some("reply") => {
                    if let Some(replies) = thread["comments"].as_array_mut() {
                        replies.push(event.clone());
                    }
                }
                _ => {}
            }
        }
    }
    let commits = if pr.number == 101 {
        vec![
            commit(pr, "9c1f2ab3", "Single-flight the session refresh", 9000),
            commit(pr, "3ad7710e", "Raise the refresh timeout to 15s", 8940),
            commit(pr, &pr.updated_sha, "Rename the promise to @inflight", 1800),
        ]
    } else {
        vec![commit(pr, &pr.updated_sha, &pr.title, 0)]
    };
    let mut reviewers = fixture
        .reviewers
        .iter()
        .map(|login| reviewer_info(login, *login == REVIEW_TEAM))
        .collect::<Vec<_>>();
    reviewers.extend(comments.iter().filter_map(|event| {
        (event["fixtureType"] == "reviewRequest").then(|| event["reviewer"].clone())
    }));
    let reviews = fixture.reviews.iter().enumerate().map(|(index, (login, state))| {
        let body = match (pr.number, *state) {
            (101, "changes_requested") => "Refresh has to hold the lock until the new token is stored, or two requests can still race.",
            (203, "changes_requested") => "The nonce has to be per request, not per deploy — otherwise it is guessable.",
            (207, "changes_requested") => "Batching is fine, but flush on shutdown or we lose the tail.",
            (210, "changes_requested") => "Needs a lock so two workers don't both sweep.",
            _ => "",
        };
        let body = if pr.number == 112 && *login == "coderabbitai" { "Actionable comments posted: 3" } else { body };
        json!({"id":format!("{}-review-{index}",pr.id),"author":login,"authorName":display_name(login),"authorIsBot":*login == "coderabbitai","state":state,"body":body,
            "createdAt":timestamp(fixture.review_hours.get(index)
                .map_or(pr.updated-(index as i64+1)*1800, |hours| now() - (hours * 3600.0) as i64))})
    }).collect::<Vec<_>>();
    let mut timeline = fixture
        .labels
        .iter()
        .take(2)
        .enumerate()
        .map(|(index, name)| {
            let label = Label {
                name: (*name).into(),
                color: label_color(name).into(),
            };
            json!({
                "__typename": if index == 0 { "LabeledEvent" } else { "UnlabeledEvent" },
                "actor":{"login":"octocat","name":"Octocat"},"label":label,
                "createdAt":timestamp(pr.updated-6000+index as i64*600)
            })
        })
        .collect::<Vec<_>>();
    if !pr.draft {
        timeline.push(json!({"__typename":"ReadyForReviewEvent","actor":{"login":pr.author,"name":pr.author_display_name},
            "createdAt":timestamp(pr.updated-7200)}));
    }
    timeline.extend(
        comments
            .iter()
            .filter(|item| matches!(item["fixtureType"].as_str(), Some("labelEvent" | "assigneeEvent")))
            .cloned(),
    );
    let team_approval = match pr.number {
        // Derived from the ruleset (developers 2, code-owners 1); a tie in what
        // is left goes to the alphabetically first team.
        101 | 102 | 103 | 104 | 107 | 108 | 112 => {
            Some(json!({"team":"developers","approvals":0,"required":2}))
        }
        105 | 106 => Some(json!({"team":"developers","approvals":1,"required":2})),
        100 | 304 => Some(json!({"team":"developers","approvals":2,"required":2})),
        109 | 110 => Some(json!({"team":"code-owners","approvals":0,"required":1})),
        301 => Some(json!({"team":"code-owners","approvals":1,"required":1})),
        _ => None,
    };
    let security_alerts = if pr.number == 104 {
        let repo_url = pr.url.rsplitn(3, '/').nth(2).unwrap_or_default();
        json!([{"severity":"high","package":"aws-sdk","url":format!("{repo_url}/security/dependabot/42")}])
    } else {
        json!([])
    };
    json!({
        "body": pr.body, "state":pr.state, "draft":pr.draft, "canUpdate":pr.can_update,
        "baseRef":pr.base_ref, "headRef":pr.head_ref, "additions":pr.additions, "deletions":pr.deletions,
        "reviewDecision":pr.review_decision, "mergeable":pr.mergeable, "labels":pr.labels, "assignees":pr.assignees,
        "comments": discussion,"reviews":reviews,"reviewers":reviewers,"commits":commits,
        "files":files,"checks":checks(pr),"threads":threads,"timeline":timeline,"teamApproval":team_approval,"securityAlerts":security_alerts,"mergeMethods":["merge","squash","rebase"],
    })
}

pub fn linear_issue() -> Value {
    serde_json::from_str(include_str!("demo-linear.json")).expect("valid demo issue")
}

pub fn linear_action(issue: &mut Value, name: &str, payload: &Value) -> Result<Value, String> {
    if payload["ticketId"] != issue["id"] {
        return Err("Choose the linked issue.".into());
    }
    let mut next = issue.clone();
    let choices = &issue["teamChoices"];
    let option = |kind: &str, id: &Value| -> Result<Value, String> {
        choices[kind]["nodes"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|item| item["id"] == *id)
            .cloned()
            .ok_or_else(|| format!("Unknown {kind} option."))
    };
    let mut history = json!({"id":Uuid::new_v4().to_string(),"createdAt":timestamp(now()),"actor":{"name":"Octocat"}});
    match name {
        "update" => {
            let input = payload["input"]
                .as_object()
                .ok_or("Choose a field to update.")?;
            for (field, value) in input {
                match field.as_str() {
                    "stateId" => {
                        next["state"] = option("states", value)?;
                        history["toState"] = next["state"].clone();
                    }
                    "assigneeId" => {
                        next["assignee"] = if value.is_null() {
                            Value::Null
                        } else {
                            option("members", value)?
                        };
                        history["fromAssignee"] = issue["assignee"].clone();
                        history["toAssignee"] = next["assignee"].clone();
                    }
                    "dueDate" => {
                        next[field] = value.clone();
                        history["fromDueDate"] = issue[field].clone();
                        history["toDueDate"] = value.clone();
                    }
                    "priority" => {
                        let index = value
                            .as_u64()
                            .filter(|v| *v <= 4)
                            .ok_or("Invalid priority.")?
                            as usize;
                        next[field] = value.clone();
                        next["priorityLabel"] =
                            json!(["No priority", "Urgent", "High", "Medium", "Low"][index]);
                        history["fromPriority"] = issue[field].clone();
                        history["toPriority"] = value.clone();
                    }
                    "addedLabelIds" | "removedLabelIds" | "addedReleaseIds"
                    | "removedReleaseIds" => {
                        let group = if field.contains("Label") {
                            "labels"
                        } else {
                            "releases"
                        };
                        let add = field.starts_with("added");
                        let current = next[group]["nodes"]
                            .as_array_mut()
                            .ok_or("Invalid demo issue.")?;
                        let mut changed = Vec::new();
                        for id in value.as_array().ok_or("Expected issue field choices.")? {
                            if add {
                                if current.iter().any(|v| v["id"] == *id) {
                                    continue;
                                }
                                let mut item = option(group, id)?;
                                if let Some(parent) = item["parent"]["id"].as_str() {
                                    item["parent"] = option("labels", &json!(parent))?;
                                }
                                changed.push(item.clone());
                                current.push(item);
                            } else if let Some(index) = current.iter().position(|v| v["id"] == *id)
                            {
                                changed.push(current.remove(index));
                            }
                        }
                        if group == "labels" {
                            history[if add { "addedLabels" } else { "removedLabels" }] =
                                json!(changed);
                        }
                    }
                    _ => return Err(format!("Unsupported issue field: {field}")),
                }
            }
            next["history"]["nodes"]
                .as_array_mut()
                .unwrap()
                .push(history);
        }
        "subscribe" | "unsubscribe" => {
            let user = payload["userId"].as_str().ok_or("Choose a subscriber.")?;
            let people = next["subscribers"]["nodes"].as_array_mut().unwrap();
            if name == "unsubscribe" {
                people.retain(|p| p["id"] != user);
            } else if !people.iter().any(|p| p["id"] == user) {
                people.push(option("members", &json!(user))?);
            }
        }
        "comment" => {
            let body = payload["body"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .ok_or("Enter a comment.")?;
            let id = payload["commentId"]
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| Uuid::new_v4().to_string());
            let rows = next["comments"]["nodes"].as_array_mut().unwrap();
            if let Some(comment) = rows.iter().find(|comment| comment["id"] == id) {
                return if comment["body"] == body && comment["parentId"] == payload["parentId"] {
                    Ok(json!({"success":true}))
                } else {
                    Err("This Linear comment ID is already in use.".into())
                };
            }
            if let Some(parent) = payload["parentId"].as_str() {
                if !rows.iter().any(|r| r["id"] == parent) {
                    return Err("Comment unavailable.".into());
                }
            }
            rows.push(json!({"id":id,"body":body,"parentId":payload["parentId"],"createdAt":timestamp(now()),"user":{"name":"Octocat"}}));
        }
        _ => return Err(format!("Unsupported Linear action: {name}")),
    }
    *issue = next;
    Ok(json!({"success":true}))
}

pub fn label_catalog(prs: &[PullRequest]) -> HashMap<String, Vec<Label>> {
    let mut catalog = HashMap::new();
    for pr in prs {
        let labels = catalog.entry(pr.repo.clone()).or_insert_with(|| {
            vec![Label {
                name: "enhancement".into(),
                color: "84B6EB".into(),
            }]
        });
        for label in &pr.labels {
            if !labels.contains(label) {
                labels.push(label.clone());
            }
        }
    }
    catalog
}

pub fn label_action(
    pr: &mut PullRequest,
    repository: &mut Vec<Label>,
    events: &mut Vec<Value>,
    kind: &str,
    payload: &Value,
) -> Result<Value, String> {
    let label_id = |label: &Label| label.name.to_lowercase();
    let change = match kind {
        "createAndApplyLabel" => {
            let name = payload["name"].as_str().unwrap_or("").trim();
            if name.is_empty() {
                return Err("Enter a label name.".into());
            }
            let label = if let Some(existing) = repository
                .iter()
                .find(|label| label_id(label) == name.to_lowercase())
            {
                if !pr.labels.contains(existing) {
                    return Err("That label already exists. Select it to apply it.".into());
                }
                existing.clone()
            } else {
                let label = Label {
                    name: name.into(),
                    color: "ededed".into(),
                };
                repository.push(label.clone());
                label
            };
            Some((label, true))
        }
        "setLabel" => {
            let id = payload["labelId"].as_str().ok_or("Choose a label.")?;
            let applied = payload["applied"]
                .as_bool()
                .ok_or("Choose a label state.")?;
            let label = repository
                .iter()
                .find(|label| label_id(label) == id)
                .ok_or("Label unavailable.")?;
            Some((label.clone(), applied))
        }
        "labelChoices" => None,
        _ => return Err("Unknown label action.".into()),
    };
    if let Some((label, applied)) = change {
        if pr.labels.contains(&label) != applied {
            pr.labels.retain(|current| current != &label);
            if applied {
                pr.labels.push(label.clone());
            }
            events.push(json!({"fixtureType":"labelEvent", "__typename":if applied {"LabeledEvent"} else {"UnlabeledEvent"},
                "actor":{"login":"octocat", "name":"The Octocat"}, "label":label,"createdAt":timestamp(now())}));
        }
    }
    Ok(repository
        .iter()
        .map(|label| {
            json!({"id":label_id(label),"name":label.name,"color":label.color,
        "applied":pr.labels.contains(label)})
        })
        .collect())
}

pub fn write(
    pr: &mut PullRequest,
    conversation: &mut Vec<Value>,
    kind: &str,
    payload: &Value,
) -> Value {
    let body = payload["body"].as_str().unwrap_or_default();
    match kind {
        "review" | "approve" | "requestChanges" => {
            let event = payload["event"].as_str().unwrap_or(kind);
            if matches!(
                event,
                "APPROVE" | "approve" | "REQUEST_CHANGES" | "requestChanges"
            ) {
                pr.finish_review(matches!(event, "APPROVE" | "approve"));
            }
        }
        "close" => pr.state = "closed".into(),
        "merge" => pr.state = "merged".into(),
        "draft" | "setDraft" => {
            pr.draft = payload["draft"]
                .as_bool()
                .or_else(|| payload["isDraft"].as_bool())
                .unwrap_or(!pr.draft)
        }
        "ready" => pr.draft = false,
        "resolve" | "resolveThread" | "unresolve" | "unresolveThread" => {
            let resolved = matches!(kind, "resolve" | "resolveThread");
            pr.unresolved_threads = if resolved {
                pr.unresolved_threads.saturating_sub(1)
            } else {
                pr.unresolved_threads + 1
            };
            conversation.push(json!({"fixtureType":"resolution","threadId":payload["threadId"],"resolved":resolved}));
        }
        "reply" => {
            conversation.push(json!({"fixtureType":"reply","threadId":payload["threadId"], "id":Uuid::new_v4().to_string(),
                "author":"octocat","body":body,"createdAt":chrono::Utc::now().to_rfc3339()}));
            return json!(true);
        }
        "checkLog" => return check_report(pr, payload),
        "fileContents" => {
            return json!({"text":"export async function refresh() {\n  return request();\n}\n"})
        }
        "searchReviewers" => {
            return json!(reviewer_choices(
                pr,
                payload["query"].as_str().unwrap_or_default()
            ))
        }
        "searchAssignees" => {
            return json!(assignee_choices(
                payload["query"].as_str().unwrap_or_default()
            ))
        }
        "searchUsers" => {
            let needle = payload["query"].as_str().unwrap_or_default().to_ascii_lowercase();
            return json!(REVIEW_USERS
                .iter()
                .filter(|login| login.starts_with(&needle))
                .map(|login| json!({"login":login,"name":display_name(login)}))
                .collect::<Vec<_>>());
        }
        "reviewChanges" => return json!(fixture_files(pr).into_iter().take(2).collect::<Vec<_>>()),
        "commitFiles" => {
            let mut files = fixture_files(pr);
            if files.is_empty() {
                return json!([]);
            }
            // The demo picks one file from the PR by the sum of the SHA's bytes.
            let sha = payload["sha"].as_str().unwrap_or_default();
            let seed = sha.bytes().map(usize::from).fold(0, usize::wrapping_add);
            let index = seed % files.len();
            return json!([files.swap_remove(index)]);
        }
        "basePaths" => return json!(base_changed_paths(pr)),
        "rerun" => pr.checks = "pending".into(),
        _ => {}
    }
    let inline = if kind == "inlineComment" {
        vec![payload.clone()]
    } else if kind == "review" {
        payload["comments"].as_array().cloned().unwrap_or_default()
    } else {
        vec![]
    };
    for item in inline {
        let id = Uuid::new_v4().to_string();
        conversation.push(json!({"fixtureType":"thread","id":id,"path":item["path"],"line":item["line"],"side":item["side"],"startLine":item["startLine"],
            "subjectType":item["subjectType"],"resolved":false,
            "comments":[{"id":id,"author":"octocat","body":item["body"],"createdAt":chrono::Utc::now().to_rfc3339()}]}));
        pr.unresolved_threads += 1;
    }
    if kind == "inlineComment" {
        return json!(true);
    }
    if !body.trim().is_empty() {
        conversation.push(json!({
            "id":Uuid::new_v4().to_string(),"author":"octocat","body":body,
            "createdAt":chrono::Utc::now().to_rfc3339()
        }));
        pr.comment_count += 1;
    }
    pr.updated = now();
    json!(true)
}
/// The demo runs no fetch, so it reports this budget (limit 5000, 4837 left, reset in
/// 40 minutes) for Settings to show a rate-limit bar.
pub(crate) fn fetches() -> HashMap<String, crate::engine::FetchStatus> {
    let budget = crate::github::RateLimit { limit: 5000, remaining: 4837, cost: 1, reset_at: now() + 2400 };
    HashMap::from([(account().id, crate::engine::FetchStatus::with_budget(budget))])
}
