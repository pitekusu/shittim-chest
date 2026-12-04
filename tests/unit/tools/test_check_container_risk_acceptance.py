"""Tests for digest-bound, expiring container vulnerability acceptances."""

from __future__ import annotations

import datetime as dt
import json
from pathlib import Path

import pytest
from tools.check_container_risk_acceptance import (
    Finding,
    FindingKey,
    load_vendor_vex_suppressions,
    validate_acceptances,
    validate_config_digest_bindings,
)

DIGEST = "sha256:" + "a" * 64
SECOND_DIGEST = "sha256:" + "b" * 64
OTHER_DIGEST = "sha256:" + "c" * 64
ALTERNATE_DIGEST = "sha256:" + "d" * 64
TODAY = dt.date(2026, 7, 22)
FINDING = Finding(FindingKey("CVE-2026-12345", "libexample"), "High", "not-fixed")


def _write_policy(
    path: Path,
    acceptances: list[dict[str, object]],
    *,
    schema_version: int = 6,
    extra_root: dict[str, object] | None = None,
) -> Path:
    root: dict[str, object] = {
        "schema_version": schema_version,
        "maximum_validity_days": 90,
        "acceptances": acceptances,
    }
    if extra_root is not None:
        root.update(extra_root)
    path.write_text(
        json.dumps(root),
        encoding="utf-8",
    )
    return path


def _acceptance(**overrides: object) -> dict[str, object]:
    value: dict[str, object] = {
        "vulnerability_id": "CVE-2026-12345",
        "package": "libexample",
        "image_config_digests": {"production": [DIGEST]},
        "status": "under_investigation",
        "justification": "No upstream fix is available; deployment remains monitored.",
        "impact": "A successful exploit could affect the isolated application process.",
        "exploitability": "No shell, no ingress, and read-only root reduce but do not remove risk.",
        "evidence": "Grype report and DHI package inventory were reviewed for this digest.",
        "approved_on": "2026-07-22",
        "expires_on": "2026-08-21",
        "reevaluation_conditions": (
            "Reevaluate on a new image digest, fix release, or exposure change."
        ),
        "owner": "security-owner",
    }
    value.update(overrides)
    return value


@pytest.mark.parametrize("expires_on", ("2026-08-21", "2026-07-22"))
def test_current_digest_bound_acceptance_covers_residual_finding(
    tmp_path: Path, expires_on: str
) -> None:
    policy = _write_policy(tmp_path / "policy.json", [_acceptance(expires_on=expires_on)])

    assert validate_acceptances(
        policy,
        findings=(FINDING,),
        vendor_suppressions=frozenset(),
        image_kind="production",
        image_config_digest=DIGEST,
        today=TODAY,
    ) == (0, 1)


@pytest.mark.parametrize("expires_on", ("2026-08-21", "2026-07-22"))
def test_config_digest_preflight_accepts_the_exact_loaded_image(
    tmp_path: Path, expires_on: str
) -> None:
    policy = _write_policy(tmp_path / "policy.json", [_acceptance(expires_on=expires_on)])

    assert (
        validate_config_digest_bindings(
            policy,
            image_kind="production",
            image_config_digest=DIGEST,
            today=TODAY,
        )
        == 1
    )


def test_schema_v6_empty_policy_accepts_any_valid_production_digest(tmp_path: Path) -> None:
    policy = _write_policy(tmp_path / "policy.json", [])

    assert (
        validate_config_digest_bindings(
            policy,
            image_kind="production",
            image_config_digest=DIGEST,
            today=TODAY,
        )
        == 0
    )


def test_empty_policy_has_no_static_production_digest_baseline(tmp_path: Path) -> None:
    policy = _write_policy(tmp_path / "policy.json", [])

    assert (
        validate_config_digest_bindings(
            policy,
            image_kind="production",
            image_config_digest=OTHER_DIGEST,
            today=TODAY,
        )
        == 0
    )


def test_removed_break_glass_image_kind_is_rejected(tmp_path: Path) -> None:
    policy = _write_policy(tmp_path / "policy.json", [])

    with pytest.raises(ValueError, match="image kind is unsupported"):
        validate_config_digest_bindings(
            policy,
            image_kind="break-glass",
            image_config_digest=OTHER_DIGEST,
            today=TODAY,
        )


def test_policy_rejects_removed_static_baseline_field(tmp_path: Path) -> None:
    policy = _write_policy(
        tmp_path / "policy.json",
        [],
        extra_root={"image_config_digests": {"production": DIGEST}},
    )

    with pytest.raises(ValueError, match="unexpected root fields"):
        validate_config_digest_bindings(
            policy,
            image_kind="production",
            image_config_digest=DIGEST,
            today=TODAY,
        )


def test_policy_rejects_extra_root_field(tmp_path: Path) -> None:
    policy = _write_policy(tmp_path / "policy.json", [], extra_root={"unexpected": True})

    with pytest.raises(ValueError, match="unexpected root fields"):
        validate_config_digest_bindings(
            policy,
            image_kind="production",
            image_config_digest=DIGEST,
            today=TODAY,
        )


def test_policy_rejects_legacy_schema(tmp_path: Path) -> None:
    policy = _write_policy(tmp_path / "policy.json", [], schema_version=4)

    with pytest.raises(ValueError, match="version"):
        validate_config_digest_bindings(
            policy,
            image_kind="production",
            image_config_digest=DIGEST,
            today=TODAY,
        )


def test_config_digest_preflight_blocks_before_push_on_exporter_drift(tmp_path: Path) -> None:
    policy = _write_policy(tmp_path / "policy.json", [_acceptance()])

    with pytest.raises(ValueError, match="does not match"):
        validate_config_digest_bindings(
            policy,
            image_kind="production",
            image_config_digest=OTHER_DIGEST,
            today=TODAY,
        )


@pytest.mark.parametrize("measured_digest", (DIGEST, ALTERNATE_DIGEST))
def test_acceptance_can_bind_independent_ci_and_release_digests(
    tmp_path: Path, measured_digest: str
) -> None:
    policy = _write_policy(
        tmp_path / "policy.json",
        [_acceptance(image_config_digests={"production": [DIGEST, ALTERNATE_DIGEST]})],
    )

    assert validate_acceptances(
        policy,
        findings=(FINDING,),
        vendor_suppressions=frozenset(),
        image_kind="production",
        image_config_digest=measured_digest,
        today=TODAY,
    ) == (0, 1)


def test_config_digest_preflight_rejects_expired_policy_before_push(tmp_path: Path) -> None:
    policy = _write_policy(
        tmp_path / "policy.json",
        [_acceptance(approved_on="2026-07-21", expires_on="2026-07-21")],
    )

    with pytest.raises(ValueError, match="expired"):
        validate_config_digest_bindings(
            policy,
            image_kind="production",
            image_config_digest=DIGEST,
            today=TODAY,
        )


@pytest.mark.parametrize(
    ("digest", "day", "error"),
    (
        (ALTERNATE_DIGEST, dt.date(2026, 11, 19), None),
        (OTHER_DIGEST, dt.date(2026, 11, 19), "does not match"),
        (ALTERNATE_DIGEST, dt.date(2026, 11, 20), "expired"),
    ),
)
def test_production_risk_binding_rejects_an_unapproved_digest_and_expires_at_utc_midnight(
    tmp_path: Path, digest: str, day: dt.date, error: str | None
) -> None:
    policy = _write_policy(
        tmp_path / "policy.json",
        [
            _acceptance(
                image_config_digests={"production": [DIGEST, SECOND_DIGEST, ALTERNATE_DIGEST]},
                approved_on="2026-11-16",
                expires_on="2026-11-19",
            )
        ],
    )
    if error is None:
        assert (
            validate_config_digest_bindings(
                policy, image_kind="production", image_config_digest=digest, today=day
            )
            == 1
        )
    else:
        with pytest.raises(ValueError, match=error):
            validate_config_digest_bindings(
                policy, image_kind="production", image_config_digest=digest, today=day
            )


def test_full_validation_with_empty_acceptances_has_no_static_baseline(tmp_path: Path) -> None:
    policy = _write_policy(tmp_path / "policy.json", [])

    assert validate_acceptances(
        policy,
        findings=(),
        vendor_suppressions=frozenset(),
        image_kind="production",
        image_config_digest=OTHER_DIGEST,
        today=TODAY,
    ) == (0, 0)


@pytest.mark.parametrize(
    ("overrides", "message"),
    [
        ({"image_config_digests": {"production": [OTHER_DIGEST]}}, "does not match"),
        ({"image_config_digests": {"production": DIGEST}}, "non-empty array"),
        ({"image_config_digests": {"production": []}}, "non-empty array"),
        ({"image_config_digests": {"production": [DIGEST, DIGEST]}}, "unique"),
        (
            {
                "image_config_digests": {
                    "production": [
                        DIGEST,
                        SECOND_DIGEST,
                        OTHER_DIGEST,
                        ALTERNATE_DIGEST,
                        "sha256:" + "e" * 64,
                    ]
                }
            },
            "at most 4",
        ),
        ({"image_config_digests": {"unknown": [DIGEST]}}, "unsupported"),
        ({"image_config_digests": {"break-glass": [DIGEST]}}, "unsupported"),
        pytest.param(
            {"approved_on": "2026-07-21", "expires_on": "2026-07-21"},
            "expired",
            id="same-day-acceptance-expired-the-next-day",
        ),
        pytest.param(
            {"approved_on": "2026-07-22", "expires_on": "2026-07-21"},
            "expired",
            id="expiry-before-approval",
        ),
        ({"expires_on": "2026-12-31"}, "within 90 days"),
        ({"status": "not_affected"}, "must not claim"),
        ({"evidence": "guess"}, "concrete evidence"),
    ],
)
def test_invalid_acceptance_fails_closed(
    tmp_path: Path,
    overrides: dict[str, object],
    message: str,
) -> None:
    policy = _write_policy(tmp_path / "policy.json", [_acceptance(**overrides)])

    with pytest.raises(ValueError, match=message):
        validate_acceptances(
            policy,
            findings=(FINDING,),
            vendor_suppressions=frozenset(),
            image_kind="production",
            image_config_digest=DIGEST,
            today=TODAY,
        )


def test_unrecorded_residual_finding_fails(tmp_path: Path) -> None:
    policy = _write_policy(tmp_path / "policy.json", [])

    with pytest.raises(ValueError, match="untracked"):
        validate_acceptances(
            policy,
            findings=(FINDING,),
            vendor_suppressions=frozenset(),
            image_kind="production",
            image_config_digest=DIGEST,
            today=TODAY,
        )


def test_verified_vendor_vex_suppression_needs_no_local_acceptance(tmp_path: Path) -> None:
    policy = _write_policy(tmp_path / "policy.json", [])

    assert validate_acceptances(
        policy,
        findings=(FINDING,),
        vendor_suppressions=frozenset({FINDING.key}),
        image_kind="production",
        image_config_digest=DIGEST,
        today=TODAY,
    ) == (1, 0)


@pytest.mark.parametrize("severity", ["High", "Critical"])
def test_omitted_ignores_cannot_suppress_untracked_findings(tmp_path: Path, severity: str) -> None:
    report = tmp_path / "vex-report.json"
    report.write_text(json.dumps({"matches": []}), encoding="utf-8")
    suppressions = load_vendor_vex_suppressions(report)
    assert suppressions == frozenset()
    policy = _write_policy(tmp_path / "policy.json", [])

    with pytest.raises(ValueError, match="untracked"):
        validate_acceptances(
            policy,
            findings=(Finding(FINDING.key, severity, FINDING.fix_state),),
            vendor_suppressions=suppressions,
            image_kind="production",
            image_config_digest=DIGEST,
            today=TODAY,
        )


@pytest.mark.parametrize("invalid", [None, {}, "not an array"])
def test_present_grype_ignores_must_be_an_array(tmp_path: Path, invalid: object) -> None:
    report = tmp_path / "vex-report.json"
    report.write_text(json.dumps({"ignoredMatches": invalid}), encoding="utf-8")

    with pytest.raises(ValueError, match=r"ignoredMatches must be an array"):
        load_vendor_vex_suppressions(report)


def test_only_explicit_vex_rules_are_recognized(tmp_path: Path) -> None:
    report = {
        "ignoredMatches": [
            {
                "vulnerability": {
                    "id": "CVE-2026-12345",
                    "severity": "High",
                    "fix": {"state": "not-fixed"},
                },
                "artifact": {"name": "libexample"},
                "appliedIgnoreRules": [{"vex-status": "not_affected"}],
            }
        ]
    }
    path = tmp_path / "vex-report.json"
    path.write_text(json.dumps(report), encoding="utf-8")

    assert load_vendor_vex_suppressions(path) == frozenset({FINDING.key})
