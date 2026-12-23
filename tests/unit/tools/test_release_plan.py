"""Exercise the actual Core plan shell with local AWS, Syft and uv fixtures."""

import json
import subprocess
import sys
from pathlib import Path

import pytest
from tools.check_notification_workflows import (
    RELEASE_WORKFLOW,
    WORKFLOW_DIRECTORY,
    _workflow_step_block,
)

WORKFLOW = (WORKFLOW_DIRECTORY / RELEASE_WORKFLOW).read_text()
STACKS = ("Stateful", "Runtime", "Operations", "CostGovernance")
TEST_EMAIL = "@".join(("operator", "example.test"))

# Require the whole batch to start before any participant can succeed. The
# timeout only prevents a deadlock when a regression serializes the commands.
BARRIER = r"""
meet() {
  local group=$1 name=$2 count=$3 ready
  touch "$RUNNER_TEMP/$group.$name.started"
  for _ in {1..200}; do
    ready=("$RUNNER_TEMP/$group".*.started)
    if (( ${#ready[@]} == count )); then return 0; fi
    sleep 0.01
  done
  return 99
}
export -f meet
"""


def run_step(
    tmp_path: Path, name: str, stub: str, failure: str
) -> subprocess.CompletedProcess[str]:
    step = _workflow_step_block(WORKFLOW, name)
    script = step.split("        run: |\n", 1)[1]
    return subprocess.run(  # noqa: S603 - fixed workflow, no provider credentials.
        ["/usr/bin/bash", "-e", "-c", BARRIER + stub + "\n" + script],
        cwd=WORKFLOW_DIRECTORY.parents[1],
        env={
            "PATH": "/usr/bin:/bin",
            "PYTHON": sys.executable,
            "RUNNER_TEMP": str(tmp_path),
            "FAILURE": failure,
            "AWS_REGION": "ap-northeast-1",
            "COST_REGION": "us-east-1",
            "MONITOR_ARN": "monitor",
            "RUNTIME_CONFIG_VERSION": "v0004",
            "GITHUB_SHA": "a" * 40,
            "GITHUB_RUN_ID": "456",
            "GITHUB_RUN_ATTEMPT": "2",
            "STUDENT_GACHA_ROLLOUT": "true",
            "RECORDS_PUBLIC_HOSTNAME": "records.example.test",
            "NORMAL_DIGEST": "sha256:" + "b" * 64,
            "NORMAL_REFERENCE": "example.test/image@sha256:" + "b" * 64,
            "ASSET_BUCKET": "bucket",
            "RUNTIME_TEMPLATE_KEY": "template",
            "TOKYO_EXECUTION_ROLE": "tokyo",
            "COST_EXECUTION_ROLE": "cost",
            "OPERATOR_EMAIL": TEST_EMAIL,
        },
        capture_output=True,
        text=True,
        timeout=12,
        check=False,
    )


@pytest.mark.parametrize("failure", ["none", "stack", "signer", "parameters", "monitor"])
def test_preflight_waits_for_four_stacks_then_four_service_checks(
    tmp_path: Path, failure: str
) -> None:
    names = ["openai/api-key", "discord/moderator/public-key", "runtime/v0004"]
    for role in ("moderator", "participant-a", "participant-b", "participant-c"):
        names.extend((f"discord/{role}/token", f"personas/v0004/{role}"))
    parameters = [
        dict(
            Name=f"/shittim-chest/production/{name}",
            Version=1,
            Type="SecureString",
            Tier="Standard",
        )
        for name in names
    ]
    if failure == "parameters":
        parameters.pop()
    (tmp_path / "ssm").write_text(json.dumps({"Parameters": parameters}))
    result = run_step(
        tmp_path,
        "Fail fast on unstable stacks, stale plans, and unavailable AWS APIs",
        r"""
aws() {
  case "$2" in
    describe-stacks)
      meet stacks "$6" 4 || return 99
      if [[ $FAILURE == stack && $6 == *-Runtime ]]; then echo UPDATE_IN_PROGRESS
      else echo UPDATE_COMPLETE; fi ;;
    list-change-sets) echo '{"Summaries":[]}' ;;
    get-signing-profile|list-account-permissions|describe-parameters|get-anomaly-monitors)
      meet services "$1" 4
      case "$1" in
        signer) [[ $FAILURE != signer ]] ;;
        ssm) cat "$RUNNER_TEMP/ssm" ;;
        ce)
          if [[ $FAILURE == monitor ]]; then echo '{"AnomalyMonitors":[]}'
          else echo '{"AnomalyMonitors":[{}]}'; fi ;;
      esac ;;
    describe-repositories|list-coverage|describe-events) touch "$RUNNER_TEMP/$2" ;;
    *) return 98 ;;
  esac
}
""",
        failure,
    )
    assert (result.returncode == 0) == (failure == "none"), result.stderr
    assert (tmp_path / "list-coverage").exists() == (failure != "stack")
    assert (tmp_path / "describe-repositories").exists() == (failure not in {"stack", "signer"})
    assert (tmp_path / "describe-events").exists() == (failure not in {"stack", "monitor"})


@pytest.mark.parametrize("failure", ["none", "base", "production", "invalid-digest"])
def test_both_syft_inventories_must_finish_before_vex(tmp_path: Path, failure: str) -> None:
    evidence = tmp_path / "dhi-evidence"
    evidence.mkdir()
    (evidence / "base-digest.txt").write_text(
        "invalid" if failure == "invalid-digest" else "sha256:" + "c" * 64
    )
    syft = tmp_path / "syft"
    syft.write_text(
        r"""#!/usr/bin/bash
set -eu
case "$1" in
  registry:dhi.io/python@sha256:*) kind=base ;;
  "registry:$NORMAL_REFERENCE") kind=production ;;
  *) exit 98 ;;
esac
meet syft "$kind" 2
shift
while (( $# )); do
  [[ $1 == --output ]]
  touch "${2#*=}"
  shift 2
done
touch "$RUNNER_TEMP/$kind.finished"
[[ $FAILURE != "$kind" ]]
"""
    )
    syft.chmod(0o755)
    result = run_step(
        tmp_path,
        "Generate the pushed-digest SPDX SBOM",
        r"""
uv() {
  [[ -f $RUNNER_TEMP/dhi-evidence/base.syft.json && -f $RUNNER_TEMP/normal.syft.json ]]
  [[ -f $RUNNER_TEMP/normal.spdx.json ]]
  echo "$4 $5" >> "$RUNNER_TEMP/consumers"
}
""",
        failure,
    )
    assert (result.returncode == 0) == (failure == "none"), result.stderr
    if failure == "invalid-digest":
        assert not list(tmp_path.glob("*.started"))
        assert not (tmp_path / "consumers").exists()
        return
    assert (tmp_path / "base.finished").exists() and (tmp_path / "production.finished").exists()
    if failure == "none":
        assert (tmp_path / "consumers").read_text().splitlines() == [
            f"tools/check_image_sbom.py {tmp_path}/normal.spdx.json",
            "-m tools.derive_dhi_vex",
        ]
    else:
        assert not (tmp_path / "consumers").exists()


@pytest.mark.parametrize("failure", ["none", "noop", "mismatch", *STACKS])
def test_change_sets_run_in_pairs_and_keep_individual_arns_and_diagnostics(
    tmp_path: Path, failure: str
) -> None:
    (tmp_path / "lambda-bundle.json").write_text(json.dumps({"key": "lambda", "sha256": "a" * 64}))
    result = run_step(
        tmp_path,
        "Prepare immutable CloudFormation change sets",
        r"""
uv() {
  # Use the real offline rollout resolver and change-set validator.
  [[ $1 == run && $2 == --frozen && $3 == python ]]
  "$PYTHON" "${@:4}"
}
aws() {
  local kind arn status=CREATE_COMPLETE execution=AVAILABLE reason=""
  case "$2" in
    describe-stacks)
      kind=${6##*-}
      echo "lookup $kind" >&2
      case "$kind" in
        Stateful|Runtime) meet first "$kind" 2 || return 99 ;;
        Operations|CostGovernance)
          [[ -s $RUNNER_TEMP/Stateful.change-set.json &&
            -s $RUNNER_TEMP/Runtime.change-set.json ]] || return 98
          meet second "$kind" 2 || return 99 ;;
      esac
      echo UPDATE_COMPLETE ;;
    create-change-set)
      kind=${6##*-}
      arn="arn:aws:cloudformation:$4:000000000000:changeSet/$8/$kind"
      if [[ $FAILURE == "$kind" || $FAILURE == noop ]]; then
        status=FAILED
        execution=UNAVAILABLE
        reason="rejected $OPERATOR_EMAIL"
        if [[ $FAILURE == noop ]]; then reason="didn't contain changes"; fi
      fi
      jq -n --arg id "$arn" --arg stack "$6" --arg reason "$reason" \
        --arg status "$status" --arg execution "$execution" --args '
        {StackName:$stack,ChangeSetId:$id,Status:$status,ExecutionStatus:$execution,
         StatusReason:$reason,Parameters:[
           $ARGS.positional[] | select(startswith("ParameterKey=")) |
           sub("^ParameterKey=";"") | split(",ParameterValue=") |
           {ParameterKey:.[0],ParameterValue:
             (if .[0]=="OperatorNotificationEmail" then "****" else .[1] end)}
         ]}' -- "$@" > "$RUNNER_TEMP/$kind.reply" || return 97
      echo "$arn" ;;
    describe-change-set)
      kind=${6##*/}
      jq -e --arg id "$6" 'values == {("ShittimChest-Prod-"+($id|split("/")[-1])):$id}' \
        "$RUNNER_TEMP/$kind.change-set-arn.json" >/dev/null || return 96
      if [[ $7 == --query ]]; then
        jq -r .Status "$RUNNER_TEMP/$kind.reply"
      elif [[ $FAILURE == mismatch && $kind == Runtime ]]; then
        jq '.ChangeSetId="wrong"' "$RUNNER_TEMP/$kind.reply"
      else
        cat "$RUNNER_TEMP/$kind.reply"
      fi ;;
    *) return 95 ;;
  esac
}
""",
        failure,
    )
    assert (result.returncode == 0) == (failure in {"none", "noop"}), result.stderr
    assert TEST_EMAIL not in result.stdout + result.stderr
    assert not list(tmp_path.glob("*.failed-change-set.raw.json"))
    started = {p.name.split(".")[1] for p in tmp_path.glob("*.started")}
    expected = set(STACKS[:2] if failure in STACKS[:2] else STACKS)
    assert started == expected
    for kind in expected:
        assert (tmp_path / f"{kind}.describe-stack.error").read_text() == f"lookup {kind}\n"
    assert {p.name.split(".")[0] for p in tmp_path.glob("*.change-set-arn.json")} == expected
    assert {p.name.split(".")[0] for p in tmp_path.glob("*.change-set.json")} == expected - {
        failure
    }
    merged = tmp_path / "change-sets.json"
    if failure in STACKS:
        assert not merged.exists()
        evidence = json.loads((tmp_path / f"{failure}.change-set-failure.json").read_text())
        assert evidence["artifact"] == failure
        assert evidence["status_reason"] == "rejected <redacted-email>"
    elif failure == "mismatch":
        assert "change set identity is invalid" in result.stderr
    else:
        assert json.loads(merged.read_text()) == {
            f"ShittimChest-Prod-{kind}": json.loads((tmp_path / f"{kind}.reply").read_text())[
                "ChangeSetId"
            ]
            for kind in STACKS
        }
