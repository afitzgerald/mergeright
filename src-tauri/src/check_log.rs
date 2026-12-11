use regex::Regex;
use serde_json::{json, Value};
use std::sync::LazyLock;

fn patterns<const N: usize>(sources: [&str; N]) -> [Regex; N] {
    sources.map(|source| Regex::new(source).expect("invalid check log pattern"))
}

static CLEANUP: LazyLock<[Regex; 4]> = LazyLock::new(|| {
    patterns([
        r"\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)",
        r"\x1B\[[0-9;?]*[ -/]*[@-~]",
        r"\x1B[@-Z\\-_]",
        r"(?m)^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z ?",
    ])
});

static RULES: LazyLock<[(&str, Regex); 7]> = LazyLock::new(|| {
    [
        ("testFailure", r"^\s*[✕✗×❌●]\s+\S|^\s*FAIL\s+\S|Tests:\s+\d+\s+failed|^FAILED\s+\S+::|= FAILURES =|--- FAIL:|^\s*test .+ \.\.\. FAILED|^failures:$|^\s*Failures:\s*$|^rspec \./|error: -\[\w+ \w+\]|Tests run:.*Failures: [1-9]|^\s*\d+ failing\b|\d+ examples?, [1-9]\d* failures?"),
        ("typeError", r"\bTS\d{4}:|error: Incompatible types|^\S+:\d+: error: .*\[[a-z-]+\]$|Cannot assign to|Found 1 error in|Found \d+ errors in \d+ files"),
        ("compileError", r"error\[E0|undefined reference|SyntaxError|Module not found|The following build commands failed|^\s*error: |^\S+:\d+:\d+: error:|cannot find |fatal error:"),
        ("lintError", r"✖ |\d+ problems? \(\d+ errors?|^[CWFE]: \d+:\d+|offenses detected|^\s*(warning|error): .*--> |^\S+:\d+:\d+: .* \(golint\)|golangci-lint|Prettier check failed"),
        ("dependency", r"npm ERR!|[Cc]ould not resolve dependency|Bundler could not find|ERESOLVE|no matching version found for|failed to select a version"),
        ("timeout", r"has exceeded the maximum execution time|[Tt]imed out after|context deadline exceeded|The job running on runner"),
        ("infrastructure", r"lost communication with the server|429 Too Many Requests|no space left on device|The operation was canceled|Received request to deprovision|connection reset by peer"),
    ].map(|(category, source)| (category, Regex::new(source).expect("invalid check log rule")))
});

static COUNT: LazyLock<[Regex; 5]> = LazyLock::new(|| {
    patterns([
        r"Tests:\s+(\d+)\s+failed",
        r"(\d+) failing",
        r"Failures:\s+(\d+)",
        r"(\d+) failed[,;)]",
        r"\d+ examples?, (\d+) failures?",
    ])
});
static SUITE: LazyLock<[Regex; 8]> = LazyLock::new(|| {
    patterns([
        r"--- FAIL: ([A-Za-z0-9_/]+)",
        r"^FAILED ([^\s:]+)::",
        r"^\s*test (\S+) \.\.\. FAILED",
        r"●\s+([^›]+)\s+›",
        r"error: -\[(\w+) \w+\]",
        r"^rspec \./(\S+):",
        r"^\s*FAIL\s+(\S+)",
        r"^\s*[✕✗×❌]\s+(.+?)(?:\s+\(\d+\s*ms\))?$",
    ])
});
static LOCATION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"([A-Za-z0-9_./\\+-]+\.[A-Za-z0-9_]+):(\d+)").unwrap());
static STEP: LazyLock<[Regex; 2]> =
    LazyLock::new(|| patterns([r"^##\[group\](.*)$", r"^\s*(?:\[command\])?Run (.+)$"]));
static NOISE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
    r"^\s*[|/\\-]\s*$|^[\s#=>.\-]{8,}$|",
    r"\d+%.*(Downloading|Receiving|Unpacking|Resolving|Extracting|eta|ETA|MB/s|KiB|MiB)|",
    r"^(Downloading|Downloaded|Fetching|Pulling|Extracting|Receiving objects|Resolving deltas|remote: Counting|remote: Compressing)|",
    r"^[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]|^\s*\[\s*\d+%\]",
)).unwrap()
});

fn capture<'a>(regex: &Regex, text: &'a str) -> Option<&'a str> {
    Some(regex.captures(text)?.get(1)?.as_str())
}

fn clip(text: &str, limit: usize) -> String {
    let text = text.trim();
    if text.chars().count() <= limit {
        return text.to_owned();
    }
    text.chars().take(limit - 1).chain(['…']).collect()
}

fn headline(category: &str, matches: &[&str]) -> String {
    if category == "testFailure" {
        let mut suites = Vec::new();
        for line in matches {
            if let Some(name) = SUITE.iter().find_map(|re| capture(re, line)) {
                let name = name.trim().rsplit('/').next().unwrap_or_default();
                let suffixes = [
                    ".test.ts",
                    ".test.js",
                    ".spec.ts",
                    ".spec.js",
                    ".test.tsx",
                    ".spec.rb",
                    ".py",
                    ".rb",
                    ".ts",
                    ".js",
                ];
                let suite = suffixes
                    .iter()
                    .find_map(|suffix| name.strip_suffix(suffix))
                    .unwrap_or(name)
                    .trim();
                if !suite.is_empty() && !suites.contains(&suite) {
                    suites.push(suite);
                }
            }
        }
        let count = matches
            .iter()
            .find_map(|line| {
                COUNT
                    .iter()
                    .find_map(|re| capture(re, line)?.parse::<usize>().ok().filter(|n| *n > 0))
            })
            .unwrap_or_else(|| suites.len().max(1));
        let noun = if count == 1 { "test" } else { "tests" };
        let mut title = format!("{count} {noun} failed");
        if !suites.is_empty() {
            title.push_str(" · ");
            title.push_str(&suites[..suites.len().min(3)].join(", "));
            if suites.len() > 3 {
                title.push_str(&format!(" +{} more", suites.len() - 3));
            }
        }
        return title;
    }

    let noun = match category {
        "compileError" => "Build error",
        "typeError" => "Type error",
        "lintError" => "Lint error",
        "dependency" => "Dependency install failed",
        "timeout" => "Timed out",
        "infrastructure" => "Runner problem",
        _ => unreachable!("log rule category"),
    };
    if matches!(category, "compileError" | "typeError" | "lintError") {
        for line in matches {
            if let Some(found) = LOCATION.captures(line) {
                let path = &found[1];
                if !path.contains("node_modules") && !path.starts_with("/usr/") {
                    return format!("{noun} in {path}:{}", &found[2]);
                }
            }
        }
    }
    format!("{noun} · {}", clip(matches[0], 100))
}

fn collapse(lines: &[&str]) -> Vec<String> {
    let mut result = Vec::new();
    let mut index = 0;
    while index < lines.len() {
        let line = lines[index];
        let count = lines[index..]
            .iter()
            .take_while(|next| **next == line)
            .count();
        result.push(line.to_owned());
        if count > 1 {
            result.push(format!("… x {count}"));
        }
        index += count;
    }
    result
}

fn excerpt(lines: &[&str], first: usize) -> Vec<String> {
    let mut kept = Vec::new();
    for (index, &line) in lines
        .iter()
        .enumerate()
        .skip(first.saturating_sub(3))
        .take_while(|(index, _)| *index <= first + 60)
    {
        if kept.len() == 20 || (index > first + 15 && kept.len() >= 8) {
            break;
        }
        if !NOISE.is_match(line) && (!line.trim().is_empty() || !kept.is_empty()) {
            kept.push(line.replace('\t', "    "));
        }
    }
    while kept.last().is_some_and(|line| line.trim().is_empty()) {
        kept.pop();
    }
    collapse(&kept.iter().map(String::as_str).collect::<Vec<_>>())
}

pub(crate) fn analyze_log(log: &str, check_name: &str) -> Value {
    let mut cleaned = log.to_owned();
    for regex in CLEANUP.iter() {
        if let std::borrow::Cow::Owned(next) = regex.replace_all(&cleaned, "") {
            cleaned = next;
        }
    }
    // Most logs have no carriage returns: skip two more full copies then.
    let cleaned = if cleaned.contains('\r') { cleaned.replace("\r\n", "\n").replace('\r', "\n") } else { cleaned };
    let lines: Vec<_> = cleaned.split('\n').collect();
    let check_name = if check_name.is_empty() {
        "Check"
    } else {
        check_name
    };
    let mut finding = if cleaned.trim().is_empty() {
        json!({"category":"unknown","headline":format!("{check_name} failed — log was empty"),"excerpt":[],"stepName":null})
    } else if let Some((category, rule, first)) = RULES.iter().find_map(|(category, rule)| {
        let first = lines.iter().position(|line| rule.is_match(line))?;
        Some((*category, rule, first))
    }) {
        let mut matches: Vec<_> = lines[first..]
            .iter()
            .copied()
            .filter(|line| rule.is_match(line))
            .take(200)
            .collect();
        if category != "testFailure" {
            if let Some(next) = lines.get(first + 1).filter(|line| !line.trim().is_empty()) {
                matches.insert(1, next);
            }
        }
        let step = lines[..=first].iter().rev().find_map(|line| {
            let name = STEP.iter().find_map(|rule| capture(rule, line))?.trim();
            let name = capture(&STEP[1], name).unwrap_or(name).trim();
            (!name.is_empty()).then(|| clip(name, 80))
        });
        json!({"category":category,"headline":headline(category, &matches),"excerpt":excerpt(&lines, first),"stepName":step})
    } else {
        let tail = lines
            .iter()
            .rev()
            .copied()
            .filter(|line| !NOISE.is_match(line))
            .take(15)
            .collect::<Vec<_>>();
        let tail = tail.into_iter().rev().collect::<Vec<_>>();
        json!({"category":"unknown","headline":format!("{check_name} failed"),"excerpt":collapse(&tail),"stepName":null})
    };
    // The existing direct log request still returns a bounded full-text tail.
    let mut start = cleaned.len().saturating_sub(200_000);
    while !cleaned.is_char_boundary(start) {
        start += 1;
    }
    finding["log"] = json!(&cleaned[start..]);
    finding
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_analyzer_fixtures_on_local_logs() {
        let fixtures: Vec<Value> =
            serde_json::from_str(include_str!("../../tests/fixtures/check-log.json")).unwrap();
        for fixture in &fixtures {
            let name = fixture["name"].as_str().unwrap();
            let finding = analyze_log(fixture["log"].as_str().unwrap(), name);
            for key in ["category", "headline", "excerpt", "stepName"] {
                assert_eq!(finding[key], fixture[key], "{name}: {key}");
            }
        }

        for (number, index) in [(101, 0), (203, 1)] {
            let fixture = &fixtures[index];
            let pr = crate::model::PullRequest {
                number,
                ..Default::default()
            };
            let finding = crate::demo::check_report(&pr, &json!({"name":fixture["name"]}));
            for key in ["category", "headline", "excerpt", "stepName"] {
                assert_eq!(finding[key], fixture[key], "demo #{number}: {key}");
            }
        }
    }

    #[test]
    fn carriage_returns_are_normalised_and_plain_logs_pass_through() {
        let crlf = analyze_log("one\r\nError: boom\r\ntwo", "t");
        let lf = analyze_log("one\nError: boom\ntwo", "t");
        assert_eq!(crlf["log"], lf["log"]);
        assert!(!crlf["log"].as_str().unwrap().contains('\r'));
    }
}
