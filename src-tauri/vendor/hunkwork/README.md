# Hunkwork for Rust

Parse raw Git diffs and generate unified hunks without Git, a GUI, or a network
connection. Use the crate from a checkout:

```toml
[dependencies]
hunkwork = { path = "../hunkwork/rust" }
```

```rust
use hunkwork::{parse_git_diff, unified_patch};

let patch = unified_patch("old\n", "new\n").unwrap();
assert_eq!(patch, "@@ -1 +1 @@\n-old\n+new\n");
let files = parse_git_diff(&format!("diff --git a/note.txt b/note.txt\n{patch}"));
assert_eq!(files[0].path, "note.txt");
```

`unified_patch` preserves final newlines and returns hunks without file headers.
Pass an empty string for a missing revision. Unchanged input returns `None`.
`unified_patch_with_options` sets context size, an optional time budget, and the
line-content-only mode.

`parse_git_diff` returns files in input order. Binary files have `binary: true`
and no patch; mode-only changes and pure renames have an empty patch. Combined
diffs are projected onto the first parent. Paths quoted by Git are decoded,
replacing invalid UTF-8 bytes. Use Git's default prefixes, `--no-prefix`, or its
mnemonic prefixes for reliable path inference. Git headers with differing
unquoted paths can be ambiguous without the extended rename/copy headers.

## CLI

The `cli` feature builds a `hunkwork` executable. It serializes the same file
model directly to JSON for the web viewer or other consumers:

```sh
git diff | cargo run --quiet --features cli -- -
cargo run --quiet --features cli -- saved.diff
cargo test --features cli
```
