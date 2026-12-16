# SPDX-License-Identifier: MIT
"""Treat the roster branch as a single data file. Only main supplies executable code."""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import subprocess
from pathlib import Path
from shutil import which
from typing import Any

from tools import update_student_gacha_roster as roster
from tools.student_roster_report import roster_report

REPO = "pitekusu/shittim-chest"
BRANCH = "student-gacha-roster"
ROSTER_PATH = roster.ROSTER_PATH
ROSTER = ROSTER_PATH.relative_to(ROSTER_PATH.parents[2]).as_posix()
UPDATE = "student-gacha-roster-update.yml"
RELEASE = "student-gacha-roster-release.yml"


def api(endpoint: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
    gh = which("gh")
    if gh is None:
        raise RuntimeError("GitHub CLI is unavailable")
    result = subprocess.run(  # noqa: S603 - fixed repository and validated paths
        [
            gh,
            "api",
            f"repos/{REPO}/{endpoint}",
            "-H",
            "X-GitHub-Api-Version: 2026-03-10",
            *(("--method", "PUT", "--input", "-") if body is not None else ()),
        ],
        input=json.dumps(body) if body is not None else None,
        capture_output=True,
        text=True,
        timeout=45,
        check=True,
    )
    return json.loads(result.stdout)


def commit_sha(value: str) -> str:
    if not isinstance(value, str) or not re.fullmatch("[0-9a-f]{40}", value):
        raise ValueError("invalid GitHub object SHA")
    return value


def head(branch: str) -> str:
    return commit_sha(api(f"git/ref/heads/{branch}")["object"]["sha"])


def decode(content: bytes) -> list[roster.StudentRow]:
    if len(content) > roster.MAX_ROSTER_BYTES:
        raise ValueError("roster too large")
    rows = roster._validate_roster(json.loads(content, object_pairs_hook=roster._unique_object))
    if roster._serialize(rows) != content:
        raise ValueError("noncanonical roster")
    return rows


def read_roster(sha: str) -> tuple[str, bytes]:
    tree = api(f"git/trees/{commit_sha(sha)}?recursive=1")
    # The entire branch is data. Reject symlinks, submodules and unrelated files.
    expected = {
        ("data", "040000", "tree"),
        ("data/student-gacha", "040000", "tree"),
        (ROSTER, "100644", "blob"),
    }
    entries = tree["tree"]
    if (
        tree["truncated"] is not False
        or len(entries) != len(expected)
        or {(e["path"], e["mode"], e["type"]) for e in entries} != expected
    ):
        raise ValueError("the protected branch must contain only the roster JSON")
    entry = next(e for e in entries if e["path"] == ROSTER)
    if not 0 < entry["size"] <= roster.MAX_ROSTER_BYTES:
        raise ValueError("invalid roster size")
    blob = commit_sha(entry["sha"])
    source = api(f"git/blobs/{blob}")
    if source["encoding"] != "base64" or source["sha"] != blob:
        raise ValueError("unexpected GitHub blob")
    content = base64.b64decode(source["content"])
    decode(content)
    return blob, content


def check_transition(before: bytes, after: bytes) -> list[tuple[str, str]]:
    """Repeat deletion and downgrade checks against the actual S3 baseline, even on recovery."""
    old = {row["name"]: row for row in decode(before)}
    new = {row["name"]: row for row in decode(after)}
    approved = roster.confirmed_renames()
    pairs: list[tuple[str, str]] = []
    if any("水着" in key for key in new):
        raise ValueError("excluded name in roster")
    if {k: v for k, v in old.items() if v["rarity"] == 4} != {
        k: v for k, v in new.items() if v["rarity"] == 4
    }:
        raise ValueError("the automated update cannot modify secret entries")
    for name, row in old.items():
        if "水着" in name:
            continue
        target = name
        if name not in new:
            target = approved.get(name, "")
            if target not in new or target in old:
                raise ValueError("unconfirmed deletion or rename")
            pairs.append((name, target))
        if row["rarity"] > 0 and new[target]["rarity"] == 0:
            raise ValueError("unexpected playable student downgrade")
    return pairs


def summary(markdown: str) -> None:
    with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a", encoding="utf-8") as stream:
        print(markdown, file=stream)


def output(name: str, value: str) -> None:
    with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as stream:
        print(f"{name}={value}", file=stream)


def compare(candidate: Path) -> None:
    base = head(BRANCH)
    _, original = read_roster(base)
    previous = decode(original)
    updated = roster._serialize(
        roster.update_roster(previous, roster._fetch("キャラクター一覧"), roster._fetch("NPC一覧"))
    )
    check_transition(original, updated)
    summary(roster_report(original, updated))
    if original != updated:
        candidate.write_bytes(updated)
        summary("更新候補です。配信ジョブで本番反映と通知結果を確認してください。")
    # No diff in Git does not prove a previous publish or notification succeeded.
    output("base", base)
    output("digest", hashlib.sha256(updated).hexdigest())
    output("changed", str(original != updated).lower())


def verified(content: bytes, digest: str) -> None:
    if hashlib.sha256(content).hexdigest() != digest:
        raise ValueError("candidate changed after comparison")


def commit(candidate: Path, base: str, digest: str) -> None:
    updated = candidate.read_bytes()
    verified(updated, digest)
    if head("main") != os.environ["GITHUB_SHA"] or head(BRANCH) != commit_sha(base):
        raise ValueError("main or the roster advanced after comparison")
    blob, original = read_roster(base)
    if original == updated:
        raise ValueError("empty roster update")
    check_transition(original, updated)
    # The Contents API checks the previous blob. Never retry a write after an ambiguous result.
    result = api(
        f"contents/{ROSTER}",
        {
            "branch": BRANCH,
            "sha": blob,
            "message": "生徒募集の名簿を更新する",
            "content": base64.b64encode(updated).decode("ascii"),
        },
    )
    sha = commit_sha(result["commit"]["sha"])
    if head(BRANCH) != sha or read_roster(sha)[1] != updated:
        raise ValueError("roster commit verification failed")
    summary(f"[名簿の更新を確認しました](https://github.com/{REPO}/commit/{sha})")


def prepare(candidate: Path, digest: str) -> None:
    sha = head(BRANCH)
    _, content = read_roster(sha)
    verified(content, digest)
    candidate.write_bytes(content)
    output("commit", sha)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", choices=("compare", "commit", "prepare", "validate-publication"))
    parser.add_argument("files", nargs="*", type=Path)
    args = parser.parse_args()
    if args.stage == "validate-publication":
        if len(args.files) != 2:
            parser.error("previous and current roster are required")
        pairs = check_transition(
            *(roster._read_limited(p, roster.MAX_ROSTER_BYTES) for p in args.files)
        )
        print(base64.b64encode(json.dumps(pairs, ensure_ascii=False).encode()).decode())
        return
    sha = commit_sha(os.environ["GITHUB_SHA"])
    allowed = {f"{REPO}/.github/workflows/{UPDATE}@refs/heads/main"}
    if args.stage == "prepare" and os.environ.get("GITHUB_EVENT_NAME") == "workflow_dispatch":
        allowed.add(f"{REPO}/.github/workflows/{RELEASE}@refs/heads/main")
    if (
        os.environ.get("GITHUB_REPOSITORY") != REPO
        or os.environ.get("GITHUB_REF") != "refs/heads/main"
        or os.environ.get("GITHUB_WORKFLOW_SHA") != sha
        or os.environ.get("GITHUB_WORKFLOW_REF") not in allowed
        or os.environ.get("GITHUB_EVENT_NAME") not in {"schedule", "workflow_dispatch"}
    ):
        raise RuntimeError("roster maintenance must run from the trusted main workflow")
    candidate = Path(os.environ["RUNNER_TEMP"]) / "roster-candidate.json"
    if args.stage == "compare":
        compare(candidate)
    elif args.stage == "commit":
        commit(candidate, os.environ["ROSTER_BASE"], os.environ["ROSTER_DIGEST"])
    else:
        prepare(candidate, os.environ["ROSTER_DIGEST"])


if __name__ == "__main__":
    main()
