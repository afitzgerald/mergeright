use crate::model::PullRequest;
use serde_json::Value;
use similar::TextDiff;
use std::time::Duration;

pub const FILE_CONTENTS_LIMIT: usize = 8 * 1024 * 1024;

pub struct FileRevision<'a> {
    pub path: &'a str,
    pub reference: &'a str,
}

pub struct FileRevisions<'a> {
    pub before: Option<FileRevision<'a>>,
    pub after: Option<FileRevision<'a>>,
}

pub fn withheld_file_revisions<'a>(
    pr: &'a PullRequest,
    file: &'a Value,
) -> Option<FileRevisions<'a>> {
    if file["patch"]
        .as_str()
        .is_some_and(|patch| !patch.is_empty())
        || file["binary"] == true
        || (file["additions"].as_u64().unwrap_or_default() == 0
            && file["deletions"].as_u64().unwrap_or_default() == 0)
    {
        return None;
    }
    file_revisions(pr, file)
}

pub fn file_revisions<'a>(pr: &'a PullRequest, file: &'a Value) -> Option<FileRevisions<'a>> {
    let path = file["path"].as_str().filter(|path| !path.is_empty())?;
    let status = file["status"].as_str().unwrap_or_default();
    if pr.updated_sha.is_empty() || pr.base_ref.is_empty() {
        return None;
    }
    let before = (status != "added").then(|| FileRevision {
        path: file["previousPath"]
            .as_str()
            .filter(|name| !name.is_empty())
            .unwrap_or(path),
        reference: &pr.base_ref,
    });
    let after = (!matches!(status, "removed" | "deleted")).then_some(FileRevision {
        path,
        reference: &pr.updated_sha,
    });
    Some(FileRevisions { before, after })
}

pub fn unified_patch(before: Option<&[u8]>, after: Option<&[u8]>) -> Option<String> {
    let before = text(before.unwrap_or_default())?;
    let after = text(after.unwrap_or_default())?;
    if before == after {
        return None;
    }
    let old_lines = lines(before);
    let new_lines = lines(after);
    let diff = TextDiff::configure()
        .timeout(Duration::from_millis(500))
        .diff_slices(&old_lines, &new_lines);
    let patch = diff.unified_diff().context_radius(3).to_string();
    (!patch.is_empty()).then_some(patch)
}

pub(crate) fn text(bytes: &[u8]) -> Option<&str> {
    if bytes.len() > FILE_CONTENTS_LIMIT || bytes.contains(&0) {
        return None;
    }
    std::str::from_utf8(bytes).ok()
}

fn lines(text: &str) -> Vec<&str> {
    let without_final_newline = text.strip_suffix('\n').unwrap_or(text);
    if without_final_newline.is_empty() {
        vec![]
    } else {
        without_final_newline.split('\n').collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn uses_the_renamed_path_and_skips_absent_or_unreconstructable_sides() {
        let pr = PullRequest {
            updated_sha: "head".into(),
            base_ref: "release".into(),
            ..PullRequest::default()
        };
        let mut file = json!({"path":"new/file", "previousPath":"old/file", "status":"renamed", "additions":1});
        let revisions = withheld_file_revisions(&pr, &file).unwrap();
        let before = revisions.before.unwrap();
        let after = revisions.after.unwrap();
        assert_eq!((before.path, before.reference), ("old/file", "release"));
        assert_eq!((after.path, after.reference), ("new/file", "head"));
        file["additions"] = json!(0);
        assert!(withheld_file_revisions(&pr, &file).is_none());
        file["additions"] = json!(1);
        file["binary"] = json!(true);
        assert!(withheld_file_revisions(&pr, &file).is_none());
        file["binary"] = json!(false);
        file["patch"] = json!("@@ -1 +1 @@");
        assert!(withheld_file_revisions(&pr, &file).is_none());
        file["patch"] = Value::Null;
        file["status"] = json!("added");
        assert!(file_revisions(&pr, &file).unwrap().before.is_none());
        file["status"] = json!("removed");
        assert!(file_revisions(&pr, &file).unwrap().after.is_none());
    }

    #[test]
    fn creates_unified_hunks_and_handles_empty_sides() {
        let patch =
            unified_patch(Some(b"prefix\nold\nsuffix\n"), Some(b"prefix\nnew\nsuffix")).unwrap();
        assert_eq!(patch, "@@ -1,3 +1,3 @@\n prefix\n-old\n+new\n suffix\n");
        assert_eq!(
            unified_patch(None, Some(b"first\nsecond\n")).unwrap(),
            "@@ -0,0 +1,2 @@\n+first\n+second\n"
        );
        assert_eq!(
            unified_patch(Some(b"first\nsecond\n"), None).unwrap(),
            "@@ -1,2 +0,0 @@\n-first\n-second\n"
        );
        assert!(unified_patch(Some(b"same\n"), Some(b"same")).is_none());
    }

    #[test]
    fn rejects_binary_non_utf8_and_bytes_above_the_download_limit() {
        for invalid in [b"\0".as_slice(), b"\xff".as_slice()] {
            assert!(unified_patch(Some(invalid), Some(b"text")).is_none());
        }
        let large = vec![b'a'; FILE_CONTENTS_LIMIT + 1];
        assert!(unified_patch(None, Some(&large)).is_none());
    }
}
