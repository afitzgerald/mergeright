#!/usr/bin/env bash
# Checks the lock files against the published advisory databases: RustSec for Cargo.lock
# (cargo audit) and the npm registry's for web/package-lock.json (npm audit). A vulnerability
# fails; an unmaintained or unsound crate prints as a warning. Advisories accepted for now are
# listed, with the reason, in .cargo/audit.toml.
#
# Install the tool once (a version at least 72 hours old, like every dependency):
#   cargo install cargo-audit --version 0.23.0 --locked
set -euo pipefail
cd "$(dirname "$0")/.."

cargo audit --file src-tauri/Cargo.lock
npm --prefix web audit --audit-level=moderate
