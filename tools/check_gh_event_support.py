#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Compare the published Event Streams table with the gh event listen command reference."""

from __future__ import annotations

import argparse
import os
import re
import sys
import urllib.request
from collections.abc import Sequence
from http.client import HTTPException
from pathlib import Path

from tools.check_tool_versions import LOOKUP_ERRORS, MAX_RESPONSE_BYTES, fetch_latest_release_tag

CHECK_ERRORS = (*LOOKUP_ERRORS, HTTPException)
ARTICLE = "/en/integrations/how-tos/using-github-event-streams"
DOCS = f"https://docs.github.com{ARTICLE}"
MANUAL = "https://cli.github.com/manual/gh_event_listen"
EVENT_ID = r"com\.github\.(?:[a-z][a-z0-9_-]*\.)+v[1-9][0-9]*"
# Read the advertised types, not example commands, changelog text or webhook names.
API_ROW = re.compile(rf"^\s*\|\s*`({EVENT_ID})`\s*\|\s*([^|\n]+)\|", re.MULTILINE)
CLI_ITEM = re.compile(rf"<li>\s*<code(?:\s[^>]*)?>({EVENT_ID})</code>")
TARGETS = {
    "main-ci": "main の CI・Records CI・CodeQL の完了",
    "approval": "本番リリースの環境承認待ち",
    "release": "Records Release・Production Release の完了",
}


def _read(url: str) -> str:
    # Only public documentation, never pass the job's GitHub credentials.
    with urllib.request.urlopen(url, timeout=20) as response:  # noqa: S310 - fixed HTTPS URLs
        data = response.read(MAX_RESPONSE_BYTES + 1)
    if len(data) > MAX_RESPONSE_BYTES:
        raise ValueError("documentation exceeds the size limit")
    return data.decode("utf-8")


def targets(event: str, when: str) -> set[str]:
    """Classify the subject and transition separately. A job ending need not end a run."""
    name = event.rsplit(".v", 1)[0].replace("-", ".").replace("_", ".")
    description = when.lower()
    if "pull.request" in name or "merge.group" in name or "pull request" in description:
        return set()

    match = re.search(
        r"\.(workflow\.run|workflow\.job|check\.suite|deployment|environment)\.(.+)", name
    )
    if not match:
        return set()
    subject, action = match.groups()
    changes = action in {"status.changed", "state.changed"}
    waiting = action.endswith(("waiting", "pending", "requested")) or (
        changes and re.search(r"\b(?:waits?|waiting|awaits?|pending|requires?)\b", description)
    )
    approval = "approval" in action or re.search(r"\b(?:approvals?|reviewers?)\b", description)
    result: set[str] = set()
    if subject != "check.suite" and waiting and approval:
        result.add("approval")

    completed = action in {"completed", "finished", "concluded"} or (
        changes
        and re.search(
            r"\b(?:completes?|completed|completion|concludes?|finishes|finished)\b", description
        )
    )
    if not completed or subject not in {"workflow.run", "check.suite"}:
        return result
    # Unrestricted workflow runs cover both push and workflow_dispatch.
    push = re.search(r"\bpush(?:es|ed)?\b", description)
    dispatch = re.search(r"\b(?:workflow_dispatch|manually)\b", description)
    if push or not dispatch:
        result.add("main-ci")
    if subject == "workflow.run" and (dispatch or not push):
        result.add("release")
    return result


def report(article: str, manual: str, history: str) -> str:
    rows = dict(API_ROW.findall(article))
    cli = set(CLI_ITEM.findall(manual))
    if not rows or not cli:
        raise ValueError("missing event list")

    # Only validated event IDs leave the parser. Never forward upstream prose to an Issue.
    unmatched = rows.keys() ^ cli
    if unmatched:
        print("片方の資料にのみ掲載されているため通知を保留します。")
        print("、".join(f"`{e}`" for e in sorted(unmatched)) + "\n")

    available: dict[str, set[str]] = {key: set() for key in TARGETS}
    for event in rows.keys() & cli:
        for key in targets(event, rows[event]):
            available[key].add(event)

    additions = []
    for key, label in TARGETS.items():
        marker = f"<!-- gh-event-listen:{key} -->"
        if not available[key]:
            print(f"- {label}　対応を示す共通のイベントを確認できませんでした。")
        elif marker in history:
            print(f"- {label}　通知済みです。")
        else:
            types = "、".join(f"`{event}`" for event in sorted(available[key]))
            additions.append(f"- **{label}**　{types} {marker}")
    if not additions:
        return ""

    tag = fetch_latest_release_tag("cli/cli", os.environ.get("GH_TOKEN"))
    return "\n".join(
        [
            f"[GitHub Event Streams のイベント一覧]({DOCS}#event-types)と"
            f"[`gh event listen` のマニュアル]({MANUAL})に、次の通知が掲載されました。",
            "",
            *additions,
            "",
            f"[確認時の CLI 安定版 {tag}](https://github.com/cli/cli/releases/tag/{tag})",
            "",
            "公式資料の照合結果です。次回の通常の CI・配信で、購読権限と対象 SHA・実行 ID・"
            "再実行回の対応を確認してください。本番での受信は未検証です。",
            "",
        ]
    )


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--comment-file", required=True, type=Path)
    args = parser.parse_args(argv)
    print("\n## `gh event listen` の対応確認 #1034\n")
    try:
        comment = report(
            _read(f"https://docs.github.com/api/article/body?pathname={ARTICLE}"),
            _read(MANUAL),
            sys.stdin.read(),
        )
        args.comment_file.write_text(comment, encoding="utf-8")
        if comment:
            print(comment)
    except CHECK_ERRORS:
        print("公式資料の取得または照合に失敗したため、未確認です。")
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
