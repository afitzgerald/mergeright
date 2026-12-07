"""Count nonblank handwritten lines in selected before/after source files."""

import argparse
from collections import Counter
from difflib import SequenceMatcher
from pathlib import Path
import re


def source_lines(spec, category):
    if spec == "-":
        return []
    path, _, line_range = spec.partition("#")
    path = Path(path)
    lines = path.read_text().splitlines()
    if line_range:
        start, end = map(int, line_range.split("-"))
        if not 1 <= start <= end <= len(lines):
            raise ValueError(f"invalid line range: {spec}")
        lines = lines[start - 1:end]
    current = category
    result = []
    for line in lines:
        if path.suffix == ".vue":
            opening = re.match(r"^<(script|template|style)(?:\s|>)", line)
            if opening:
                current = opening.group(1)
        if line.strip():
            result.append((current, line))
        if path.suffix == ".vue" and re.match(r"^</(?:script|template|style)>", line):
            current = category
    return result


def compare(before, after):
    matcher = SequenceMatcher(None, before, after, autojunk=False)
    added, deleted = Counter(), Counter()
    for change, old_start, old_end, new_start, new_end in matcher.get_opcodes():
        if change != "equal":
            deleted.update(category for category, _ in before[old_start:old_end])
            added.update(category for category, _ in after[new_start:new_end])
    return added, deleted


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "files", nargs="+", metavar="CATEGORY:BEFORE:AFTER",
        help="use '-' for an absent file or 'file#START-END' for an inclusive line range. "
             "SFC blocks override the category",
    )
    args = parser.parse_args()
    added, deleted, prior, current = Counter(), Counter(), Counter(), Counter()
    for spec in args.files:
        category, old_path, new_path = spec.split(":", 2)
        before = source_lines(old_path, category)
        after = source_lines(new_path, category)
        file_added, file_deleted = compare(before, after)
        added.update(file_added)
        deleted.update(file_deleted)
        prior.update(group for group, _ in before)
        current.update(group for group, _ in after)
        print(f"{sum(file_added.values()):5} {sum(file_deleted.values()):5}  {old_path} → {new_path}")

    print(f"\n{'Category':12} {'Before':>7} {'After':>7} {'Added':>7} {'Deleted':>7} {'Net':>7}")
    for group in [*sorted(prior.keys() | current.keys()), "Total"]:
        old, new, plus, minus = (
            sum(counter.values()) if group == "Total" else counter[group]
            for counter in (prior, current, added, deleted)
        )
        print(f"{group:12} {old:7} {new:7} {plus:7} {minus:7} {new - old:+7}")


if __name__ == "__main__":
    main()
