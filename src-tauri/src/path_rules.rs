//! Path rules: named glob patterns that mark pull requests by the files they change.

use regex::{Regex, RegexBuilder};
use serde_json::{json, Value};

use crate::model::{ChangedFile, ChangedPaths, PathRule, PullRequest};

/// The regex source for one glob. The web view compiles the same source for its file marks, so
/// this stays within syntax Rust and JavaScript share. `*` stays inside a folder, `**` crosses
/// folders, a trailing `/` means everything below, and a pattern with no `/` matches the file
/// name in any folder.
pub fn glob_source(pattern: &str) -> Option<String> {
    let pattern = pattern.trim();
    let anchored = pattern.trim_start_matches('/');
    if anchored.is_empty() {
        return None;
    }
    let mut source = String::from("^");
    if !pattern.contains('/') {
        source.push_str("(?:.*/)?");
    }
    let mut rest = anchored;
    while let Some(ch) = rest.chars().next() {
        let stars = rest.len() - rest.trim_start_matches('*').len();
        if stars == 0 {
            source.push_str(&regex::escape(ch.encode_utf8(&mut [0; 4])));
            rest = &rest[ch.len_utf8()..];
            continue;
        }
        let starts_segment = source.ends_with('/') || source.ends_with("/)?") || rest.len() == anchored.len();
        rest = &rest[stars..];
        if stars == 1 {
            source.push_str("[^/]*");
        } else if let Some(after) = rest.strip_prefix('/').filter(|_| starts_segment) {
            source.push_str("(?:.*/)?");
            rest = after;
        } else {
            source.push_str(".*");
        }
    }
    if anchored.ends_with('/') {
        source.push_str(".*");
    }
    source.push('$');
    Some(source)
}

pub fn glob(pattern: &str) -> Option<Regex> {
    compile(&glob_source(pattern)?)
}

fn compile(source: &str) -> Option<Regex> {
    RegexBuilder::new(source).case_insensitive(true).build().ok()
}

pub fn touches(file: &ChangedFile, glob: &Regex) -> bool {
    glob.is_match(&file.0) || file.1.as_deref().is_some_and(|previous| glob.is_match(previous))
}

/// Whether any file matches. `None` when the answer needs paths that are not loaded.
pub fn any_file(paths: Option<&ChangedPaths>, mut matches: impl FnMut(&ChangedFile) -> bool) -> Option<bool> {
    let paths = paths?;
    if paths.files.iter().any(&mut matches) {
        Some(true)
    } else {
        paths.complete.then_some(false)
    }
}

pub struct Matcher<'a> {
    rule: &'a PathRule,
    include: Vec<(String, Regex)>,
    exclude: Vec<(String, Regex)>,
}

/// One rule that covers a pull request's repository, and how many of its files match.
#[derive(Clone)]
pub struct RuleMatch {
    pub name: String,
    color: String,
    include: Vec<String>,
    exclude: Vec<String>,
    /// `None` until enough paths are loaded to say.
    pub files: Option<usize>,
}

impl RuleMatch {
    pub fn to_json(&self) -> Value {
        json!({"name":self.name,"color":self.color,"files":self.files,
            "include":self.include,"exclude":self.exclude})
    }
}

pub fn matchers(rules: &[PathRule]) -> Vec<Matcher<'_>> {
    rules
        .iter()
        .map(|rule| {
            let (mut include, mut exclude) = (Vec::new(), Vec::new());
            for pattern in &rule.patterns {
                let (list, pattern) = match pattern.strip_prefix('!') {
                    Some(pattern) => (&mut exclude, pattern),
                    None => (&mut include, pattern.as_str()),
                };
                if let Some(source) = glob_source(pattern) {
                    if let Some(regex) = compile(&source) {
                        list.push((source, regex));
                    }
                }
            }
            Matcher { rule, include, exclude }
        })
        .collect()
}

pub fn covers(rule: &PathRule, repo: &str) -> bool {
    rule.repo.is_empty() || crate::triage::repository_matches(repo, &rule.repo)
}

impl Matcher<'_> {
    fn path(&self, path: &str) -> bool {
        self.include.iter().any(|(_, regex)| regex.is_match(path))
            && !self.exclude.iter().any(|(_, regex)| regex.is_match(path))
    }

    pub fn check(&self, pr: &PullRequest) -> Option<RuleMatch> {
        if !covers(self.rule, &pr.repo) {
            return None;
        }
        let hit = |file: &ChangedFile| self.path(&file.0) || file.1.as_deref().is_some_and(|old| self.path(old));
        let sources = |list: &[(String, Regex)]| list.iter().map(|(source, _)| source.clone()).collect();
        Some(RuleMatch {
            name: self.rule.name.clone(),
            color: self.rule.color.clone(),
            include: sources(&self.include),
            exclude: sources(&self.exclude),
            files: pr.changed_paths.as_ref().and_then(|paths| {
                let count = paths.files.iter().filter(|file| hit(file)).count();
                (count > 0 || paths.complete).then_some(count)
            }),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn matches(pattern: &str, path: &str) -> bool {
        glob(pattern).unwrap().is_match(path)
    }

    #[test]
    fn globs_follow_folders() {
        for (pattern, path, expected) in [
            ("*.sql", "db/main/release_1.sql", true),
            ("*.sql", "release_1.sql", true),
            ("*.sql", "release_1.sqlx", false),
            ("**/release_*.sql", "release_1.sql", true),
            ("**/release_*.sql", "a/b/release_1.sql", true),
            ("**/release_*.sql", "a/my_release_1.sql", false),
            ("db/*.sql", "db/a.sql", true),
            ("db/*.sql", "db/old/a.sql", false),
            ("db/*.sql", "app/db/a.sql", false),
            ("/README.md", "README.md", true),
            ("/README.md", "docs/README.md", false),
            ("db/**/x.sql", "db/x.sql", true),
            ("db/**/x.sql", "db/a/b/x.sql", true),
            ("db/**/**/x.sql", "db/x.sql", true),
            ("db/", "db/a/b.txt", true),
            ("db/", "dbx/a", false),
            ("db/**", "db/a/b.txt", true),
            ("a.b", "axb", false),
            ("Dockerfile", "ops/dockerfile", true),
            ("ünï(1)+*.md", "docs/ünï(1)+x.md", true),
        ] {
            assert_eq!(matches(pattern, path), expected, "{pattern} on {path}");
        }
        assert!(glob("  ").is_none() && glob("/").is_none());
    }

    #[test]
    fn rules_count_files_and_say_nothing_until_paths_are_known() {
        let rule = PathRule {
            name: "SQL".into(),
            patterns: vec!["!*_rollback.sql".into(), "*.sql".into()],
            repo: "acme/*".into(),
            ..Default::default()
        };
        let rules = [rule];
        let mut pr = PullRequest { repo: "Acme/app".into(), ..Default::default() };
        let files = |pr: &PullRequest| matchers(&rules)[0].check(pr).unwrap().files;
        assert_eq!(files(&pr), None);
        pr.changed_paths = Some(ChangedPaths {
            files: vec![("a.sql".into(), None), ("a_rollback.sql".into(), None), ("b.txt".into(), Some("b.sql".into()))],
            complete: false,
        });
        assert_eq!(files(&pr), Some(2), "a rename counts once, an exclusion wins in any order");
        pr.changed_paths = Some(ChangedPaths { files: vec![("b.txt".into(), None)], complete: false });
        assert_eq!(files(&pr), None);
        pr.changed_paths.as_mut().unwrap().complete = true;
        assert_eq!(files(&pr), Some(0));
        pr.repo = "other/app".into();
        assert!(matchers(&rules)[0].check(&pr).is_none());
    }
}
