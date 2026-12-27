"""Capability and notification boundaries for the existing weekly tool check."""

import io
import sys
from pathlib import Path

import pytest
from tools import check_gh_event_support as monitor

# Non-PR types below are fictional examples, not a list of current GitHub features.
PR = "com.github.pull_request.check_suite.status.changed.v1"
CI = "com.github.commit.check_suite.status.changed.v1"
RUN = "com.github.actions.workflow_run.completed.v1"
WAIT = "com.github.workflow_job.waiting.v1"


def _row(event: str, when: str) -> str:
    return f"| `{event}` | {when} | The run |\n"


def _item(event: str) -> str:
    return f'<li><code class="language-plaintext">{event}</code>: event details</li>\n'


@pytest.mark.parametrize(
    ("event", "when", "expected"),
    [
        (PR, "A CI workflow on the head commit completes.", set()),
        ("com.github.merge_group.check_suite.completed.v1", "The suite completes.", set()),
        ("com.github.workflow_job.completed.v1", "A deployment job finishes.", set()),
        ("com.github.workflow_run.job.completed.v1", "One job completes.", set()),
        ("com.github.workflow_run.requested.v1", "A run is requested.", set()),
        ("com.github.release.published.v1", "A release is published.", set()),
        (WAIT, "A runner is unavailable.", set()),
        (WAIT, "A job waits for environment approval.", {"approval"}),
        ("com.github.deployment.approval.requested.v1", "A deployment needs review.", {"approval"}),
        (CI, "A suite on a pull request completes.", set()),
        (CI, "A check suite starts.", set()),
        (CI, "A check suite completes on a commit.", {"main-ci"}),
        (RUN, "A run triggered by a push completes.", {"main-ci"}),
        (RUN, "A workflow_dispatch run completes.", {"release"}),
        (RUN, "A workflow run completes.", {"main-ci", "release"}),
        (
            "com.github.repository.workflow.run.status.changed.v2",
            "A run triggered by push or workflow_dispatch completes or awaits approval.",
            {"main-ci", "release", "approval"},
        ),
    ],
)
def test_only_matching_scopes_and_transitions(event: str, when: str, expected: set[str]) -> None:
    assert monitor.targets(event, when) == expected


def test_pr_only_examples_and_partial_rollout_are_silent(
    capsys: pytest.CaptureFixture[str],
) -> None:
    article = _row(PR, "A check suite completes.") + _row(CI, "A check suite completes.")
    manual = _item(PR) + _item(RUN) + f"<pre><code>--event {CI}</code></pre>"
    assert monitor.report(article + f"Example: `{RUN}`", manual, "") == ""
    summary = capsys.readouterr().out
    assert CI in summary and RUN in summary and "保留" in summary


def test_notify_once_per_capability_across_partial_rollouts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(monitor, "fetch_latest_release_tag", lambda *args: "v2.999.0")
    docs = _row(CI, "A suite completes. @person <untrusted>")
    manual = _item(CI)
    first = monitor.report(docs, manual, "")
    assert CI in first and "main-ci" in first and "approval" not in first
    assert "@person" not in first and "untrusted" not in first
    assert "v2.999.0" in first and monitor.DOCS in first and monitor.MANUAL in first

    docs += _row(WAIT, "A job waits for approval.") + _row(RUN, "A run completes.")
    manual += _item(WAIT) + _item(RUN)
    second = monitor.report(docs, manual, first)
    assert CI not in second and "main-ci" not in second
    assert WAIT in second and RUN in second and second.count("<!-- gh-event-listen:") == 2
    assert monitor.report(docs, manual, first + second) == ""


@pytest.mark.parametrize(("docs", "manual"), [("", _item(PR)), (_row(PR, "OK"), "<html>")])
def test_missing_event_list_is_unknown(docs: str, manual: str) -> None:
    with pytest.raises(ValueError, match="missing event list"):
        monitor.report(docs, manual, "")


def test_failed_lookup_preserves_failure_without_notifying(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    def failed(url: str) -> str:
        raise TimeoutError("untrusted details")

    monkeypatch.setattr(monitor, "_read", failed)
    comment = tmp_path / "notification.md"
    assert monitor.main(["--comment-file", str(comment)]) == 2
    assert not comment.exists()
    summary = capsys.readouterr().out
    assert "未確認" in summary and "untrusted" not in summary


def test_rerun_leaves_no_comment_file_content(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(monitor, "fetch_latest_release_tag", lambda *args: "v2.999.0")
    monkeypatch.setattr(
        monitor,
        "_read",
        lambda url: _item(RUN) if url == monitor.MANUAL else _row(RUN, "A run completes."),
    )
    comment = tmp_path / "notification.md"
    monkeypatch.setattr(sys, "stdin", io.StringIO(""))
    assert monitor.main(["--comment-file", str(comment)]) == 0
    previous = comment.read_text()
    assert "main-ci" in previous and "gh-event-listen:release" in previous

    monkeypatch.setattr(sys, "stdin", io.StringIO(previous))
    assert monitor.main(["--comment-file", str(comment)]) == 0
    assert not comment.read_text()
