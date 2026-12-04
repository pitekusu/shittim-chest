"""Tests for Grype full/actionable report separation."""

from __future__ import annotations

import pytest
from tools.report_grype import image_inventory, summarize_report
from tools.report_grype_db import summary


def _match(identifier: str, severity: str, fix_state: str) -> dict[str, object]:
    return {
        "vulnerability": {
            "id": identifier,
            "severity": severity,
            "fix": {"state": fix_state},
        }
    }


def test_summary_keeps_unfixed_in_full_and_fixed_only_in_actionable() -> None:
    full: dict[str, object] = {
        "matches": [
            _match("CVE-2026-10000", "Critical", "not-fixed"),
            _match("CVE-2026-10001", "High", "fixed"),
        ],
        "ignoredMatches": [_match("CVE-2026-10002", "Low", "not-fixed")],
    }
    actionable: dict[str, object] = {"matches": [_match("CVE-2026-10001", "High", "fixed")]}

    assert summarize_report(full, actionable, "image") == {
        "active_findings": 2,
        "scanner_ignored_findings": 1,
        "observed_findings": 3,
        "unique_vulnerabilities": 2,
        "severity": {"Critical": 1, "High": 1},
        "fix_state": {"fixed": 1, "not-fixed": 1},
        "actionable_findings": 1,
        "actionable_high_critical": 1,
    }


def test_actionable_report_rejects_unfixed_finding() -> None:
    report: dict[str, object] = {
        "matches": [_match("CVE-2026-10000", "High", "wont-fix")],
        "ignoredMatches": [],
    }

    with pytest.raises(ValueError, match="non-fixable"):
        summarize_report(report, report, "image")


def test_image_inventory_counts_debian_purls() -> None:
    spdx: dict[str, object] = {
        "packages": [
            {
                "externalRefs": [
                    {"referenceType": "purl", "referenceLocator": "pkg:deb/debian/libc6@1"}
                ]
            },
            {"externalRefs": [{"referenceType": "purl", "referenceLocator": "pkg:pypi/httpx@1"}]},
        ]
    }

    assert image_inventory(spdx, 123) == {
        "size_bytes": 123,
        "packages": 2,
        "debian_packages": 1,
    }


def test_database_summary_uses_report_metadata_and_normalizes_to_utc() -> None:
    report = {
        "descriptor": {
            "timestamp": "2026-12-05T03:04:05Z",
            "db": {
                "status": {"built": "2026-12-04T06:21:49Z"},
                "providers": {"dhi": {"captured": "2026-12-04T02:29:00+02:00"}},
            },
        },
    }
    assert summary(report) == (
        "### Grype image scan database\n\n"
        "- Grype database built: `2026-12-04T06:21:49Z`\n"
        "- DHI provider data captured: `2026-12-04T00:29:00Z`\n"
    )


def test_database_summary_does_not_echo_malformed_metadata() -> None:
    report = {
        "descriptor": {
            "db": {
                "status": {"built": "2026-12-04T06:21:49Z\n### injected"},
                "providers": [],
            },
        },
    }
    assert "- Grype database built: Unavailable\n" in summary(report)
    assert "- DHI provider data captured: Unavailable\n" in summary(report)
    assert "injected" not in summary(report)
