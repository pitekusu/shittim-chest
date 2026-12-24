"""Tests for Grype full/actionable report separation."""

from __future__ import annotations

import pytest
from tools.report_grype import image_inventory, summarize_report
from tools.report_grype_db import MAX_ROWS, summary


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
        "matches": [],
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
        "\n### Grype image findings before VEX\n\nNo matches.\n"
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
    assert "Grype image findings before VEX\n\nUnavailable" in summary(report)


def test_image_summary_uses_each_package_cpu_and_keeps_matches_without_it() -> None:
    vulnerability = {"id": "CVE-2026-10000", "severity": "High", "architecture": "src"}
    package = {"name": "libexample", "version": "1:2.0+deb13~1"}
    report = {
        "matches": [
            {"artifact": {**package, "architecture": cpu}, "vulnerability": vulnerability}
            for cpu in ("arm64", "x86_64", "arm64")
        ]
        + [{"artifact": {"name": "example", "version": "2.0"}, "vulnerability": vulnerability}],
        "ignoredMatches": [{"artifact": {"name": "ignored"}}],
    }

    result = summary(report)
    assert "**Matches by package CPU**  `arm64` (2), `x86_64` (1), Unavailable (1)" in result
    assert "| Package CPU |" in result
    assert result.count("| `CVE-2026-10000` | `High` |") == 4
    assert result.count("| `libexample` | `1:2.0+deb13~1` | `arm64` |") == 2
    assert "| `libexample` | `1:2.0+deb13~1` | `x86_64` |" in result
    assert "| `example` | `2.0` | Unavailable |" in result
    assert "ignored" not in result


def test_image_summary_rejects_unsafe_cells_without_hiding_other_fields() -> None:
    report = {
        "matches": [
            {
                "artifact": {
                    "name": "bad|cell",
                    "architecture": "arm64\n::error::injected",
                    "version": "`</details>",
                },
                "vulnerability": {"id": "CVE-2026-10001", "severity": ["bad"]},
            },
            {"artifact": None, "vulnerability": {"id": "CVE-2026-10002"}},
        ],
    }

    result = summary(report)
    assert "**Matches by package CPU**  Unavailable (2)" in result
    assert result.count("| Unavailable | Unavailable | Unavailable | Unavailable |") == 2
    assert "injected" not in result
    assert "bad" not in result
    assert result.count("</details>") == 1


def test_large_image_summary_counts_every_match_but_limits_detail_rows() -> None:
    long_field = "a" * 128
    report = {
        "matches": [
            {
                "artifact": {"name": long_field, "version": long_field, "architecture": "arm64"},
                "vulnerability": {"id": long_field, "severity": long_field},
            }
            for _ in range(MAX_ROWS + 1)
        ]
    }
    result = summary(report)
    assert f"`arm64` ({MAX_ROWS + 1})" in result
    assert result.count("| `arm64` |") == MAX_ROWS
    assert f"first {MAX_ROWS} of {MAX_ROWS + 1} matches" in result
    assert len(result.encode()) < 1024 * 1024
    assert result.endswith("</details>\n")
