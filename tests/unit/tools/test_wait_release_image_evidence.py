from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest
from tools.release_supply_chain import create_vulnerability_predicate

SCRIPT = Path(__file__).parents[3] / "tools" / "wait_release_image_evidence.sh"
BASH = Path("/usr/bin/bash")
REPOSITORY = "shittim-chest"
DIGEST = f"sha256:{'a' * 64}"
PROFILE = "arn:aws:signer:ap-northeast-1:000000000000:/signing-profiles/shittim_chest_ecr"


def _write_stub(directory: Path) -> None:
    stub = directory / "aws"
    stub.write_text(
        """#!/usr/bin/env bash
set -euo pipefail

operation="${1:-}/${2:-}"
shift 2
repository=""
image_id=""
filter=""
while (($#)); do
  case "$1" in
    --repository-name) repository="$2"; shift 2 ;;
    --image-ids|--image-id) image_id="$2"; shift 2 ;;
    --filter-criteria) filter="$2"; shift 2 ;;
    --output) shift 2 ;;
    *) exit 91 ;;
  esac
done
printf '%s\n' "${operation}" >> "${FAKE_AWS_LOG}"
counter_name="${operation//\\//-}"
counter_file="${FAKE_AWS_STATE}/${counter_name}.counter"
counter=0
if [[ -f "${counter_file}" ]]; then
  read -r counter < "${counter_file}"
fi
counter=$((counter + 1))
printf '%s\n' "${counter}" > "${counter_file}"

finding='{"findingArn":"sample","severity":"LOW","status":"ACTIVE","packageVulnerabilityDetails":{"vulnerabilityId":"CVE-fixture"}}'
case "${operation}" in
  ecr/describe-images)
    test "${repository}" = "${EXPECTED_REPOSITORY}"
    test "${image_id}" = "imageDigest=${EXPECTED_DIGEST}"
    printf '{"imageDetails":[{"imageDigest":"%s","imageSizeInBytes":1}]}\n' \
      "${EXPECTED_DIGEST}"
    ;;
  ecr/describe-image-signing-status)
    case "${FAKE_AWS_SCENARIO}" in
      access-denied)
        echo "An error occurred (AccessDeniedException) with private diagnostic context" >&2
        exit 254
        ;;
      signer-failed)
        status="FAILED"
        ;;
      signer-mismatch)
        EXPECTED_PROFILE="arn:aws:signer:ap-northeast-1:000000000000:/signing-profiles/other_profile"
        status="COMPLETE"
        ;;
      timeout)
        status="IN_PROGRESS"
        ;;
      retryable)
        if [[ "${counter}" -eq 1 ]]; then
          echo "An error occurred (ThrottlingException) with private diagnostic context" >&2
          exit 254
        fi
        status="COMPLETE"
        ;;
      pending-ready)
        if [[ "${counter}" -eq 1 ]]; then status="IN_PROGRESS"; else status="COMPLETE"; fi
        ;;
      *)
        status="COMPLETE"
        ;;
    esac
    printf '{"signingStatuses":[{"signingProfileArn":"%s","status":"%s"}]}\n' \
      "${EXPECTED_PROFILE}" "${status}"
    ;;
  ecr/describe-image-scan-findings)
    case "${FAKE_AWS_SCENARIO}" in
      empty-active|new-empty|matched|stale-empty|stale-identity|permanent-mismatch)
        result=""
        scanned_at="2026-07-31T00:00:00Z"
        if [[ "${FAKE_AWS_SCENARIO}" == "new-empty" ]]; then
          scanned_at="2026-07-31T00:01:00Z"
        elif [[ "${FAKE_AWS_SCENARIO}" == "matched" ||
                ( "${FAKE_AWS_SCENARIO}" == stale-* && "${counter}" -gt 1 ) ]]; then
          result="${finding}"
        elif [[ "${FAKE_AWS_SCENARIO}" == "stale-identity" ]]; then
          result="${finding/sample/previous}"
        fi
        printf '{"imageScanStatus":{"status":"ACTIVE"},'
        printf '"imageScanFindings":{"imageScanCompletedAt":"%s",' "${scanned_at}"
        if [[ -n "${result}" ]]; then printf '"findingSeverityCounts":{"LOW":1},'; fi
        printf '"enhancedFindings":[%s]}}' "${result}"
        exit 0
        ;;
      scan-terminal) status="UNSUPPORTED_IMAGE" ;;
      timeout) status="PENDING" ;;
      pending-ready)
        if [[ "${counter}" -eq 1 ]]; then
          echo "An error occurred (ScanNotFoundException): scan is not ready" >&2
          exit 254
        elif [[ "${counter}" -eq 2 ]]; then
          status="PENDING"
        else
          status="COMPLETE"
        fi
        ;;
      *) status="COMPLETE" ;;
    esac
    printf '{"imageScanStatus":{"status":"%s"},"imageScanFindings":{}}\n' "${status}"
    ;;
  inspector2/list-findings)
    jq -e --arg digest "${EXPECTED_DIGEST}" --arg repository "${EXPECTED_REPOSITORY}" '
      .ecrImageHash == [{comparison:"EQUALS",value:$digest}] and
      .ecrImageRepositoryName == [{comparison:"EQUALS",value:$repository}] and
      .findingStatus == [{comparison:"EQUALS",value:"ACTIVE"}] and
      .findingType == [{comparison:"EQUALS",value:"PACKAGE_VULNERABILITY"}]
    ' <<< "${filter}" >/dev/null
    case "${FAKE_AWS_SCENARIO}" in
      matched|stale-*|permanent-mismatch) printf '{"findings":[%s]}' "${finding}" ;;
      incomplete-findings) printf '{"findings":[],"nextToken":"more"}' ;;
      *) printf '{"findings":[]}' ;;
    esac
    ;;
  inspector2/list-coverage)
    case "${FAKE_AWS_SCENARIO}" in
      incomplete-coverage) printf '{"coveredResources":[],"nextToken":"more"}' ;;
      inspector-terminal)
        printf '{"coveredResources":[{"resourceType":"AWS_ECR_CONTAINER_IMAGE",'
        printf '"resourceId":"repo@%s","scanType":"PACKAGE",' "${EXPECTED_DIGEST}"
        printf '"scanStatus":{"statusCode":"INACTIVE","reason":"ACCESS_DENIED"}}]}\n'
        ;;
      inspector-duplicate)
        printf '{"coveredResources":['
        for separator in '' ','; do
          printf '%s{"resourceType":"AWS_ECR_CONTAINER_IMAGE",' "${separator}"
          printf '"resourceId":"repo@%s","scanType":"PACKAGE",' "${EXPECTED_DIGEST}"
          printf '"scanStatus":{"statusCode":"ACTIVE","reason":"SUCCESSFUL"},'
          printf '"lastScannedAt":"2026-07-31T00:00:00Z"}'
        done
        printf ']}\n'
        ;;
      timeout)
        printf '{"coveredResources":[]}\n'
        ;;
      pending-ready)
        if [[ "${counter}" -eq 1 ]]; then
          printf '{"coveredResources":[]}\n'
        elif [[ "${counter}" -eq 2 ]]; then
          printf '{"coveredResources":[{"resourceType":"AWS_ECR_CONTAINER_IMAGE",'
          printf '"resourceId":"repo@%s","scanType":"PACKAGE",' "${EXPECTED_DIGEST}"
          printf '"scanStatus":{"statusCode":"PENDING","reason":"SCAN_IN_PROGRESS"}}]}\n'
        else
          printf '{"coveredResources":[{"resourceType":"AWS_ECR_CONTAINER_IMAGE",'
          printf '"resourceId":"repo@%s","scanType":"PACKAGE",' "${EXPECTED_DIGEST}"
          printf '"scanStatus":{"statusCode":"ACTIVE","reason":"SUCCESSFUL"},'
          printf '"lastScannedAt":"2026-07-31T00:00:00Z"}]}\n'
        fi
        ;;
      *)
        printf '{"coveredResources":[{"resourceType":"AWS_ECR_CONTAINER_IMAGE",'
        printf '"resourceId":"repo@%s","scanType":"PACKAGE",' "${EXPECTED_DIGEST}"
        printf '"scanStatus":{"statusCode":"ACTIVE","reason":"SUCCESSFUL"},'
        printf '"lastScannedAt":"2026-07-31T00:00:00Z"}]}\n'
        ;;
    esac
    ;;
  *) exit 92 ;;
esac
""",
        encoding="utf-8",
    )
    stub.chmod(0o755)


def _environment(
    tmp_path: Path,
    scenario: str,
    *,
    max_polls: str = "5",
) -> tuple[dict[str, str], Path]:
    bin_directory = tmp_path / "bin"
    bin_directory.mkdir()
    _write_stub(bin_directory)
    state_directory = tmp_path / "state"
    state_directory.mkdir()
    log = tmp_path / "aws.log"
    log.touch()
    output_directory = tmp_path / "evidence"
    return (
        {
            **os.environ,
            "EVIDENCE_MAX_POLLS": max_polls,
            "EVIDENCE_POLL_SECONDS": "0",
            "EXPECTED_DIGEST": DIGEST,
            "EXPECTED_PROFILE": PROFILE,
            "EXPECTED_REPOSITORY": REPOSITORY,
            "FAKE_AWS_LOG": str(log),
            "FAKE_AWS_SCENARIO": scenario,
            "FAKE_AWS_STATE": str(state_directory),
            "PATH": f"{bin_directory}:{os.environ['PATH']}",
        },
        output_directory,
    )


def _run(
    environment: dict[str, str],
    output_directory: Path,
    *,
    phase: str | None = None,
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(  # noqa: S603 - executable and script are fixed trusted paths.
        [
            str(BASH),
            str(SCRIPT),
            *(["--phase", phase] if phase is not None else []),
            "--repository",
            REPOSITORY,
            "--digest",
            DIGEST,
            "--signing-profile-arn",
            PROFILE,
            "--output-dir",
            str(output_directory),
        ],
        check=False,
        capture_output=True,
        env=environment,
        text=True,
        timeout=10,
    )


def _operations(environment: dict[str, str]) -> list[str]:
    return Path(environment["FAKE_AWS_LOG"]).read_text(encoding="utf-8").splitlines()


def test_pending_evidence_becomes_ready_without_logging_content(tmp_path: Path) -> None:
    environment, output_directory = _environment(tmp_path, "pending-ready")

    result = _run(environment, output_directory)

    assert result.returncode == 0, result.stderr
    assert result.stdout == ""
    assert result.stderr == ""
    assert _operations(environment).count("ecr/describe-images") == 1
    assert _operations(environment).count("ecr/describe-image-signing-status") == 2
    assert _operations(environment).count("ecr/describe-image-scan-findings") == 3
    assert _operations(environment).count("inspector2/list-coverage") == 3
    for kind in ("image", "signing", "scan", "coverage"):
        evidence = output_directory / f"normal.{kind}.json"
        assert isinstance(json.loads(evidence.read_text(encoding="utf-8")), dict)


@pytest.mark.parametrize("scenario", ["stale-empty", "stale-identity"])
def test_only_matching_ecr_findings_reach_the_predicate(tmp_path: Path, scenario: str) -> None:
    environment, output = _environment(tmp_path, scenario)
    result = _run(environment, output)
    assert result.returncode == 0, result.stderr
    assert not result.stdout and not result.stderr
    scan = json.loads((output / "normal.scan.json").read_text())
    assert scan["imageScanFindings"]["enhancedFindings"][0]["findingArn"] == "sample"
    assert _operations(environment).count("inspector2/list-findings") == 2
    assert not (output / "inspector-findings.json").exists()


def test_empty_active_scan_requires_a_second_observation(tmp_path: Path) -> None:
    environment, output = _environment(tmp_path, "empty-active")
    assert _run(environment, output).returncode == 0
    assert _operations(environment).count("ecr/describe-image-scan-findings") == 2
    assert _operations(environment).count("inspector2/list-findings") == 2


def test_late_finding_after_two_empty_reads_reaches_signed_predicate(tmp_path: Path) -> None:
    environment, output = _environment(tmp_path, "empty-active", max_polls="2")
    assert _run(environment, output, phase="preflight").returncode == 0
    assert _operations(environment).count("inspector2/list-findings") == 2
    assert not list(output.glob("normal.*"))

    # The same digest and scan timestamp can return a finding after change-set preparation.
    environment["FAKE_AWS_SCENARIO"] = "matched"
    result = _run(environment, output, phase="final")
    assert result.returncode == 0, result.stderr
    assert not result.stdout and not result.stderr
    assert _operations(environment).count("ecr/describe-image-scan-findings") == 3
    assert _operations(environment).count("inspector2/list-findings") == 3
    predicate = create_vulnerability_predicate(
        digest=DIGEST,
        scan=json.loads((output / "normal.scan.json").read_text()),
        coverage=json.loads((output / "normal.coverage.json").read_text()),
        risk_gate_passed=True,
    )
    assert predicate["scanned_at"] == "2026-07-31T00:00:00Z"
    counts = predicate["severity_counts"]
    assert isinstance(counts, dict) and counts["low"] == 1
    assert "CVE-fixture" not in json.dumps(predicate)
    assert {file.name for file in output.iterdir()} == {
        "normal.image.json",
        "normal.signing.json",
        "normal.scan.json",
        "normal.coverage.json",
    }


@pytest.mark.parametrize(
    ("before", "after", "observations"),
    [
        ("empty-active", "empty-active", 3),
        ("empty-active", "new-empty", 4),
        ("matched", "empty-active", 3),
        ("matched", "matched", 2),
    ],
)
def test_refresh_only_repeats_empty_confirmation_for_a_changed_scan(
    tmp_path: Path, before: str, after: str, observations: int
) -> None:
    environment, output = _environment(tmp_path, before)
    assert _run(environment, output, phase="preflight").returncode == 0
    environment["FAKE_AWS_SCENARIO"] = after
    result = _run(environment, output, phase="final")
    assert result.returncode == 0, result.stderr
    assert _operations(environment).count("inspector2/list-findings") == observations
    assert _operations(environment).count("ecr/describe-image-scan-findings") == observations


@pytest.mark.parametrize(
    ("scenario", "message"),
    [
        ("permanent-mismatch", "timed out"),
        ("incomplete-findings", "invalid Inspector findings"),
        ("incomplete-coverage", "invalid Inspector evidence"),
        ("signer-mismatch", "invalid signing evidence"),
    ],
)
def test_failed_refresh_does_not_fall_back_to_preflight(
    tmp_path: Path, scenario: str, message: str
) -> None:
    environment, output = _environment(tmp_path, "empty-active", max_polls="3")
    assert _run(environment, output, phase="preflight").returncode == 0
    environment["FAKE_AWS_SCENARIO"] = scenario
    result = _run(environment, output, phase="final")
    assert result.returncode != 0
    assert message in result.stderr
    assert "CVE-fixture" not in result.stderr
    assert not list(output.iterdir())
    if scenario == "permanent-mismatch":
        # One retry during preflight leaves only one more retry at signing time.
        assert _operations(environment).count("inspector2/list-findings") == 4


def test_refresh_requires_a_preflight_for_this_image(tmp_path: Path) -> None:
    environment, output = _environment(tmp_path, "matched")
    assert _run(environment, output, phase="final").returncode != 0
    assert _operations(environment) == []
    assert _run(environment, output, phase="preflight").returncode == 0
    checkpoint = output / ".release-scan-preflight.json"
    checkpoint.write_text(checkpoint.read_text().replace(DIGEST, f"sha256:{'b' * 64}"))
    result = _run(environment, output, phase="final")
    assert result.returncode != 0
    assert "invalid scan preflight" in result.stderr
    assert not list(output.iterdir())


@pytest.mark.parametrize(
    ("scenario", "message"),
    [("permanent-mismatch", "timed out"), ("incomplete-findings", "invalid Inspector findings")],
)
def test_missing_agreement_never_publishes_scan_evidence(
    tmp_path: Path, scenario: str, message: str
) -> None:
    environment, output = _environment(tmp_path, scenario, max_polls="2")
    result = _run(environment, output)
    assert result.returncode != 0
    assert message in result.stderr
    assert "CVE-fixture" not in result.stderr
    assert not list(output.iterdir())


def test_access_denied_fails_immediately_without_provider_diagnostics(tmp_path: Path) -> None:
    environment, output_directory = _environment(tmp_path, "access-denied")

    result = _run(environment, output_directory)

    assert result.returncode != 0
    assert _operations(environment) == [
        "ecr/describe-images",
        "ecr/describe-image-signing-status",
    ]
    assert "AccessDenied" not in result.stderr
    assert "private diagnostic context" not in result.stderr
    assert "signing query failed" in result.stderr


def test_retryable_aws_error_is_retried(tmp_path: Path) -> None:
    environment, output_directory = _environment(tmp_path, "retryable")

    result = _run(environment, output_directory)

    assert result.returncode == 0, result.stderr
    assert _operations(environment).count("ecr/describe-image-signing-status") == 2


def test_signer_failed_status_fails_immediately(tmp_path: Path) -> None:
    environment, output_directory = _environment(tmp_path, "signer-failed")

    result = _run(environment, output_directory)

    assert result.returncode != 0
    assert "image signing failed" in result.stderr
    assert _operations(environment) == [
        "ecr/describe-images",
        "ecr/describe-image-signing-status",
    ]


def test_signer_profile_mismatch_fails_immediately(tmp_path: Path) -> None:
    environment, output_directory = _environment(tmp_path, "signer-mismatch")

    result = _run(environment, output_directory)

    assert result.returncode != 0
    assert "invalid signing evidence" in result.stderr
    assert _operations(environment) == [
        "ecr/describe-images",
        "ecr/describe-image-signing-status",
    ]


def test_terminal_scan_status_fails_immediately(tmp_path: Path) -> None:
    environment, output_directory = _environment(tmp_path, "scan-terminal")

    result = _run(environment, output_directory)

    assert result.returncode != 0
    assert "terminal state" in result.stderr
    assert _operations(environment) == [
        "ecr/describe-images",
        "ecr/describe-image-signing-status",
        "ecr/describe-image-scan-findings",
    ]


@pytest.mark.parametrize("scenario", ["inspector-terminal", "inspector-duplicate"])
def test_terminal_or_ambiguous_inspector_evidence_fails_immediately(
    tmp_path: Path,
    scenario: str,
) -> None:
    environment, output_directory = _environment(tmp_path, scenario)

    result = _run(environment, output_directory)

    assert result.returncode != 0
    assert "invalid Inspector evidence" in result.stderr
    assert _operations(environment) == [
        "ecr/describe-images",
        "ecr/describe-image-signing-status",
        "ecr/describe-image-scan-findings",
        "inspector2/list-coverage",
    ]


def test_pending_evidence_times_out_at_the_configured_bound(tmp_path: Path) -> None:
    environment, output_directory = _environment(tmp_path, "timeout", max_polls="2")

    result = _run(environment, output_directory)

    assert result.returncode != 0
    assert "timed out" in result.stderr
    assert _operations(environment).count("ecr/describe-images") == 1
    assert _operations(environment).count("ecr/describe-image-signing-status") == 2
    assert _operations(environment).count("ecr/describe-image-scan-findings") == 2
    assert _operations(environment).count("inspector2/list-coverage") == 2


@pytest.mark.parametrize(
    ("variable", "value"),
    [
        ("EVIDENCE_MAX_POLLS", "0"),
        ("EVIDENCE_MAX_POLLS", "01"),
        ("EVIDENCE_POLL_SECONDS", "-1"),
    ],
)
def test_rejects_invalid_polling_configuration(
    tmp_path: Path,
    variable: str,
    value: str,
) -> None:
    environment, output_directory = _environment(tmp_path, "pending-ready")
    environment[variable] = value

    result = _run(environment, output_directory)

    assert result.returncode != 0
    assert _operations(environment) == []
