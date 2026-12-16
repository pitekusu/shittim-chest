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


def _content(name: str = "生徒") -> bytes:
    return (
        json.dumps(
            [
                {"name": f"{name if n == 1 else '一般'}{n}", "school": "東校", "rarity": n}
                for n in range(5)
            ],
            ensure_ascii=False,
            indent=2,
        ).encode()
        + b"\n"
    )


def test_no_diff_still_checks_for_unfinished_publication(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    summary = tmp_path / "summary"
    output = tmp_path / "output"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
    monkeypatch.setenv("GITHUB_OUTPUT", str(output))
    monkeypatch.setattr(roster, "head", lambda _: "1" * 40)
    monkeypatch.setattr(roster, "read_roster", lambda _: ("2" * 40, _content()))
    monkeypatch.setattr(roster.roster, "_fetch", lambda _: "")
    monkeypatch.setattr(roster.roster, "update_roster", lambda rows, *_: rows)
    candidate = tmp_path / "candidate"
    roster.compare(candidate)
    assert "変更なし" in summary.read_text()
    digest = hashlib.sha256(_content()).hexdigest()
    assert "changed=false" in output.read_text() and f"digest={digest}" in output.read_text()
    assert not candidate.exists()
    with pytest.raises(ValueError, match="changed after"):
        roster.prepare(candidate, "b" * 64)
    roster.prepare(candidate, digest)
    assert candidate.read_bytes() == _content()


def test_data_branch_must_have_exactly_one_regular_json(monkeypatch: pytest.MonkeyPatch) -> None:
    import base64

    sha = "1" * 40
    path = roster.ROSTER
    entries = [
        {"path": "data", "mode": "040000", "type": "tree"},
        {"path": "data/student-gacha", "mode": "040000", "type": "tree"},
        {"path": path, "mode": "100644", "type": "blob", "size": len(_content()), "sha": sha},
    ]

    def api(endpoint: str) -> dict[str, object]:
        if endpoint == f"git/trees/{sha}?recursive=1":
            return {"truncated": False, "tree": entries}
        assert endpoint == f"git/blobs/{sha}"
        return {"sha": sha, "content": base64.b64encode(_content()).decode(), "encoding": "base64"}

    monkeypatch.setattr(roster, "api", api)
    assert roster.read_roster(sha) == (sha, _content())
    entries.append({"path": "other", "mode": "100644", "type": "blob"})
    with pytest.raises(ValueError, match="only the roster"):
        roster.read_roster(sha)
    entries.pop()
    entries[-1]["mode"] = "120000"
    with pytest.raises(ValueError, match="only the roster"):
        roster.read_roster(sha)


def test_rename_must_be_confirmed(monkeypatch: pytest.MonkeyPatch) -> None:
    with pytest.raises(ValueError, match="unconfirmed"):
        roster.check_transition(_content(), _content("改名"))
    monkeypatch.setattr(roster.roster, "confirmed_renames", lambda: {"生徒1": "改名1"})
    assert roster.check_transition(_content(), _content("改名")) == [("生徒1", "改名1")]
    with pytest.raises(ValueError, match="secret"):
        roster.check_transition(_content(), _content().replace("一般4".encode(), "秘密4".encode()))


def test_only_write_targets_verified_roster_and_existing_blob(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import base64

    path = tmp_path / "roster"
    updated = _content().replace("東校".encode(), "西校".encode(), 1)
    path.write_bytes(updated)
    digest = hashlib.sha256(updated).hexdigest()
    main, base, blob, new = (c * 40 for c in "abcd")
    monkeypatch.setenv("GITHUB_SHA", main)
    heads = {"main": main, roster.BRANCH: base}
    monkeypatch.setattr(roster, "head", heads.__getitem__)
    monkeypatch.setattr(
        roster, "read_roster", lambda sha: (blob, {base: _content(), new: updated}[sha])
    )
    monkeypatch.setattr(roster, "summary", lambda _: None)

    def api(endpoint: str, body: dict[str, str]) -> dict[str, object]:
        assert endpoint == f"contents/{roster.ROSTER}"
        assert body["sha"] == blob and body["branch"] == "student-gacha-roster"
        assert base64.b64decode(body["content"]) == updated
        heads[roster.BRANCH] = new
        return {"commit": {"sha": new}}

    monkeypatch.setattr(roster, "api", api)
    with pytest.raises(ValueError, match="changed after"):
        roster.commit(path, base, "0" * 64)
    roster.commit(path, base, digest)
    with pytest.raises(ValueError, match="advanced"):
        roster.commit(path, base, digest)


def test_untrusted_workflow_cannot_run_any_stage(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "argv", ["roster", "prepare"])
    monkeypatch.setenv("GITHUB_SHA", "a" * 40)
    monkeypatch.setenv("GITHUB_REF", "refs/heads/other")
    with pytest.raises(RuntimeError, match="trusted main"):
        roster.main()
