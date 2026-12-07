"""Audit handwritten source in the MergeRight and Moomux Nuxt UI pilot."""

import argparse
from collections import defaultdict
from difflib import SequenceMatcher
from functools import cache
from pathlib import Path
import hashlib
import json
import subprocess
from tempfile import TemporaryDirectory


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("moomux", type=Path, help="path to the Moomux worktree with the pilot patches applied")
parser.add_argument("--pre-confirm", type=Path,
                    help="two-control snapshot directory containing mr/ and mx/ overlays")
parser.add_argument("--desktop-hosts", type=Path,
                    help="optional desktop-only host and test overlays, before phone wiring")
parser.add_argument("--historical", action="store_true",
                    help="replay the old menu and Refresh desktop estimates using --pre-confirm")
parser.add_argument("--expansion", type=Path, help="prior Moomux ui/, confirmation sources, and menu.js")
parser.add_argument("--expansion-context", type=Path,
                    help="snapshot overlays for files outside the supplied expansion baseline")
parser.add_argument("--expansion-flows", type=Path,
                    help="reviewed mapping from expansion edit IDs to flow names")
parser.add_argument("--expansion-patch-result", type=Path,
                    help="audit the Forget and Batch patches using the post-Batch shared source and artifact.js")
args = parser.parse_args()
for name, directory in (("--pre-confirm", args.pre_confirm), ("--desktop-hosts", args.desktop_hosts),
                        ("--expansion-context", args.expansion_context)):
    if directory and not all((directory / host).is_dir() for host in ("mr", "mx")):
        parser.error(f"{name} must contain mr/ and mx/ snapshot overlays")
if (args.desktop_hosts or args.historical) and not args.pre_confirm:
    parser.error("--desktop-hosts and --historical require --pre-confirm")
if bool(args.expansion) != bool(args.expansion_context) or (
    (args.expansion_flows or args.expansion_patch_result) and not args.expansion
):
    parser.error("expansion attribution requires both --expansion and --expansion-context")
if args.expansion_flows and args.expansion_patch_result:
    parser.error("choose live edit attribution or the isolated patch stack, not both")
if args.expansion and (
    not (args.expansion / "ui").is_dir() or
    not all((args.expansion / path).is_file() for path in ("confirm-action.js", "confirm-action.css", "menu.js"))
):
    parser.error("--expansion must contain ui/, confirm-action.js, confirm-action.css, and menu.js")
MR = Path(__file__).resolve().parents[2]
MX = args.moomux.resolve()
BASE = {
    MR: "29d6c2d07846ce781ff81d7b9c363eaea2e2f808",
    MX: "c0fb2e132d483b94e3e36047a27bf1c0c180efd8",
}
totals = defaultdict(lambda: [0, 0])
churn = defaultdict(lambda: [0, 0])
HOST_PATHS = ("ui", "native", "tools", "tests", "src-tauri", "Scripts", "desktop", "THIRD_PARTY_NOTICES.md")
SHARED = Path("pilots/row-menu")


def lines(text):
    return sum(bool(line.strip()) for line in text.splitlines())


def replace(text, old, new=""):
    assert text.count(old) == 1, old
    return text.replace(old, new, 1)


def mr_app(text):
    return replace(text, '    if (localStorage.getItem("row-menu-pilot") === "off") return;\n')


def mr_actions(text):
    text = replace(text, """  function showMenu(row, x, y, source, keyboard) {
    closeMenu();
""", """  function showMenu(row, x, y, source, keyboard) {
    const desktopMenu = getDesktopMenu?.();
    if (!mobile && !desktopMenu) return;
    closeMenu();
""")
    text = replace(text, """    const desktopMenu = getDesktopMenu?.();
    if (desktopMenu) {
""", """    if (!mobile) {
""")
    start = text.index("    menu.innerHTML = items.map")
    end = text.index("\n  }\n", start)
    text = text[:start] + """    menu.innerHTML = items.map(([id, title, glyph, symbol]) =>
      `<button type="button" role="menuitem" data-menu-action="${id}">${icon(glyph, "", symbol)}<span>${escape(title)}</span></button>`).join("");
    menu.classList.remove("keyboard-navigation");
    menu.hidden = false;
    placePhoneMenu(source);
    menu.querySelector("button")?.focus({ preventScroll: true });""" + text[end:]
    text = replace(text, """    getDesktopMenu?.()?.close(restoreFocus);
    const id = menuRow;
    menu.hidden = true;
    rows.querySelector(".menu-open")?.classList.remove("menu-open");
""", """    if (!mobile) {
      getDesktopMenu?.()?.close(restoreFocus);
      return;
    }
    const id = menuRow;
    menu.hidden = true;
""")
    return replace(text, '    closeMenu(mobile || menu.classList.contains("keyboard-navigation"));',
                   '    closeMenu(true);')


def mr_css(text):
    return replace(text, ".desktop .row-menu hr { margin: 4px 8px; border: 0; border-top: 1px solid #8885; }\n")


def mx_menu(text):
    assert 'document.createElement("div")' in text and "return installPilotMenu(" in text
    return """import "./mac-row-menu.css";
export { installPilotMenu as installMacRowMenu } from "./pilot-row-menu.js";
"""


def mx_pilot(text):
    # Preserve host-level checks on scroll/resize separately from position updates.
    return replace(text, "  return refresh;\n",
                   '  list.addEventListener("scroll", refresh);\n'
                   '  window.addEventListener("resize", refresh);\n'
                   "  return refresh;\n")


def mx_css(text):
    start = text.index(".mac-session-row-menu {")
    assert all(line.startswith((".mac-session-row-menu", " ", "}"))
               for line in text[start:].splitlines() if line)
    return text[:start]


def mx_guards(text):
    # Include the replacement popup in existing native/WebView shortcut guards.
    assert '.mac-row-menu:not([hidden])' in text
    return text.replace('.mac-row-menu:not([hidden])',
                        '.mac-row-menu:not([hidden]), .pilot-row-menu[data-state=open]')


@cache
def base_text(root, name):
    before = subprocess.run(["git", "-C", str(root), "show", f"{BASE[root]}:{name}"],
                            text=True, capture_output=True)
    if before.returncode:
        assert "does not exist in" in before.stderr or "exists on disk, but not in" in before.stderr, before.stderr
    return before.stdout


def snapshot_dir(root, overlay):
    return overlay / ("mr" if root == MR else "mx")


def file_text(file, missing=""):
    return file.read_text() if file.is_file() else missing


@cache
def current_text(root, name):
    return file_text(root / name)


@cache
def deleted_names(directory):
    return set(file_text(directory / ".deleted").splitlines())


def overlay_text(root, name, overlay, base):
    if overlay is None:
        return base
    directory = snapshot_dir(root, overlay)
    return "" if name in deleted_names(directory) else file_text(directory / name, base)


def row(group, root, name, cutover=lambda text: text, *, menu_only=lambda text: text, marginal=False):
    before = base_text(root, name)
    live = overlay_text(root, name, args.pre_confirm, before)
    base, current = (menu_only(live), live) if marginal else (before, menu_only(live))
    added, deleted = line_changes(base, current)
    base, pilot, adopted = map(lines, (base, current, cutover(current)))
    totals[group][0] += pilot - base
    totals[group][1] += adopted - base
    churn[group][0] += added
    churn[group][1] += deleted
    snapshot = hashlib.sha256(current.encode()).hexdigest()[:12]
    print(f"{group:15} {name:49} {base:4} {pilot:4} {adopted:4} "
          f"{pilot - base:+5} {adopted - pilot:+5} {adopted - base:+5} {added:5} {deleted:5} {snapshot}")


def sans_refresh(button_id, awaitable):
    def project(text):
        text = replace(text, 'import { installToolbarRefresh } from "./pilot-toolbar-refresh.js";\n')
        invocation = "void installToolbarRefresh" if awaitable else "installToolbarRefresh"
        return replace(text, f'if (desktop) {invocation}($("{button_id}"));\n')
    return project


mr_menu_app = sans_refresh("refresh", awaitable=True)
mx_menu_app = sans_refresh("mac-refresh", awaitable=False)


def menu_entry(text):
    return replace(text, 'export { mountToolbarRefresh } from "./toolbar-refresh.js";\n')


def no_refresh_toggle(text):
    return replace(text, '    if (localStorage.getItem("toolbar-refresh-pilot") === "off") return;\n')


def print_totals():
    print("\nGroup totals (current vs baseline; cutover vs baseline; added; deleted)")
    for group, (pilot, adopted) in totals.items():
        added, deleted = churn[group]
        print(f"{group:15} {pilot:+5} {adopted:+5} {added:5} {deleted:5}")
    for label, excluded in (
        ("Hosts only", {name for name in totals if not name.endswith(" host")}),
        ("Production", {"Notices", "Moomux tests"}),
    ):
        counts = [sum(value[i] for group, value in totals.items() if group not in excluded)
                  for i in range(2)]
        added, deleted = [sum(value[i] for group, value in churn.items() if group not in excluded)
                          for i in range(2)]
        print(f"{label:15} {counts[0]:+5} {counts[1]:+5} {added:5} {deleted:5}")


def git_paths(root, command, paths):
    output = subprocess.check_output(["git", "-C", str(root), *command, "--", *paths])
    return set(filter(None, output.decode().split("\0")))


def audit_paths(root, roots, overlays):
    paths = git_paths(root, ("diff", "--name-only", "--no-renames", "-z", BASE[root]), roots)
    paths |= git_paths(root, ("ls-files", "--others", "--exclude-standard", "-z"), roots)
    for overlay in overlays:
        directory = snapshot_dir(root, overlay)
        paths |= {str(path.relative_to(directory)) for path in directory.rglob("*")
                  if path.is_file()}
        paths |= deleted_names(directory)
    return sorted(path for path in paths if any(path == prefix or path.startswith(prefix + "/")
                                                for prefix in roots))


def changed_paths(root, *overlays, extra=()):
    paths = set(audit_paths(root, HOST_PATHS, overlays)).union(extra)
    source = {".c", ".cpp", ".css", ".go", ".h", ".html", ".js", ".json", ".mjs", ".py",
              ".kt", ".rs", ".sh", ".swift", ".toml", ".ts", ".vue", ".xml"}
    for path in sorted(paths):
        if path.startswith("ui/vendor/") or Path(path).name in {"Cargo.lock", "package-lock.json"}:
            continue
        if path not in {"desktop", "THIRD_PARTY_NOTICES.md"} and Path(path).suffix not in source:
            continue
        if path.startswith("tests/"):
            group = "MergeRight tests" if root == MR else "Moomux tests"
        elif path == "THIRD_PARTY_NOTICES.md":
            group = "Notices"
        elif path in {"desktop", "src-tauri/build.rs"} or path.startswith(("tools/", "Scripts/")):
            group = "MergeRight build" if root == MR else "Moomux build"
        else:
            group = "MergeRight host" if root == MR else "Moomux host"
        yield group, path


def shared_paths(*overlays):
    for name in audit_paths(MR, (str(SHARED),), overlays):
        path = Path(name)
        if {"node_modules", "dist", "vendor", ".build"}.intersection(path.parts):
            continue
        if path.name in {".gitignore", "package.json"} or path.name.startswith("vite.config."):
            yield "Shared build", str(path)
        elif path.suffix in {".js", ".mjs", ".vue", ".ts"}:
            yield "Shared adapter", str(path)
        elif path.suffix == ".css":
            yield "Shared theme", str(path)


def edits(before, after):
    old, new = [[(i, line) for i, line in enumerate(text.splitlines(), 1) if line.strip()]
                for text in (before, after)]
    matcher = SequenceMatcher(None, [line for _, line in old], [line for _, line in new], autojunk=False)
    for operation, start, end, new_start, new_end in matcher.get_opcodes():
        if operation != "equal":
            yield old[start:end], new[new_start:new_end]


def line_changes(before, after):
    changes = list(edits(before, after))
    return sum(len(new) for _, new in changes), sum(len(old) for old, _ in changes)


def compare_overlay(title, overlay, scopes, *, expected_prior=None):
    print(f"\n{title}")
    print(f"{'Group':15} {'Path':56} {'Base':>5} {'Prior':>5} {'Now':>5} "
          f"{'Added':>5} {'Del':>5} {'Net':>5} {'All':>5} Prior / Now SHA256 prefixes")
    groups = defaultdict(lambda: [0, 0, 0, 0])
    for root, paths in scopes:
        for group, name in paths:
            base = base_text(root, name)
            prior = overlay_text(root, name, overlay, base)
            now = current_text(root, name)
            if base == prior == now:
                continue
            added, deleted = line_changes(prior, now)
            base_count, prior_count, now_count = map(lines, (base, prior, now))
            assert added - deleted == now_count - prior_count, name
            for index, value in enumerate((added, deleted, prior_count - base_count, now_count - base_count)):
                groups[group][index] += value
            if prior == now:
                continue
            hashes = " / ".join(hashlib.sha256(text.encode()).hexdigest()[:12] for text in (prior, now))
            print(f"{group:15} {name:56} {base_count:5} {prior_count:5} {now_count:5} "
                  f"{added:5} {deleted:5} {added - deleted:+5} {now_count - base_count:+5} {hashes}")

    production = [sum(value[i] for group, value in groups.items()
                      if not group.endswith(" tests") and group != "Notices") for i in range(4)]
    if expected_prior is not None:
        assert production[2] == expected_prior, (
            f"Expected {expected_prior:+d} production lines in the prior wave; found {production[2]:+d}"
        )
    print("\nGroup totals (added, deleted, marginal net, prior vs git, current vs git)")
    for group, (added, deleted, prior, now) in (*groups.items(), ("Production", production)):
        print(f"{group:15} {added:5} {deleted:5} {added - deleted:+5} {prior:+5} {now:+5}")
    return production[3]


def historical_estimates():
    print("\nHISTORICAL MENU ONLY (Cut = hypothetical desktop cutover)")
    print(f"{'Group':15} {'Path':49} {'Base':>4} {'Now':>4} {'Cut':>4} "
          f"{'Now−B':>5} {'Cut−N':>5} {'Cut−B':>5} {'Added':>5} {'Del':>5} Current SHA256 prefix")
    row("MergeRight host", MR, "ui/app.js", mr_app, menu_only=mr_menu_app)
    row("MergeRight host", MR, "ui/inbox-actions.js", mr_actions)
    row("MergeRight host", MR, "ui/app.css", mr_css)
    row("Moomux host", MX, "ui/mac-row-menu.js", mx_menu)
    row("Moomux host", MX, "ui/pilot-row-menu.js", mx_pilot)
    row("Moomux host", MX, "ui/mac-row-menu.css", mx_css)
    row("Moomux host", MX, "ui/app.js", mx_guards, menu_only=mx_menu_app)
    row("Moomux host", MX, "ui/mac-session-commands.js", mx_guards)
    row("Moomux host", MX, "native/ghostty/Sources/MoomuxGhostty/Pane.swift")
    row("Shared adapter", MR, "pilots/row-menu/menu.js", menu_only=menu_entry)
    row("Shared theme", MR, "pilots/row-menu/menu.css")
    for file in ("vite.config.js", "package.json", ".gitignore"):
        row("Shared build", MR, f"pilots/row-menu/{file}")
    row("Moomux build", MX, "tools/build-about.mjs")
    row("Notices", MR, "THIRD_PARTY_NOTICES.md")
    row("Moomux tests", MX, "tests/ui-mac-context-links.test.mjs")
    row("Moomux tests", MX, "tests/ui-mac-row-menu-pilot.test.mjs")
    print_totals()

    totals.clear()
    churn.clear()
    print("\nHISTORICAL REFRESH MARGINAL (Base = menu-only; Cut = remove opt-out)")
    row("MergeRight host", MR, "ui/app.js", menu_only=mr_menu_app, marginal=True)
    row("MergeRight host", MR, "ui/pilot-toolbar-refresh.js", no_refresh_toggle,
        menu_only=lambda _: "", marginal=True)
    row("Moomux host", MX, "ui/app.js", menu_only=mx_menu_app, marginal=True)
    row("Moomux host", MX, "ui/pilot-toolbar-refresh.js", no_refresh_toggle,
        menu_only=lambda _: "", marginal=True)
    for file in ("mac-toolbar.js", "mac-toolbar.css"):
        row("Moomux host", MX, f"ui/{file}", menu_only=lambda _, file=file: base_text(MX, f"ui/{file}"),
            marginal=True)
    row("Shared adapter", MR, "pilots/row-menu/menu.js", menu_only=menu_entry, marginal=True)
    row("Shared adapter", MR, "pilots/row-menu/toolbar-refresh.js", menu_only=lambda _: "", marginal=True)
    row("Moomux tests", MX, "tests/ui-toolbar-refresh-pilot.test.mjs", menu_only=lambda _: "", marginal=True)
    print_totals()


def bundle_sizes():
    print("\nGENERATED ENTRY (uncompressed bytes; excluded from production lines)")
    if args.pre_confirm:
        prior = args.pre_confirm.parent / "two-controls.js"
        if prior.is_file():
            print(f"{'Desktop menu + Refresh':24} {prior.stat().st_size:8}")
    prior = (args.expansion / "menu.js").read_bytes() if args.expansion else None
    if prior is not None:
        print(f"{'Before expansion':24} {len(prior):8} SHA256 {hashlib.sha256(prior).hexdigest()[:12]}")
    for label, root in (("MergeRight", MR), ("Moomux", MX)):
        bundle = root / "ui/vendor/row-menu/menu.js"
        if bundle.is_file():
            data = bundle.read_bytes()
            change = f" ({len(data) - len(prior):+d} vs expansion baseline)" if prior is not None else ""
            print(f"{label:24} {len(data):8} SHA256 {hashlib.sha256(data).hexdigest()[:12]}{change}")


EXPANSION_FLOWS = ("Forget Computer", "Batch actions", "Common", "Concurrent work", "Unassigned")


def expansion_text(root, name):
    if root == MX and name.startswith("ui/"):
        return file_text(args.expansion / name)
    if root == MR and name in {str(SHARED / "confirm-action.js"), str(SHARED / "confirm-action.css")}:
        return file_text(args.expansion / Path(name).name)
    return overlay_text(root, name, args.expansion_context, base_text(root, name))


def patch_churn(patch):
    """Count nonblank physical additions/deletions as written in a Git patch."""
    paths = {}
    in_hunk = False
    for line in patch.read_text().splitlines():
        if line.startswith("diff --git "):
            name = line.split(" b/", 1)[1]
            paths[name] = [0, 0]
            in_hunk = False
        elif line.startswith("@@ "):
            in_hunk = True
        elif in_hunk and line.startswith(("+", "-")) and line[1:].strip():
            paths[name][line.startswith("-")] += 1
    return paths


def expansion_patch_audit(prior_net):
    forget = MR / SHARED / "moomux-forget.patch"
    batch = MR / SHARED / "moomux-batch-confirm.patch"
    after = args.expansion_patch_result
    print("\nISOLATED EXPANSION (Forget → Batch host patches + frozen shared post-Batch source)")
    print(f"{'Flow':16} {'Category':16} {'Added':>5} {'Del':>5} {'Net':>5} Path")
    rows = []
    with TemporaryDirectory(prefix="replay-", dir=args.expansion_context.parent) as scratch:
        root = Path(scratch)
        subprocess.run(["git", "init", "-q", root], check=True)
        for name in patch_churn(forget).keys() | patch_churn(batch).keys():
            text = expansion_text(MX, name)
            if text:
                path = root / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(text)

        for flow, patch in (("Forget Computer", forget), ("Batch actions", batch)):
            changes = patch_churn(patch)
            before = {name: lines(file_text(root / name)) for name in changes}
            subprocess.run(["git", "-C", root, "apply", "--check", patch], check=True)
            subprocess.run(["git", "-C", root, "apply", patch], check=True)
            for name, (added, deleted) in changes.items():
                assert lines(file_text(root / name)) - before[name] == added - deleted, name
                group = ("Moomux tests" if name.startswith("tests/") else
                         "Moomux build" if name.startswith("tools/") else "Moomux host")
                rows.append((flow, group, added, deleted, name))

    for name, group in (("confirm-action.js", "Shared adapter"), ("confirm-action.css", "Shared theme")):
        added, deleted = line_changes((args.expansion / name).read_text(), (after / name).read_text())
        rows.append(("Batch actions", group, added, deleted, name))

    totals = defaultdict(lambda: [0, 0])
    for flow, group, added, deleted, name in rows:
        print(f"{flow:16} {group:16} {added:5} {deleted:5} {added - deleted:+5} {name}")
        totals[flow, group][0] += added
        totals[flow, group][1] += deleted

    print("\nIsolated expansion totals by flow and source category")
    all_added = all_deleted = 0
    for flow in ("Forget Computer", "Batch actions"):
        subtotal = [0, 0]
        groups = ("Moomux host", "Shared adapter", "Shared theme", "Moomux build", "Moomux tests")
        for group in groups:
            added, deleted = totals[flow, group]
            print(f"{flow:16} {group:16} {added:5} {deleted:5} {added - deleted:+5}")
            if group != "Moomux tests":
                subtotal[0] += added
                subtotal[1] += deleted
        added, deleted = subtotal
        all_added += added
        all_deleted += deleted
        print(f"{flow:16} {'Production':16} {added:5} {deleted:5} {added - deleted:+5}")
    production_net = all_added - all_deleted
    print(f"{'Forget + Batch':16} {'Production':16} {all_added:5} {all_deleted:5} {production_net:+5}")

    print(f"Production vs original Git: {prior_net:+d} before expansion; "
          f"{prior_net + production_net:+d} after isolated Forget + Batch")
    baseline = (args.expansion / "menu.js").read_bytes()
    result = (after / "artifact.js").read_bytes()
    print(f"Isolated bundle: {len(baseline):,} → {len(result):,} bytes ({len(result) - len(baseline):+,d}); "
          f"SHA256 {hashlib.sha256(result).hexdigest()[:12]}")


def edit_range(lines):
    if not lines:
        return "-"
    start, end = lines[0][0], lines[-1][0]
    return str(start) if start == end else f"{start}–{end}"


def expansion_audit(scopes, current_net, *, print_edits=True):
    owners = json.loads(args.expansion_flows.read_text()) if args.expansion_flows else {}
    if not isinstance(owners, dict) or not all(isinstance(flow, str) for flow in owners.values()):
        parser.error("--expansion-flows must map path or edit IDs to flow names")
    invalid = set(owners.values()) - set(EXPANSION_FLOWS)
    if invalid:
        parser.error(f"unsupported flow names: {', '.join(sorted(invalid))}")

    if print_edits:
        print("\nEXPANSION MARGINAL (supplied Moomux UI and confirmation baselines + frozen context)")
        print("Each edit ID can be reviewed against the old/new physical line ranges. Blank lines are excluded.")
    counts = defaultdict(lambda: [0, 0])
    for root, paths in scopes:
        for group, name in paths:
            prior, now = expansion_text(root, name), current_text(root, name)
            if prior == now:
                continue
            label = "Moomux" if root == MX else ("Shared" if group.startswith("Shared ") else "MergeRight")
            file_id = f"{label} {name}"
            file_owner = owners.pop(file_id, "Unassigned")
            if print_edits:
                print(f"\n{file_id} ({lines(prior)} → {lines(now)} nonblank lines)")
            for old, new in edits(prior, now):
                fingerprint = hashlib.sha256(json.dumps([old, new]).encode()).hexdigest()[:12]
                edit_id = f"{file_id}@{fingerprint}"
                flow = owners.pop(edit_id, file_owner)
                added, deleted = counts[flow, group]
                counts[flow, group] = [added + len(new), deleted + len(old)]
                if print_edits:
                    print(f"  +{len(new):<4} -{len(old):<4} {edit_range(old):>10} → {edit_range(new):<10} "
                          f"{flow:16} {edit_id}")

    if owners:
        parser.error(f"stale expansion edit IDs: {', '.join(sorted(owners))}")
    if not print_edits:
        return current_net - sum(added - deleted for (_, group), (added, deleted) in counts.items()
                                 if not group.endswith(" tests") and group != "Notices")
    print("\nExpansion totals by flow and source category")
    print(f"{'Flow':16} {'Category':18} {'Added':>5} {'Del':>5} {'Net':>5}")
    all_added = all_deleted = 0
    for flow in EXPANSION_FLOWS:
        production = [0, 0]
        for (owner, group), (added, deleted) in sorted(counts.items()):
            if owner != flow:
                continue
            print(f"{flow:16} {group:18} {added:5} {deleted:5} {added - deleted:+5}")
            if not group.endswith(" tests") and group != "Notices":
                production[0] += added
                production[1] += deleted
        added, deleted = production
        all_added += added
        all_deleted += deleted
        print(f"{flow:16} {'Production':18} {added:5} {deleted:5} {added - deleted:+5}")
    expansion_net = all_added - all_deleted
    print(f"{'All changes':16} {'Production':18} {all_added:5} {all_deleted:5} {expansion_net:+5}")
    print(f"Production vs original Git: {current_net - expansion_net:+d} before expansion; {current_net:+d} current")


overlays = [overlay for overlay in (args.pre_confirm, args.desktop_hosts) if overlay]
host_scopes = [(root, list(changed_paths(root, *overlays))) for root in (MR, MX)]
scopes = [*host_scopes, (MR, list(shared_paths(*overlays)))]
actual_net = compare_overlay("ACTUAL WORKING TREES VS ORIGINAL GIT BASELINES", None, scopes)
if args.pre_confirm:
    compare_overlay("AFTER MENU + REFRESH (Prior = two controls; Base = git)",
                    args.pre_confirm, scopes, expected_prior=414)
if args.desktop_hosts:
    compare_overlay("HOSTS AFTER DESKTOP CHECKPOINT (shared files excluded)",
                    args.desktop_hosts, host_scopes)
if args.expansion:
    prior_ui = {str(path.relative_to(args.expansion)) for path in (args.expansion / "ui").rglob("*")
                if path.is_file()}
    prior_net = expansion_audit([
        (MR, changed_paths(MR, args.expansion_context)),
        (MX, changed_paths(MX, args.expansion_context, extra=prior_ui)),
        (MR, shared_paths(args.expansion_context)),
    ], actual_net, print_edits=not args.expansion_patch_result)
    if args.expansion_patch_result:
        expansion_patch_audit(prior_net)
bundle_sizes()
if args.historical:
    historical_estimates()
