# SPDX-License-Identifier: MIT
"""Summarize a student roster comparison for the GitHub Actions job summary."""

import argparse
import json
from pathlib import Path

from tools import update_student_gacha_roster as roster


def _by_name(content: bytes) -> dict[str, roster.StudentRow]:
    # The Wiki text allowlist excludes newlines, mentions, backticks and table delimiters.
    rows = roster._validate_roster(json.loads(content, object_pairs_hook=roster._unique_object))
    return {row["name"]: row for row in rows}


def _details(row: roster.StudentRow | None) -> str:
    return "—" if row is None else f"`{row['school']}` ★{row['rarity']}"


def roster_report(before: bytes, after: bytes) -> str:
    """Return a Markdown summary without exposing either side of a secret entry."""
    old, new = _by_name(before), _by_name(after)
    lines = [
        "## 生徒募集の名簿照合",
        "",
        f"更新前 {len(old)}件 → 更新後 {len(new)}件",
        "",
    ]
    if old == new:
        return "\n".join([*lines, "変更なし", ""])

    added = new.keys() - old.keys()
    removed = old.keys() - new.keys()
    renamed = {
        previous: current
        for previous, current in roster.confirmed_renames().items()
        if previous in removed and current in added
    }
    added.difference_update(renamed.values())
    removed.difference_update(renamed)
    changed = {name for name in old.keys() & new.keys() if old[name] != new[name]}
    lines.append(f"追加{len(added)}件、削除{len(removed)}件、変更{len(changed)}件")
    if renamed:
        lines.append(f"改名{len(renamed)}件")
    details = []
    hidden = 0
    for previous, current in sorted(renamed.items()):
        first, last = old[previous], new[current]
        if first["rarity"] == 4 or last["rarity"] == 4:
            hidden += 1
            continue
        details.append(
            f"| 改名 | `{previous}` → `{current}` | {_details(first)} | {_details(last)} |"
        )
    for action, names in (("追加", added), ("削除", removed), ("変更", changed)):
        for name in sorted(names):
            previous, current = old.get(name), new.get(name)
            if any(row and row["rarity"] == 4 for row in (previous, current)):
                hidden += 1
                continue
            details.append(f"| {action} | `{name}` | {_details(previous)} | {_details(current)} |")
    if details:
        lines.extend(
            [
                "",
                "| 区分 | 生徒名 | 更新前の学校・レア度 | 更新後の学校・レア度 |",
                "| --- | --- | --- | --- |",
                *details,
            ]
        )
    if hidden:
        lines.extend(["", f"★4を含む{hidden}件の詳細は非公開です。"])
    return "\n".join([*lines, ""])


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("before", type=Path)
    parser.add_argument("after", type=Path)
    args = parser.parse_args()

    after = roster._read_limited(args.after, roster.MAX_ROSTER_BYTES)
    try:
        before = roster._read_limited(args.before, roster.MAX_ROSTER_BYTES)
        report = roster_report(before, after)
    except (ValueError, RecursionError) as _:
        # Only a legacy baseline can be skipped. A malformed candidate must stop publication.
        _by_name(after)
        report = "更新前の名簿が現行の形式に合わないため、差分を比較できません。\n"
    print(report, end="")


if __name__ == "__main__":
    main()
