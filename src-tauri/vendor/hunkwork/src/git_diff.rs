use serde::{Deserialize, Serialize};
use std::borrow::Cow;

/// The kind of file change reported in a Git patch.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FileStatus {
    Added,
    Removed,
    Modified,
    Renamed,
    Copied,
    /// A type change, such as a regular file becoming a symlink.
    Changed,
}

/// One file from a raw Git patch, in the format accepted by the Hunkwork web viewer.
#[derive(Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_path: Option<String>,
    pub status: FileStatus,
    pub additions: usize,
    pub deletions: usize,
    /// Hunks only. `None` for binary files, empty for mode-only or other hunkless changes.
    pub patch: Option<String>,
    pub binary: bool,
}

/// Split the output of `git diff` or `git show` into file changes in input order.
///
/// Accepts colored output and ordinary or combined Git headers. Combined hunks are
/// projected against the first parent. Git's quoted paths are decoded as UTF-8,
/// replacing invalid bytes. Non-Git preamble text, such as commit messages, is skipped.
pub fn parse_git_diff(diff: &str) -> Vec<FileChange> {
    let diff = if diff.lines().any(|line| line.starts_with("\x1b[")) {
        Cow::Owned(strip_color(diff))
    } else {
        Cow::Borrowed(diff)
    };
    let mut files: Vec<FileChange> = Vec::new();
    let mut lines = diff.split_terminator('\n').peekable();
    while let Some(head) = lines.next() {
        let Some((kind, name)) = section_head(head) else {
            continue;
        };
        let mut section = Vec::new();
        while lines
            .peek()
            .is_some_and(|line| section_head(line).is_none())
        {
            section.extend(lines.next());
        }
        let Some(file) = file_change(kind, name, &section) else {
            continue;
        };
        if let Some(previous) = files.last_mut().filter(|previous| {
            previous.path == file.path
                && previous.status == FileStatus::Removed
                && file.status == FileStatus::Added
        }) {
            previous.status = FileStatus::Changed;
            previous.additions += file.additions;
            previous.deletions += file.deletions;
            previous.binary |= file.binary;
            previous.patch = previous.patch.take().zip(file.patch).map(|(mut old, new)| {
                if !old.is_empty() && !new.is_empty() {
                    old.push('\n');
                }
                old.push_str(&new);
                old
            });
        } else {
            files.push(file);
        }
    }
    files
}

#[derive(Clone, Copy, PartialEq)]
enum SectionKind {
    Ordinary,
    Combined,
}

fn section_head(line: &str) -> Option<(SectionKind, &str)> {
    let line = line.strip_suffix('\r').unwrap_or(line);
    if let Some(name) = line.strip_prefix("diff --git ") {
        return Some((SectionKind::Ordinary, name));
    }
    line.strip_prefix("diff --cc ")
        .or_else(|| line.strip_prefix("diff --combined "))
        .map(|name| (SectionKind::Combined, name))
}

struct Paths {
    old: String,
    new: String,
    old_prefix: String,
    new_prefix: String,
}

fn file_change(kind: SectionKind, name: &str, lines: &[&str]) -> Option<FileChange> {
    let body_start = lines
        .iter()
        .position(|line| line.starts_with("@@"))
        .unwrap_or(lines.len());
    let paths = if kind == SectionKind::Ordinary {
        git_line_paths(name)
    } else {
        let name = decoded_path(name)?;
        Some(Paths {
            old: name.clone(),
            new: name,
            old_prefix: "a/".into(),
            new_prefix: "b/".into(),
        })
    };

    let mut status = FileStatus::Modified;
    let mut binary = false;
    let (mut from, mut to, mut minus, mut plus) = (None, None, None, None);
    for raw in &lines[..body_start] {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        if line.starts_with("new file mode ") {
            status = FileStatus::Added;
        } else if line.starts_with("deleted file mode ") {
            status = FileStatus::Removed;
        } else if let Some(path) = line
            .strip_prefix("rename from ")
            .or_else(|| line.strip_prefix("copy from "))
        {
            status = if line.starts_with("rename ") {
                FileStatus::Renamed
            } else {
                FileStatus::Copied
            };
            from = decoded_path(path);
        } else if let Some(path) = line
            .strip_prefix("rename to ")
            .or_else(|| line.strip_prefix("copy to "))
        {
            status = if line.starts_with("rename ") {
                FileStatus::Renamed
            } else {
                FileStatus::Copied
            };
            to = decoded_path(path);
        } else if let Some(path) = line.strip_prefix("--- ") {
            // A combined diff can list each parent separately. Keep the first one.
            if minus.is_none() {
                let prefix = paths
                    .as_ref()
                    .map_or("a/", |paths| paths.old_prefix.as_str());
                minus = Some(header_path(path, prefix));
            }
        } else if let Some(path) = line.strip_prefix("+++ ") {
            let prefix = paths
                .as_ref()
                .map_or("b/", |paths| paths.new_prefix.as_str());
            plus = header_path(path, prefix);
        } else if line.starts_with("Binary files ") || line == "GIT binary patch" {
            binary = true;
        }
    }

    let old = from
        .or(minus.flatten())
        .or_else(|| paths.as_ref().map(|paths| paths.old.clone()));
    let new = to.or(plus).or_else(|| paths.map(|paths| paths.new));
    let path = if status == FileStatus::Removed {
        old.clone().or(new)
    } else {
        new.or_else(|| old.clone())
    }
    .filter(|path| !path.is_empty())?;

    let mut additions = 0;
    let mut deletions = 0;
    let mut patch = String::new();
    let mut parents = 0;
    for &line in &lines[body_start..] {
        let projected = if kind == SectionKind::Ordinary {
            Some(Cow::Borrowed(line))
        } else {
            first_parent_line(line, &mut parents)
        };
        let Some(line) = projected else { continue };
        additions += usize::from(line.starts_with('+'));
        deletions += usize::from(line.starts_with('-'));
        if !patch.is_empty() {
            patch.push('\n');
        }
        patch.push_str(&line);
    }
    Some(FileChange {
        path,
        previous_path: matches!(status, FileStatus::Renamed | FileStatus::Copied)
            .then_some(old)
            .flatten(),
        status,
        additions,
        deletions,
        patch: (!binary).then_some(patch),
        binary,
    })
}

fn header_path(field: &str, prefix: &str) -> Option<String> {
    let name = if field.starts_with('"') {
        unquote(field)?.0
    } else {
        field.split('\t').next()?.to_owned()
    };
    (name != "/dev/null").then(|| name.strip_prefix(prefix).unwrap_or(&name).to_owned())
}

fn decoded_path(path: &str) -> Option<String> {
    if path.starts_with('"') {
        unquote(path).map(|(path, _)| path)
    } else {
        Some(path.to_owned())
    }
}

fn same_path_prefixes<'a>(left: &'a str, right: &'a str) -> Option<(&'a str, &'a str)> {
    if left == right {
        return Some(("", ""));
    }
    let (left_prefix, left) = left.split_at_checked(2)?;
    let (right_prefix, right) = right.split_at_checked(2)?;
    (left_prefix.ends_with('/') && right_prefix.ends_with('/') && left == right)
        .then_some((left_prefix, right_prefix))
}

fn git_line_paths(name: &str) -> Option<Paths> {
    let (left, right) = if name.starts_with('"') {
        let (left, tail) = unquote(name)?;
        (left, decoded_path(tail.strip_prefix(' ')?)?)
    } else if let Some(split) = name.rfind(" \"").filter(|_| name.ends_with('"')) {
        (name[..split].to_owned(), decoded_path(&name[split + 1..])?)
    } else {
        // With no other headers (mode-only changes), the two unquoted paths are equal
        // after stripping prefixes. Split in the middle even if the name contains ` b/`.
        let middle = name.len() / 2;
        let same = name
            .split_at_checked(middle)
            .and_then(|(left, right)| right.strip_prefix(' ').map(|right| (left, right)))
            .filter(|(left, right)| same_path_prefixes(left, right).is_some());
        let (left, right) = same.or_else(|| {
            let split = name.find(" b/")?;
            Some((&name[..split], &name[split + 1..]))
        })?;
        (left.to_owned(), right.to_owned())
    };
    let (old_prefix, new_prefix) = same_path_prefixes(&left, &right).unwrap_or((
        if left.starts_with("a/") { "a/" } else { "" },
        if right.starts_with("b/") { "b/" } else { "" },
    ));
    Some(Paths {
        old: left[old_prefix.len()..].to_owned(),
        new: right[new_prefix.len()..].to_owned(),
        old_prefix: old_prefix.to_owned(),
        new_prefix: new_prefix.to_owned(),
    })
}

fn first_parent_line<'a>(line: &'a str, parents: &mut usize) -> Option<Cow<'a, str>> {
    if line.starts_with("@@") {
        let width = line.bytes().take_while(|&byte| byte == b'@').count();
        *parents = 0;
        let (ranges, heading) = line[width..].split_once(&line[..width])?;
        let mut fields = ranges.split_ascii_whitespace();
        let old = fields.next()?.strip_prefix('-')?;
        let new = fields.find_map(|field| field.strip_prefix('+'))?;
        *parents = width - 1;
        let heading = heading.trim();
        return Some(Cow::Owned(if heading.is_empty() {
            format!("@@ -{old} +{new} @@")
        } else {
            format!("@@ -{old} +{new} @@ {heading}")
        }));
    }
    if *parents == 0 {
        return None;
    }
    if line.starts_with('\\') {
        return Some(Cow::Borrowed(line));
    }
    let (markers, text) = line.split_at_checked(*parents)?;
    match markers.as_bytes()[0] {
        marker @ (b'-' | b'+') => Some(Cow::Owned(format!("{}{text}", char::from(marker)))),
        b' ' if !markers.contains('-') => Some(Cow::Owned(format!(" {text}"))),
        _ => None,
    }
}

fn unquote(path: &str) -> Option<(String, &str)> {
    let source = path.strip_prefix('"')?;
    let mut remaining = source.bytes().enumerate().peekable();
    let mut decoded = Vec::new();
    while let Some((offset, byte)) = remaining.next() {
        match byte {
            b'"' => {
                return Some((
                    String::from_utf8_lossy(&decoded).into_owned(),
                    &source[offset + 1..],
                ))
            }
            b'\\' => {
                let (_, escaped) = remaining.next()?;
                let byte = match escaped {
                    b'0'..=b'7' => {
                        let mut value = escaped - b'0';
                        for _ in 0..2 {
                            let Some(&(_, digit @ b'0'..=b'7')) = remaining.peek() else {
                                break;
                            };
                            remaining.next();
                            value = value.wrapping_mul(8).wrapping_add(digit - b'0');
                        }
                        value
                    }
                    b'a' => 7,
                    b'b' => 8,
                    b't' => b'\t',
                    b'n' => b'\n',
                    b'v' => 11,
                    b'f' => 12,
                    b'r' => b'\r',
                    byte => byte,
                };
                decoded.push(byte);
            }
            byte => decoded.push(byte),
        }
    }
    None
}

fn strip_color(mut text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    while let Some(start) = text.find("\x1b[") {
        out.push_str(&text[..start]);
        let tail = &text[start + 2..];
        let end = tail
            .bytes()
            .take_while(|byte| byte.is_ascii_digit() || *byte == b';')
            .count();
        if tail.as_bytes().get(end) == Some(&b'm') {
            text = &tail[end + 1..];
        } else {
            out.push_str("\x1b[");
            text = tail;
        }
    }
    out.push_str(text);
    out
}
