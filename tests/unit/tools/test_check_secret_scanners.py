"""Tests for secret-scanner contract helpers."""

import json
from pathlib import Path

import pytest
from tools.check_public_surface import DENY_PATTERNS
from tools.check_secret_scanners import report_finding_count, synthetic_marker


def test_synthetic_marker_is_generated_but_detectable() -> None:
    marker = synthetic_marker()

    assert marker.startswith("ghp_")
    assert len(marker) == 40
    assert DENY_PATTERNS["GitHub token"].fullmatch(marker.encode())


@pytest.mark.parametrize("count", [0, 2])
def test_report_finding_count_requires_completed_scan(tmp_path: Path, count: int) -> None:
    report = tmp_path / "report.json"
    data = {
        "schema_version": "1",
        "scan": {"state": "complete", "num_findings": count},
        "findings": [{"redacted": True}] * count,
    }
    report.write_text(json.dumps(data), encoding="utf-8")

    assert report_finding_count(report) == count


@pytest.mark.parametrize(
    "data",
    [
        None,
        [],
        {"schema_version": "2", "scan": {"state": "complete", "num_findings": 0}, "findings": []},
        {"schema_version": "1", "scan": {"state": "incomplete", "num_findings": 0}, "findings": []},
        {"schema_version": "1", "scan": {"state": "complete", "num_findings": 1}, "findings": []},
    ],
)
def test_report_finding_count_rejects_untrusted_result(tmp_path: Path, data: object) -> None:
    report = tmp_path / "report.json"
    report.write_text(json.dumps(data), encoding="utf-8")
    with pytest.raises(RuntimeError, match="scanner"):
        report_finding_count(report)


def test_missing_report_is_not_a_clean_scan(tmp_path: Path) -> None:
    with pytest.raises(RuntimeError, match="scanner"):
        report_finding_count(tmp_path / "missing.json")
