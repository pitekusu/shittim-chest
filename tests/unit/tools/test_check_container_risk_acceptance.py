"""Tests for digest-bound, expiring container vulnerability acceptances."""

from __future__ import annotations

import datetime as dt
import json
from dataclasses import replace
from pathlib import Path

import pytest
from tools.check_container_risk_acceptance import (
    Finding,
    FindingKey,
    load_findings,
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
DHI_FINDING = Finding(
    FindingKey("DHI-uwdc-fb7p-bwmn-e4fl", "libc6"),
    "High",
    "",
    package_type="deb",
    namespace="dhi:distro:dhi:13",
)
OPENSSL_APPROVED = dt.date(2026, 12, 7)
OPENSSL_FINDING = Finding(
    FindingKey("CVE-2026-107493", "openssl"),
    "High",
    "fixed",
    package_type="deb",
    namespace="debian:distro:debian:13",
    installed_version="3.5.9-1~deb13u1+dhi2",
    fixed_versions=("3.5.10-1~deb13u1",),
)
LIBC6_APPROVED = dt.date(2026, 12, 12)
LIBC6_FINDINGS = tuple(
    Finding(
        FindingKey(cve, "libc6"),
        "High",
        "fixed",
        package_type="deb",
        namespace="debian:distro:debian:13",
        installed_version="2.41-12+deb13u5+dhi0",
        fixed_versions=("2.41-12+deb13u6",),
    )
    for cve in ("CVE-2026-136270", "CVE-2026-84243")
)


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
    ) == (0, 1, 0)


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


def _dhi_policy(tmp_path: Path) -> Path:
    key = DHI_FINDING.key
    return _write_policy(
        tmp_path / "policy.json",
        [_acceptance(vulnerability_id=key.vulnerability_id, package=key.package)],
    )


def test_native_dhi_requires_exact_advisory_id(tmp_path: Path) -> None:
    assert validate_acceptances(
        _dhi_policy(tmp_path),
        findings=(DHI_FINDING,),
        vendor_suppressions=frozenset(),
        image_kind="production",
        image_config_digest=DIGEST,
        today=TODAY,
    ) == (0, 1, 0)


@pytest.mark.parametrize(
    ("finding", "error"),
    [
        (replace(DHI_FINDING, namespace="debian:distro:debian:13"), "unsupported DHI"),
        (replace(DHI_FINDING, package_type="python"), "unsupported DHI"),
        (replace(DHI_FINDING, severity="Critical"), "unsupported DHI"),
        (replace(DHI_FINDING, fix_state="fixed"), "unapproved fixable"),
        (replace(DHI_FINDING, fixed_versions=("1.2.3",)), "unsupported DHI"),
        (replace(DHI_FINDING, key=FindingKey("CVE-2026-146837", "libc6")), "does not reference"),
    ],
)
def test_dhi_acceptance_cannot_cover_another_scope(
    tmp_path: Path, finding: Finding, error: str
) -> None:
    with pytest.raises(ValueError, match=error):
        validate_acceptances(
            _dhi_policy(tmp_path),
            findings=(finding,),
            vendor_suppressions=frozenset(),
            image_kind="production",
            image_config_digest=DIGEST,
            today=TODAY,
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
    ) == (0, 1, 0)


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
    ) == (0, 0, 0)


@pytest.mark.parametrize(
    ("overrides", "message"),
    [
        ({"vulnerability_id": "DHI-uwdc-fb7p-bwmn"}, "vulnerability_id is invalid"),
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
    ) == (1, 0, 0)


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


def _temporary_openssl(**overrides: object) -> dict[str, object]:
    exception: dict[str, object] = {
        "image_config_digest": DIGEST,
        "approved_on": "2026-12-07",
        "expires_on": "2026-12-13",
        "owner": "security-owner",
        "approval": "The owner approved this seven-day scope.",
        "evidence": "Verified Debian advisory and measured raw ARM64 Grype report.",
        "installed_version": "3.5.9-1~deb13u1+dhi2",
        "fixed_version": "3.5.10-1~deb13u1",
        "findings": [{"vulnerability_id": "CVE-2026-107493", "package": "openssl"}],
    }
    return {"temporary_openssl_exception": {**exception, **overrides}}


@pytest.mark.parametrize("severity", ["High", "Critical"])
def test_raw_fixable_gate_rejects_high_and_critical_even_with_vex(
    tmp_path: Path, severity: str
) -> None:
    finding = replace(FINDING, severity=severity, fix_state="fixed")
    policy = _write_policy(tmp_path / "policy.json", [])

    with pytest.raises(ValueError, match="unapproved fixable High/Critical"):
        validate_acceptances(
            policy,
            findings=(finding,),
            vendor_suppressions=frozenset({finding.key}),
            image_kind="production",
            image_config_digest=DIGEST,
            today=TODAY,
        )


@pytest.mark.parametrize(
    "finding",
    [replace(FINDING, fix_state="new-state"), replace(FINDING, severity="new-severity")],
)
def test_raw_gate_rejects_unknown_grype_values(tmp_path: Path, finding: Finding) -> None:
    policy = _write_policy(tmp_path / "policy.json", [])

    with pytest.raises(ValueError, match="unsupported Grype severity or fix state"):
        validate_acceptances(
            policy,
            findings=(finding,),
            vendor_suppressions=frozenset(),
            image_kind="production",
            image_config_digest=DIGEST,
            today=TODAY,
        )


def test_temporary_openssl_accepts_exact_raw_match_alongside_existing_policy(
    tmp_path: Path,
) -> None:
    policy = _write_policy(
        tmp_path / "policy.json",
        [_acceptance(approved_on="2026-12-07", expires_on="2026-12-31")],
        extra_root=_temporary_openssl(),
    )
    # The package and fixed-version fields come from the raw report rather than the VEX result.
    report = tmp_path / "raw-report.json"
    report.write_text(
        json.dumps(
            {
                "matches": [
                    {
                        "vulnerability": {
                            "id": "CVE-2026-107493",
                            "severity": "High",
                            "namespace": "debian:distro:debian:13",
                            "fix": {"state": "fixed", "versions": ["3.5.10-1~deb13u1"]},
                        },
                        "artifact": {
                            "name": "openssl",
                            "version": "3.5.9-1~deb13u1+dhi2",
                            "type": "deb",
                        },
                    }
                ]
            }
        ),
        encoding="utf-8",
    )
    assert load_findings(report) == (OPENSSL_FINDING,)

    assert validate_acceptances(
        policy,
        findings=(*load_findings(report), FINDING),
        vendor_suppressions=frozenset(),
        image_kind="production",
        image_config_digest=DIGEST,
        today=dt.date(2026, 12, 13),
    ) == (0, 1, 1)
    assert (
        validate_config_digest_bindings(
            policy, image_kind="production", image_config_digest=DIGEST, today=OPENSSL_APPROVED
        )
        == 2
    )


@pytest.mark.parametrize(
    "unapproved",
    [
        replace(OPENSSL_FINDING, severity="Critical"),
        replace(OPENSSL_FINDING, package_type="python"),
        replace(OPENSSL_FINDING, namespace="debian:distro:debian:12"),
        replace(OPENSSL_FINDING, installed_version="3.5.9-1~deb13u1+dhi3"),
        replace(OPENSSL_FINDING, fixed_versions=("3.5.11-1~deb13u1",)),
        replace(OPENSSL_FINDING, fixed_versions=()),
        replace(OPENSSL_FINDING, key=FindingKey("CVE-2026-107494", "openssl")),
        replace(OPENSSL_FINDING, key=FindingKey("CVE-2026-107493", "libssl3t64")),
    ],
)
def test_openssl_scope_cannot_hide_an_unapproved_raw_match(
    tmp_path: Path, unapproved: Finding
) -> None:
    policy = _write_policy(tmp_path / "policy.json", [], extra_root=_temporary_openssl())

    with pytest.raises(ValueError, match="unapproved fixable High/Critical"):
        validate_acceptances(
            policy,
            findings=(OPENSSL_FINDING, unapproved),
            vendor_suppressions=frozenset({unapproved.key}),
            image_kind="production",
            image_config_digest=DIGEST,
            today=OPENSSL_APPROVED,
        )


def test_openssl_temporary_record_rejects_a_stale_finding(tmp_path: Path) -> None:
    policy = _write_policy(tmp_path / "policy.json", [], extra_root=_temporary_openssl())

    with pytest.raises(ValueError, match="temporary OpenSSL findings are stale"):
        validate_acceptances(
            policy,
            findings=(),
            vendor_suppressions=frozenset(),
            image_kind="production",
            image_config_digest=DIGEST,
            today=OPENSSL_APPROVED,
        )


@pytest.mark.parametrize(
    ("overrides", "digest", "today", "message"),
    [
        ({}, OTHER_DIGEST, OPENSSL_APPROVED, "digest does not match"),
        ({}, DIGEST, dt.date(2026, 12, 14), "expired"),
        ({}, DIGEST, dt.date(2026, 12, 6), "approval date is in the future"),
        ({"expires_on": "2026-12-14"}, DIGEST, OPENSSL_APPROVED, "within 7 inclusive UTC days"),
        ({"installed_version": "3.5.9"}, DIGEST, OPENSSL_APPROVED, "versions are outside"),
        ({"fixed_version": "3.5.11"}, DIGEST, OPENSSL_APPROVED, "versions are outside"),
        ({"findings": []}, DIGEST, OPENSSL_APPROVED, "non-empty array"),
        (
            {"findings": [{"vulnerability_id": "*", "package": "openssl"}]},
            DIGEST,
            OPENSSL_APPROVED,
            "outside the approved OpenSSL scope",
        ),
        (
            {"findings": [{"vulnerability_id": "CVE-2026-107493", "package": "openssl"}] * 2},
            DIGEST,
            OPENSSL_APPROVED,
            "duplicate OpenSSL finding",
        ),
    ],
)
def test_openssl_preflight_enforces_the_approval_boundary(
    tmp_path: Path, overrides: dict[str, object], digest: str, today: dt.date, message: str
) -> None:
    policy = _write_policy(tmp_path / "policy.json", [], extra_root=_temporary_openssl(**overrides))

    with pytest.raises(ValueError, match=message):
        validate_config_digest_bindings(
            policy, image_kind="production", image_config_digest=digest, today=today
        )


def _temporary_libc6(**overrides: object) -> dict[str, object]:
    exception: dict[str, object] = {
        "image_config_digest": DIGEST,
        "image_manifest_digest": SECOND_DIGEST,
        "approved_on": "2026-12-12",
        "expires_on": "2026-12-18",
        "owner": "security-owner",
        "approval": "The owner approved exactly these findings for the production image.",
        "evidence": "The signed image manifest and measured raw ARM64 Grype report were verified.",
        "installed_version": "2.41-12+deb13u5+dhi0",
        "fixed_version": "2.41-12+deb13u6",
        "findings": [
            {"vulnerability_id": finding.key.vulnerability_id, "package": finding.key.package}
            for finding in LIBC6_FINDINGS
        ],
    }
    return {"temporary_libc6_exception": {**exception, **overrides}}


def test_libc6_exception_can_coexist_with_exact_openssl_and_residual_findings(
    tmp_path: Path,
) -> None:
    policy = _write_policy(
        tmp_path / "policy.json",
        [_acceptance(approved_on="2026-12-07", expires_on="2026-12-31")],
        extra_root=_temporary_openssl() | _temporary_libc6(),
    )

    assert validate_acceptances(
        policy,
        findings=(*LIBC6_FINDINGS, OPENSSL_FINDING, FINDING),
        vendor_suppressions=frozenset(),
        image_kind="production",
        image_config_digest=DIGEST,
        image_manifest_digest=SECOND_DIGEST,
        today=LIBC6_APPROVED,
    ) == (0, 1, 3)


def test_libc6_preflight_binds_config_before_registry_manifest_is_available(tmp_path: Path) -> None:
    policy = _write_policy(tmp_path / "policy.json", [], extra_root=_temporary_libc6())

    assert (
        validate_config_digest_bindings(
            policy, image_kind="production", image_config_digest=DIGEST, today=LIBC6_APPROVED
        )
        == 2
    )
    with pytest.raises(ValueError, match="manifest digest does not match"):
        validate_config_digest_bindings(
            policy,
            image_kind="production",
            image_config_digest=DIGEST,
            image_manifest_digest=OTHER_DIGEST,
            today=LIBC6_APPROVED,
        )


@pytest.mark.parametrize(
    ("config", "manifest", "message"),
    [
        (OTHER_DIGEST, SECOND_DIGEST, "config digest does not match"),
        (DIGEST, OTHER_DIGEST, "manifest digest does not match"),
        (DIGEST, None, "requires the tested image manifest digest"),
    ],
)
def test_libc6_gate_requires_both_exact_digests(
    tmp_path: Path, config: str, manifest: str | None, message: str
) -> None:
    policy = _write_policy(tmp_path / "policy.json", [], extra_root=_temporary_libc6())

    with pytest.raises(ValueError, match=message):
        validate_acceptances(
            policy,
            findings=LIBC6_FINDINGS,
            vendor_suppressions=frozenset(),
            image_kind="production",
            image_config_digest=config,
            image_manifest_digest=manifest,
            today=LIBC6_APPROVED,
        )


@pytest.mark.parametrize(
    "unapproved",
    [
        replace(LIBC6_FINDINGS[0], severity="Critical"),
        replace(LIBC6_FINDINGS[0], namespace="dhi:distro:dhi:13"),
        replace(LIBC6_FINDINGS[0], package_type="python"),
        replace(LIBC6_FINDINGS[0], installed_version="2.41-12+deb13u6"),
        replace(LIBC6_FINDINGS[0], fixed_versions=("2.41-12+deb13u6+dhi0",)),
        replace(LIBC6_FINDINGS[0], fixed_versions=()),
        replace(LIBC6_FINDINGS[0], key=FindingKey("CVE-2026-136271", "libc6")),
        replace(LIBC6_FINDINGS[0], key=FindingKey("CVE-2026-136270", "libc6-dev")),
    ],
)
def test_libc6_exception_rejects_other_raw_matches_even_with_vex(
    tmp_path: Path, unapproved: Finding
) -> None:
    policy = _write_policy(tmp_path / "policy.json", [], extra_root=_temporary_libc6())

    with pytest.raises(ValueError, match="unapproved fixable High/Critical"):
        validate_acceptances(
            policy,
            findings=(*LIBC6_FINDINGS, unapproved),
            vendor_suppressions=frozenset({unapproved.key}),
            image_kind="production",
            image_config_digest=DIGEST,
            image_manifest_digest=SECOND_DIGEST,
            today=LIBC6_APPROVED,
        )


def test_libc6_exception_requires_both_current_raw_matches(tmp_path: Path) -> None:
    policy = _write_policy(tmp_path / "policy.json", [], extra_root=_temporary_libc6())

    with pytest.raises(
        ValueError, match="temporary libc6 findings are stale: CVE-2026-84243/libc6"
    ):
        validate_acceptances(
            policy,
            findings=(LIBC6_FINDINGS[0],),
            vendor_suppressions=frozenset(),
            image_kind="production",
            image_config_digest=DIGEST,
            image_manifest_digest=SECOND_DIGEST,
            today=LIBC6_APPROVED,
        )


@pytest.mark.parametrize(
    ("overrides", "today", "message"),
    [
        ({}, dt.date(2026, 12, 19), "expired"),
        ({"expires_on": "2026-12-19"}, LIBC6_APPROVED, "within 7 inclusive UTC days"),
        ({"image_manifest_digest": "sha256:short"}, LIBC6_APPROVED, "manifest digest must be"),
        (
            {"findings": [{"vulnerability_id": "CVE-2026-136270", "package": "libc6"}]},
            LIBC6_APPROVED,
            "must include both approved libc6 findings",
        ),
        (
            {"findings": [{"vulnerability_id": "CVE-2026-136270", "package": "libc6"}] * 2},
            LIBC6_APPROVED,
            "duplicate libc6 finding",
        ),
    ],
)
def test_libc6_preflight_checks_exception_metadata(
    tmp_path: Path, overrides: dict[str, object], today: dt.date, message: str
) -> None:
    policy = _write_policy(tmp_path / "policy.json", [], extra_root=_temporary_libc6(**overrides))

    with pytest.raises(ValueError, match=message):
        validate_config_digest_bindings(
            policy, image_kind="production", image_config_digest=DIGEST, today=today
        )
