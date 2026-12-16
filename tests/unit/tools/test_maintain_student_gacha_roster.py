# SPDX-License-Identifier: MIT
"""Verify the 15-day schedule and the gated handoff between Actions jobs."""

from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest
from tools import maintain_student_gacha_roster as roster


@pytest.mark.parametrize("oid", ("a" * 40, None))
def test_resume_merged_pr_without_rest_merge_commit_sha(
    monkeypatch: pytest.MonkeyPatch, oid: str | None
) -> None:
    branch = f"{roster.BRANCH_PREFIX}abcdefabcdef-aabbccddeeffabcd"

    def read_pull(endpoint: str) -> dict[str, object]:
        assert endpoint == "pulls/123"
        return {
            "head": {"ref": branch, "repo": {"full_name": roster.REPO}},
            "base": {"ref": "main", "repo": {"full_name": roster.REPO}},
            "draft": False,
            "merged": True,
        }

    def read_merge_commit(*args: str) -> str:
        assert args == ("pr", "view", "123", "-R", roster.REPO, "--json", "state,mergeCommit")
        return json.dumps({"state": "MERGED", "mergeCommit": {"oid": oid} if oid else None})

    monkeypatch.setattr(roster, "api", read_pull)
    monkeypatch.setattr(roster, "gh", read_merge_commit)

    assert roster.merge_ready(123, {"branch": branch}) == oid


@pytest.mark.parametrize(
    ("today", "event", "due"),
    [
        ("2026-12-16", "workflow_dispatch", True),
        ("2026-12-16", "schedule", False),
        ("2026-12-30", "schedule", False),
        ("2026-12-31", "schedule", True),
        ("2027-01-01", "schedule", False),
        ("2027-01-15", "schedule", True),
        ("2027-01-30", "schedule", True),
        ("2027-02-14", "schedule", True),
        ("2027-03-01", "schedule", True),
        ("2027-03-02", "workflow_dispatch", True),
    ],
)
def test_calendar_uses_japan_days_across_months(today: str, event: str, due: bool) -> None:
    workflow = Path(__file__).parents[3] / ".github/workflows/student-gacha-roster-update.yml"
    text = workflow.read_text()
    assert 'cron: "17 0 * * *"' in text
    script = textwrap.dedent(
        text.split('>> "$GITHUB_OUTPUT"\n', 1)[1].split("\n          PY", 1)[0]
    )
    script = script.replace(
        'datetime.now(ZoneInfo("Asia/Tokyo")).date()', f'date.fromisoformat("{today}")'
    )
    result = subprocess.run(  # noqa: S603 - run the checked-in calendar with a fixed date
        [sys.executable, "-c", script],
        capture_output=True,
        text=True,
        env={"GITHUB_EVENT_NAME": event},
        check=True,
    )
    assert result.stdout.strip() == f"due={str(due).lower()}"


def test_unchanged_roster_stops_before_token_or_pr(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    summary = tmp_path / "summary"
    output = tmp_path / "output"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
    monkeypatch.setenv("GITHUB_OUTPUT", str(output))
    monkeypatch.setattr(roster.subprocess, "run", lambda *a, **kw: None)
    roster.compare(tmp_path / "candidate")
    assert "変更なし" in summary.read_text()
    assert output.read_text() == "changed=false\n"


def test_changed_candidate_cannot_create_pr(tmp_path: Path) -> None:
    file = tmp_path / "candidate"
    file.write_bytes(b"unexpected")
    with pytest.raises(RuntimeError, match="changed after comparison"):
        roster.merge(file, "a" * 40, "b" * 64)


def test_release_checks_main_before_dispatch_and_reuses_run(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sha = "a" * 40
    state = {"digest": hashlib.sha256(b"verified").hexdigest()}
    monkeypatch.setattr(roster, "main_sha", lambda: sha)
    monkeypatch.setattr(roster, "read_roster", lambda _sha: ("b" * 40, b"other"))
    with pytest.raises(RuntimeError, match="different roster"):
        roster.release(state)
    monkeypatch.setattr(roster, "read_roster", lambda _sha: ("b" * 40, b"verified"))
    monkeypatch.setattr(roster, "main_ci_passed", lambda _sha: False)
    assert not roster.release(state)
    monkeypatch.setattr(roster, "main_ci_passed", lambda _sha: True)
    summaries: list[str] = []
    monkeypatch.setattr(roster, "summary", summaries.append)
    writes = []
    completed = False

    def api(endpoint: str, *, method: str = "GET", body: object = None) -> dict[str, object]:
        if endpoint.endswith("/dispatches"):
            assert method == "POST"
            assert endpoint == "actions/workflows/student-gacha-roster-release.yml/dispatches"
            assert body == {"ref": "main", "inputs": {"expected_sha": sha}}
            writes.append(endpoint)
            return {"workflow_run_id": 40}
        assert method == "GET"
        if endpoint.startswith("actions/workflows/"):
            return {"workflow_runs": [{"id": 40}] if writes else []}
        assert endpoint == "actions/runs/40"
        if not completed:
            return {"status": "in_progress"}
        return {"status": "completed", "conclusion": "success", "id": 40, "head_sha": sha}

    monkeypatch.setattr(roster, "api", api)
    assert not roster.release(state)
    assert not summaries
    completed = True
    assert roster.release(state)
    assert roster.release({"digest": state["digest"]})
    assert len(writes) == 1
    assert "actions/runs/40" in summaries[0]


def test_untrusted_workflow_cannot_run_any_stage(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "argv", ["roster", "release"])
    monkeypatch.setenv("GITHUB_SHA", "a" * 40)
    monkeypatch.setenv("GITHUB_REF", "refs/heads/other")
    with pytest.raises(RuntimeError, match="trusted main"):
        roster.main()
