//! Parse raw Git patches and generate unified hunks without requiring Git or a GUI.

mod git_diff;

pub use git_diff::{parse_git_diff, FileChange, FileStatus};

use similar::TextDiff;
use std::fmt::Write;
use std::time::Duration;

/// Controls unified patch generation.
#[derive(Clone, Copy, Debug)]
pub struct PatchOptions {
    /// Number of unchanged lines to show around each change.
    pub context_lines: usize,
    /// Time budget for finding a compact diff. A timed-out diff can be less compact.
    pub timeout: Option<Duration>,
    /// Compare only line content and omit missing-newline markers.
    /// In this mode a lone LF is treated as an empty revision.
    pub ignore_final_newline: bool,
}

impl Default for PatchOptions {
    fn default() -> Self {
        Self {
            context_lines: 3,
            timeout: None,
            ignore_final_newline: false,
        }
    }
}

/// Generate unified hunks with three lines of context, or `None` for unchanged text.
/// Pass an empty string for a missing revision. The caller can prepend file headers.
///
/// ```
/// let patch = hunkwork::unified_patch("old\n", "new\n").unwrap();
/// assert_eq!(patch, "@@ -1 +1 @@\n-old\n+new\n");
/// ```
pub fn unified_patch(before: &str, after: &str) -> Option<String> {
    unified_patch_with_options(before, after, PatchOptions::default())
}

/// Generate unified hunks with a custom context radius, time budget, or newline policy.
pub fn unified_patch_with_options(
    before: &str,
    after: &str,
    options: PatchOptions,
) -> Option<String> {
    if before == after {
        return None;
    }

    let mut config = TextDiff::configure();
    if let Some(timeout) = options.timeout {
        config.timeout(timeout);
    }
    let (before_lines, after_lines) = if options.ignore_final_newline {
        (line_contents(before), line_contents(after))
    } else {
        // A bare CR is content in a Git patch; only LF ends a line.
        (
            before.split_inclusive('\n').collect(),
            after.split_inclusive('\n').collect(),
        )
    };
    let diff = config.diff_slices(&before_lines, &after_lines);
    let context = options
        .context_lines
        .min(before_lines.len().max(after_lines.len()));
    let mut patch = String::new();
    for hunk in diff.unified_diff().context_radius(context).iter_hunks() {
        writeln!(patch, "{}", hunk.header()).expect("writing to a String cannot fail");
        for change in hunk.iter_changes() {
            let line = change.value();
            write!(patch, "{}{line}", change.tag()).expect("writing to a String cannot fail");
            if !line.ends_with('\n') {
                patch.push('\n');
                if !options.ignore_final_newline {
                    patch.push_str("\\ No newline at end of file\n");
                }
            }
        }
    }
    (!patch.is_empty()).then_some(patch)
}

fn line_contents(text: &str) -> Vec<&str> {
    let text = text.strip_suffix('\n').unwrap_or(text);
    if text.is_empty() {
        vec![]
    } else {
        text.split('\n').collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_hunks_for_missing_revisions() {
        assert_eq!(
            unified_patch("", "first\nsecond\n").as_deref(),
            Some("@@ -0,0 +1,2 @@\n+first\n+second\n")
        );
        assert_eq!(
            unified_patch("first\nsecond\n", "").as_deref(),
            Some("@@ -1,2 +0,0 @@\n-first\n-second\n")
        );
        assert_eq!(unified_patch("same\n", "same\n"), None);
    }

    #[test]
    fn preserves_empty_lines_and_end_of_file_changes() {
        assert_eq!(
            unified_patch("line", "line\n").as_deref(),
            Some("@@ -1 +1 @@\n-line\n\\ No newline at end of file\n+line\n")
        );
        assert_eq!(
            unified_patch("", "\n").as_deref(),
            Some("@@ -0,0 +1 @@\n+\n")
        );
    }

    #[test]
    fn preserves_crlf_and_bare_carriage_returns() {
        assert_eq!(
            unified_patch("first\rold\r", "first\rnew\r\n").as_deref(),
            Some("@@ -1 +1 @@\n-first\rold\r\n\\ No newline at end of file\n+first\rnew\r\n")
        );
    }

    #[test]
    fn supports_zero_context_and_line_content_comparison() {
        let options = PatchOptions {
            context_lines: 0,
            timeout: Some(Duration::from_millis(500)),
            ignore_final_newline: true,
        };
        assert_eq!(unified_patch_with_options("same", "same\n", options), None);
        assert_eq!(
            unified_patch_with_options("context\nold", "context\nnew\n", options).as_deref(),
            Some("@@ -2 +2 @@\n-old\n+new\n")
        );
    }
}
