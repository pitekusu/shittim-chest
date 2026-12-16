# SPDX-License-Identifier: MIT
"""Render one public Discord notice from two complete student recruitment rosters."""

import json

from shittim_chest.student_roster import (
    MAX_ROSTER_BYTES,
    SCHOOL_NAMES,
    StudentRow,
    unique_roster_object,
    validate_roster,
)

_MAX_UNITS = 2_000


def _roster(data: bytes) -> dict[str, StudentRow]:
    if not isinstance(data, bytes) or not 1 <= len(data) <= MAX_ROSTER_BYTES:
        raise ValueError("invalid_roster_size")
    try:
        rows = validate_roster(
            json.loads(data.decode("utf-8"), object_pairs_hook=unique_roster_object)
        )
    except (ValueError, RecursionError) as _:
        raise ValueError("invalid_roster_data") from None
    return {row["name"]: row for row in rows}


def _render(changes: dict[str, list[str]], secret: bool) -> str | None:
    entries = [
        (f"\n**{category}**　" if index == 0 else "、") + text
        for category, items in changes.items()
        for index, text in enumerate(items)
    ]
    if not entries and not secret:
        return None
    message = "**生徒募集の名簿を更新しました。**\n"
    note = "\n★4の生徒に関する変更内容は非公開です。" if secret else ""
    # Reserve room for the omitted count and never cut a name or a change in half.
    for index, entry in enumerate(entries):
        remaining = len(entries) - index - 1
        suffix = f"\nほか{remaining}件" if remaining else ""
        if len((message + entry + suffix + note).encode("utf-16-le")) > 2 * _MAX_UNITS:
            message += f"\nほか{remaining + 1}件"
            break
        message += entry
    return message + note


def roster_announcement(
    before: bytes, after: bytes, *, renames: tuple[tuple[str, str], ...] = ()
) -> str | None:
    """Use only confirmed one-to-one renames, never similar names or row positions."""
    old, new = _roster(before), _roster(after)
    added, removed = new.keys() - old.keys(), old.keys() - new.keys()
    previous_names: dict[str, str] = {}
    for pair in renames:
        if (
            not isinstance(pair, tuple)
            or len(pair) != 2
            or not all(isinstance(name, str) for name in pair)
            or pair[0] not in removed
            or pair[1] not in added
        ):
            raise ValueError("invalid_roster_rename")
        previous, current = pair
        previous_names[current] = previous
        removed.remove(previous)
        added.remove(current)

    changes: dict[str, list[str]] = {
        "新規追加": [],
        "改名": [],
        "レアリティ変更": [],
        "所属変更": [],
        "削除": [],
    }
    secret = False
    for category, names, roster in (("新規追加", added, new), ("削除", removed, old)):
        for name in sorted(names):
            if roster[name]["rarity"] == 4:
                secret = True
            else:
                changes[category].append(name)
    for name in sorted(new.keys() - added):
        first, last = old[previous_names.get(name, name)], new[name]
        # A Wiki switch from a full school name to its short name is not a transfer.
        previous_school = SCHOOL_NAMES.get(first["school"], first["school"])
        current_school = SCHOOL_NAMES.get(last["school"], last["school"])
        renamed = first["name"] != name
        reranked = first["rarity"] != last["rarity"]
        if not renamed and not reranked and previous_school == current_school:
            continue
        if 4 in (first["rarity"], last["rarity"]):
            secret = True
            continue
        if renamed:
            changes["改名"].append(f"{first['name']} → {name}")
        if reranked:
            changes["レアリティ変更"].append(f"{name}★{first['rarity']} → ★{last['rarity']}")
        # Confirmed renames can include an affiliation correction in the same migration.
        if not renamed and previous_school != current_school:
            changes["所属変更"].append(f"{name} → {last['school']}")
    return _render(changes, secret)
