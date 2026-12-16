#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Compare, merge and release the student roster in separate GitHub Actions steps."""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from shutil import which
from typing import Any

from tools.check_release_ci import WORKFLOW_CHECKS, latest_main_run, require_jobs
from tools.student_roster_report import roster_report
from tools.update_student_gacha_roster import ROSTER_PATH

REPO = "pitekusu/shittim-chest"
ROSTER = ROSTER_PATH.relative_to(ROSTER_PATH.parents[2]).as_posix()
BRANCH_PREFIX = "codex/student-gacha-roster/"
RELEASE = "student-gacha-roster-release.yml"
PR_WORKFLOWS = {
    "ci.yml": "CI",
    "records-ci.yml": "Records CI",
    "codeql.yml": "CodeQL",
}
REQUIRED_CHECKS = frozenset(
    (PR_WORKFLOWS[workflow], job) for workflow, jobs in WORKFLOW_CHECKS.items() for job in jobs
)
TITLE = "生徒募集の名簿を更新する"
WAIT_SECONDS = 60


def gh(*args: str, request: dict[str, Any] | None = None, pending: bool = False) -> str:
    executable = which("gh")
    if executable is None:
        raise RuntimeError("GitHub CLI is unavailable")
    result = subprocess.run(  # noqa: S603 - fixed CLI; API values are arguments or JSON
        [executable, *args],
        input=None if request is None else json.dumps(request),
        capture_output=True,
        text=True,
        check=False,
        timeout=90,
        env={**os.environ, "GH_PROMPT_DISABLED": "1", "NO_COLOR": "1"},
    )
    if pending and "no checks reported" in result.stderr.lower():
        return "[]"
    if result.returncode and not (pending and result.returncode in {1, 8} and result.stdout):
        raise RuntimeError(f"GitHub CLI failed ({args[0]}): {result.stderr.strip()}")
    return result.stdout


def api(endpoint: str, *, method: str = "GET", body: dict[str, Any] | None = None) -> Any:
    result = gh(
        "api",
        f"repos/{REPO}/{endpoint}",
        "-H",
        "X-GitHub-Api-Version: 2026-03-10",
        "--method",
        method,
        *(() if body is None else ("--input", "-")),
        request=body,
    )
    return json.loads(result) if result else None


def commit_sha(value: str) -> str:
    if re.fullmatch(r"[0-9a-f]{40}", value) is None:
        raise ValueError("invalid GitHub commit SHA")
    return value


def main_sha() -> str:
    return commit_sha(api("git/ref/heads/main")["object"]["sha"])


def read_roster(sha: str) -> tuple[str, bytes]:
    entry = api(f"contents/{ROSTER}?ref={commit_sha(sha)}")
    if entry["type"] != "file" or entry["encoding"] != "base64":
        raise RuntimeError("GitHub returned an unexpected roster entry")
    return commit_sha(entry["sha"]), base64.b64decode(entry["content"])


def summary(markdown: str) -> None:
    with Path(os.environ["GITHUB_STEP_SUMMARY"]).open("a", encoding="utf-8") as stream:
        print(markdown, file=stream)


def output(name: str, value: str) -> None:
    with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as stream:
        print(f"{name}={value}", file=stream)


def compare(candidate: Path) -> None:
    original = ROSTER_PATH.read_bytes()
    candidate.write_bytes(original)
    subprocess.run(  # noqa: S603 - use the trusted main updater before issuing a write token
        [sys.executable, "-m", "tools.update_student_gacha_roster", "--roster", str(candidate)],
        check=True,
        timeout=150,
    )
    updated = candidate.read_bytes()
    report = roster_report(original, updated)
    summary(report)
    if original == updated:
        output("changed", "false")
        return
    summary("上記は更新候補です。本番への反映結果は名簿配信の実行結果に表示します。")
    output("digest", hashlib.sha256(updated).hexdigest())
    output("changed", "true")


def find_pr(branch: str) -> int | None:
    matches = api(f"pulls?state=all&base=main&head=pitekusu:{branch}")
    if len(matches) > 1:
        raise RuntimeError("more than one PR matches the roster branch")
    return matches[0]["number"] if matches else None


def prepare(state: dict[str, Any], updated: bytes) -> int:
    branch, base = state["branch"], commit_sha(state["base"])
    if not re.fullmatch(r"codex/student-gacha-roster/[0-9a-f]{12}-[0-9a-f]{16}", branch):
        raise ValueError("invalid roster branch")
    existing = find_pr(branch)
    if existing is not None:
        return existing
    if main_sha() != base:
        raise RuntimeError("main advanced during comparison, run the update on current main")
    refs = api(f"git/matching-refs/heads/{branch}")
    ref = f"refs/heads/{branch}"
    matching = [item for item in refs if item["ref"] == ref]
    head = commit_sha(matching[0]["object"]["sha"]) if matching else None
    if head is None:
        api("git/refs", method="POST", body={"ref": ref, "sha": base})
        head = base
    if head == base:
        api(
            f"contents/{ROSTER}",
            method="PUT",
            body={
                "message": TITLE,
                "content": base64.b64encode(updated).decode("ascii"),
                "branch": branch,
                "sha": state["original_blob"],
            },
        )
    elif read_roster(head)[1] != updated:
        raise RuntimeError("unrecognized content already exists on the roster branch")
    created = api(
        "pulls",
        method="POST",
        body={
            "title": f"[codex] {TITLE}",
            "head": branch,
            "base": "main",
            "body": (
                "キャラクター一覧とNPC一覧を照合し、生徒募集の名簿を更新します。\n\n"
                "- 星1かつ入手欄に◇があるキャラクターはレアリティ3とします。\n"
                "- レアリティ0のアロナとプラナは対象外です。\n"
                "- 名前に水着を含むキャラクターは対象外です。\n"
                "- 必須CIとCodeQLの成功後にsquash mergeし、名簿を配信します。\n"
            ),
        },
    )
    return created["number"]


def merge_ready(number: int, state: dict[str, Any]) -> str | None:
    pr = api(f"pulls/{number}")
    if (
        pr["head"]["ref"] != state["branch"]
        or pr["head"]["repo"]["full_name"] != REPO
        or pr["base"]["ref"] != "main"
        or pr["base"]["repo"]["full_name"] != REPO
        or pr["draft"]
    ):
        raise RuntimeError("the PR no longer matches the roster update")
    if pr["merged"]:
        # GitHub's 2026-03-10 REST response removed merge_commit_sha.
        merged_pr = json.loads(
            gh("pr", "view", str(number), "-R", REPO, "--json", "state,mergeCommit")
        )
        merge_commit = merged_pr["mergeCommit"]
        if merged_pr["state"] != "MERGED" or merge_commit is None:
            return None
        return commit_sha(merge_commit["oid"])
    if pr["state"] != "open":
        raise RuntimeError(f"roster PR #{number} was closed before merge")
    files = api(f"pulls/{number}/files?per_page=2")
    if pr["changed_files"] != 1 or [item["filename"] for item in files] != [ROSTER]:
        raise RuntimeError(f"roster PR #{number} must change exactly the roster")
    head = commit_sha(pr["head"]["sha"])
    _, data = read_roster(head)
    if hashlib.sha256(data).hexdigest() != state["digest"]:
        raise RuntimeError(f"roster PR #{number} content changed after validation")
    if pr["mergeable_state"] == "dirty":
        raise RuntimeError(f"roster PR #{number} has a merge conflict")
    if pr["mergeable_state"] == "behind":
        api(f"pulls/{number}/update-branch", method="PUT", body={"expected_head_sha": head})
        return None
    checks = json.loads(
        gh("pr", "checks", str(number), "-R", REPO, "--json", "name,bucket,workflow", pending=True)
    )
    statuses = {(check["workflow"], check["name"]): check["bucket"] for check in checks}
    passed = {check for check, status in statuses.items() if status == "pass"}
    failed = {
        f"{workflow}/{job}"
        for workflow, job in REQUIRED_CHECKS
        if statuses.get((workflow, job)) in {"fail", "cancel"}
    }
    if failed:
        raise RuntimeError(f"roster PR #{number} failed checks: {', '.join(sorted(failed))}")
    if passed >= REQUIRED_CHECKS and pr["mergeable_state"] in {"clean", "has_hooks"}:
        gh("pr", "merge", str(number), "-R", REPO, "--squash", "--match-head-commit", head)
    return None


def main_ci_passed(sha: str) -> bool:
    for workflow, checks in WORKFLOW_CHECKS.items():
        page = api(f"actions/workflows/{workflow}/runs?branch=main&head_sha={sha}&per_page=100")
        if not page["workflow_runs"] or any(
            run["status"] != "completed" for run in page["workflow_runs"]
        ):
            return False
        run = latest_main_run([page], sha)
        jobs = api(f"actions/runs/{run['id']}/attempts/{run['run_attempt']}/jobs?per_page=100")
        require_jobs([jobs], checks)
    return True


def release(state: dict[str, Any]) -> bool:
    if "run_id" not in state:
        sha = main_sha()
        if hashlib.sha256(read_roster(sha)[1]).hexdigest() != state["digest"]:
            raise RuntimeError("main contains a different roster than the merged PR")
        if not main_ci_passed(sha):
            return False
        # A failed job can be retried after the dispatch succeeded. Look up its run first.
        runs = api(
            f"actions/workflows/{RELEASE}/runs?branch=main&head_sha={sha}"
            "&event=workflow_dispatch&per_page=1"
        )["workflow_runs"]
        run_id = runs[0]["id"] if runs else None
        if run_id is None:
            run = api(
                f"actions/workflows/{RELEASE}/dispatches",
                method="POST",
                body={"ref": "main", "inputs": {"expected_sha": sha}},
            )
            run_id = run["workflow_run_id"]
        state["run_id"] = run_id
        state["dispatch_sha"] = sha
    sha = state["dispatch_sha"]
    run = api(f"actions/runs/{state['run_id']}")
    if run["status"] != "completed":
        return False
    if run["conclusion"] != "success":
        if main_sha() != sha:
            # Recheck the current main and the merged roster on the next poll.
            del state["dispatch_sha"], state["run_id"]
            return False
        raise RuntimeError(
            f"roster release failed: {run['html_url']}. "
            "Resolve the failure, rerun that workflow, and rerun the failed dispatch job."
        )
    if run["head_sha"] != sha:
        raise RuntimeError("release workflow reported success for an unexpected commit")
    summary(
        f"[名簿の配信と読み戻しに成功しました](https://github.com/{REPO}/actions/runs/{run['id']})"
    )
    return True


def merge(candidate: Path, base: str, digest: str) -> None:
    updated = candidate.read_bytes()
    if hashlib.sha256(updated).hexdigest() != digest:
        raise RuntimeError("candidate changed after comparison")
    original_blob, original = read_roster(base)
    if original != ROSTER_PATH.read_bytes() or original == updated:
        raise RuntimeError("unexpected roster base or empty update")
    state = {
        "base": base,
        "branch": f"{BRANCH_PREFIX}{base[:12]}-{digest[:16]}",
        "original_blob": original_blob,
        "digest": digest,
    }
    number = prepare(state, updated)
    summary(f"[名簿の更新 PR #{number}](https://github.com/{REPO}/pull/{number})")
    while True:
        merged = merge_ready(number, state)
        if merged is not None:
            if hashlib.sha256(read_roster(merged)[1]).hexdigest() != digest:
                raise RuntimeError("merged roster does not match the verified candidate")
            summary(f"マージ完了 [`{merged[:12]}`](https://github.com/{REPO}/commit/{merged})")
            output("digest", digest)
            return
        time.sleep(WAIT_SECONDS)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", choices=("compare", "merge", "release"))
    args = parser.parse_args()
    base = commit_sha(os.environ["GITHUB_SHA"])
    if (
        os.environ.get("GITHUB_REPOSITORY") != REPO
        or os.environ.get("GITHUB_REF") != "refs/heads/main"
        or os.environ.get("GITHUB_WORKFLOW_SHA") != base
        or os.environ.get("GITHUB_WORKFLOW_REF")
        != f"{REPO}/.github/workflows/student-gacha-roster-update.yml@refs/heads/main"
        or os.environ.get("GITHUB_EVENT_NAME") not in {"schedule", "workflow_dispatch"}
    ):
        raise RuntimeError("roster maintenance must run from the trusted main workflow")
    candidate = Path(os.environ["RUNNER_TEMP"]) / "roster-candidate.json"
    if args.stage == "compare":
        compare(candidate)
        return
    digest = os.environ["ROSTER_DIGEST"]
    if not re.fullmatch(r"[a-f0-9]{64}", digest):
        raise ValueError("invalid candidate digest")
    # Job timeouts bound both waits. A retry looks up the PR/run before writing.
    if args.stage == "merge":
        merge(candidate, base, digest)
    else:
        state = {"digest": digest}
        while not release(state):
            time.sleep(WAIT_SECONDS)


if __name__ == "__main__":
    main()
