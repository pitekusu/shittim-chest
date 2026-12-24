# SPDX-License-Identifier: MIT
"""Enforce notification and production Deploy Guard workflow trust boundaries."""

from __future__ import annotations

import json
import re
import sys
from functools import lru_cache
from pathlib import Path

REPOSITORY_ROOT = Path(__file__).resolve().parents[1]
WORKFLOW_DIRECTORY = REPOSITORY_ROOT / ".github" / "workflows"
ALLOWED_TARGET_WORKFLOW = "discord-repository-events.yml"
DEPLOY_GUARD_WORKFLOW = "production-deploy-guard.yml"
RELEASE_WORKFLOW = "release.yml"
RELEASE_ATTESTATION_VERIFIER = "tools/verify_release_image_attestations.sh"
DRIFT_WORKFLOW = "drift.yml"
RECORDS_CI_WORKFLOW = "records-ci.yml"
RECORDS_RELEASE_WORKFLOW = "records-release.yml"
RECORDS_BACKFILL_WORKFLOW = "records-backfill.yml"
ANDROID_RELEASE_WORKFLOW = "android-release.yml"
ROSTER_UPDATE_WORKFLOW = "student-gacha-roster-update.yml"
ROSTER_RELEASE_WORKFLOW = "student-gacha-roster-release.yml"
ROSTER_PUBLISH_WORKFLOW = "student-gacha-roster-publish.yml"
WORKFLOW_RUN_NOTIFICATION = "discord-workflow-run.yml"
PINNED_BUILDX_VERSION = "v0.39.1"
PERMISSIONS_KEY = re.compile(r"(?<![a-zA-Z0-9_-])(?:\"|')?permissions(?:\"|')?\s*:")
YAML_HEXADECIMAL_ESCAPE = re.compile(r"\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8}))")
AWS_OR_DEPLOY_CAPABILITY = re.compile(
    r"secrets\.AWS[A-Z0-9_]*|"
    r"aws-actions/(?:configure-aws-credentials|amazon-ecr-login|amazon-ecs-deploy-task-definition)@|"
    r"\bAWS_(?:DEPLOY_GUARD_)?ROLE_ARN\b|"
    r"\baws\s+(?:cloudformation|dynamodb|ecr|ecs|ssm|sts)\b|"
    r"\bcdk\s+deploy\b|"
    r"\bgh\s+workflow\s+run\b|/(?:dispatches|repository_dispatch)\b|"
    r"\bdocker\s+(?:buildx\s+)?push\b|\bpublish-image-attestations\b|"
    r"^\s+environment:\s*production\s*(?:#.*)?$",
    re.MULTILINE,
)

PINNED_SETUP_VP = "voidzero-dev/setup-vp@18364cd6654b7cbd8e66ce9e864c858e19681f28 # v1.23.1"
RECORDS_WEB_SETUP = (
    f"uses: {PINNED_SETUP_VP}",
    "node-version: ${{ env.NODE_VERSION }}",
    "working-directory: apps/records-web",
    "run-install: false",
    "cache: true",
    "cache-toolchain: true",
    "cache-save: ${{ github.ref == 'refs/heads/main' }}",
)
PINNED_PNPM_VERSION_CHECK = (
    'test "$(pnpm --version)" = "$(node -p \''
    'require("./package.json").packageManager.slice("pnpm@".length)\')"'
)


class WorkflowPolicyError(RuntimeError):
    """Raised when the target-workflow trust boundary is widened."""


def validate_notification_workflows(directory: Path = WORKFLOW_DIRECTORY) -> int:
    """Validate every target trigger and the one approved workflow."""

    _validate_permission_syntax(directory)
    _validate_consistent_action_pins(directory)
    _validate_grype_database_action(directory)
    _validate_android_jdk_action(directory)
    _validate_pinned_container_builder(directory)
    target_files: list[Path] = []
    for path in sorted((*directory.glob("*.yml"), *directory.glob("*.yaml"))):
        text = path.read_text(encoding="utf-8")
        if any(
            "pull_request_target" in line and not line.lstrip().startswith("#")
            for line in text.splitlines()
        ):
            target_files.append(path)
    names = [path.name for path in target_files]
    if names != [ALLOWED_TARGET_WORKFLOW]:
        raise WorkflowPolicyError(
            "pull_request_target is restricted to the Discord repository-events workflow"
        )
    text = target_files[0].read_text(encoding="utf-8")
    forbidden = {
        "PR head checkout": re.compile(
            r"github\.(?:head_ref|event\.pull_request\.head\.(?:sha|ref))"
        ),
        "artifact action": re.compile(r"actions/(?:download|upload)-artifact@"),
        "cache action": re.compile(r"actions/cache@|cache-from:|cache-to:"),
        "self-hosted runner": re.compile(r"runs-on:\s*self-hosted"),
    }
    for label, pattern in forbidden.items():
        if pattern.search(text):
            raise WorkflowPolicyError(f"target workflow contains forbidden {label}")
    if _contains_untrusted_run_expression(text):
        raise WorkflowPolicyError(
            "target workflow contains forbidden untrusted event expression in run"
        )
    required = (
        "permissions: {}",
        "contents: read",
        "pull-requests: read",
        "ref: ${{ github.sha }}",
        "persist-credentials: false",
        "github.event.pull_request.user.login != 'dependabot[bot]'",
    )
    for marker in required:
        if marker not in text:
            raise WorkflowPolicyError(f"target workflow lacks required policy marker: {marker}")
    expected_target_permissions = (
        (),
        (("contents", "read"), ("pull-requests", "read")),
        (("contents", "read"), ("pull-requests", "read")),
    )
    if _permission_blocks(text) != expected_target_permissions:
        raise WorkflowPolicyError("target workflow permissions must remain exactly read-only")
    if text.count("uses: actions/checkout@") != 2 or text.count("ref: ${{ github.sha }}") != 2:
        raise WorkflowPolicyError("every checkout must use the trusted github.sha ref")
    secret_references = set(re.findall(r"secrets\.([A-Z0-9_]+)", text))
    if secret_references != {"DISCORD_WEBHOOK_URL"}:
        raise WorkflowPolicyError("target workflow may use only DISCORD_WEBHOOK_URL")
    _validate_deploy_guard(directory)
    _validate_release(directory)
    _validate_ci_container_risk(directory)
    _validate_dhi_vex_evidence(directory)
    _validate_ci_path_isolation(directory)
    _validate_android_ci(directory)
    _validate_records_workflows(directory)
    _validate_android_release(directory)
    _validate_drift(directory)
    _validate_roster_update(directory)
    _validate_aws_capability_boundary(directory)
    _validate_roster_release(directory)
    _validate_workflow_run_allowlist(directory)
    _validate_vulnerability_alerts_permission(directory)
    return 1


def _validate_pinned_container_builder(directory: Path) -> None:
    expected = (
        f"          version: {PINNED_BUILDX_VERSION}\n"
        "          driver-opts: |\n"
        "            image=${{ steps.buildkit-image.outputs.image }}"
    )
    for workflow, step_name in (
        ("ci.yml", "Set up Docker Buildx"),
        (RELEASE_WORKFLOW, "Set up Buildx"),
    ):
        text = (directory / workflow).read_text(encoding="utf-8")
        block = _workflow_step_block(text, step_name)
        image_pin = _workflow_step_block(text, "Read the shared BuildKit image pin")
        if (
            text.count("uses: docker/setup-buildx-action@") != 1
            or block.count("uses: docker/setup-buildx-action@") != 1
            or block.count(expected) != 1
            or "id: buildkit-image" not in image_pin
            or "image=$(python3 tools/container_images.py buildkit)" not in image_pin
            or 'echo "image=${image}" >> "${GITHUB_OUTPUT}"' not in image_pin
        ):
            raise WorkflowPolicyError(
                f"{workflow} must pin the approved Buildx client and BuildKit image digest"
            )


def _contains_untrusted_run_expression(text: str) -> bool:
    return _contains_run_expression(text, "${{ github.event.")


def _contains_run_expression(text: str, expression: str) -> bool:
    lines = text.splitlines()
    for index, line in enumerate(lines):
        match = re.match(r"^(\s*)run:\s*(.*)$", line)
        if match is None:
            continue
        indentation = len(match.group(1))
        remainder = match.group(2)
        if expression in remainder:
            return True
        if remainder not in {"|", ">", "|-", ">-", "|+", ">+"}:
            continue
        for nested in lines[index + 1 :]:
            if nested.strip() and len(nested) - len(nested.lstrip()) <= indentation:
                break
            if expression in nested:
                return True
    return False


def _validate_deploy_guard(directory: Path) -> None:
    path = directory / DEPLOY_GUARD_WORKFLOW
    if not path.is_file():
        raise WorkflowPolicyError("the production Deploy Guard workflow is required")
    text = path.read_text(encoding="utf-8")
    if _top_level_triggers(text) != ("workflow_dispatch",):
        raise WorkflowPolicyError("Deploy Guard must use exactly the workflow_dispatch trigger")
    forbidden = {
        "production environment": re.compile(r"(?m)^\s+environment:\s*production\s*(?:#.*)?$"),
        "AWS secret": re.compile(r"secrets\.(?:AWS|DYNAMODB|DEPLOY)[A-Z0-9_]*"),
        "AWS CLI operation": re.compile(r"\baws\s+(?:cloudformation|dynamodb|ecr|ecs|ssm|sts)\b"),
        "deployment command": re.compile(
            r"\bcdk\s+deploy\b|\bdocker\s+(?:buildx\s+)?push\b|"
            r"\bpublish-image-attestations\b|"
            r"aws-actions/(?:amazon-ecr-login|amazon-ecs-deploy-task-definition)@"
        ),
        "self-hosted runner": re.compile(r"runs-on:\s*self-hosted"),
        "deploy job": re.compile(r"(?m)^  deploy:\s*$|^\s+name:\s*deploy\s*$"),
    }
    for label, pattern in forbidden.items():
        if pattern.search(text):
            raise WorkflowPolicyError(f"Deploy Guard contains forbidden {label}")
    required = (
        "name: Production Deploy Guard",
        "  workflow_dispatch:",
        "      break_glass:",
        "        type: boolean",
        "      break_glass_reason:",
        "        type: choice",
        "          - none",
        "          - incident-response",
        "          - security-investigation",
        "          - service-recovery",
        "permissions: {}",
        "cancel-in-progress: false",
        "contents: read",
        "id-token: write",
        "EXPECTED_REF: refs/heads/main",
        '--actor "${GITHUB_TRIGGERING_ACTOR}"',
        "persist-credentials: false",
        "aws-actions/configure-aws-credentials@789683517d297d8e6dae7a179e3ab5483a61a739",
        "vars.AWS_DEPLOY_GUARD_ROLE_ARN",
        "vars.DYNAMODB_TABLE_NAME",
        "BREAK_GLASS_REASON: ${{ inputs.break_glass_reason }}",
        "python -m tools.control_records guard",
        "--audit-output",
        "if: always()",
        "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
        "if-no-files-found: error",
        "retention-days: 90",
    )
    for marker in required:
        if marker not in text:
            raise WorkflowPolicyError(f"Deploy Guard lacks required policy marker: {marker}")
    _validate_canonical_deploy_guard_permissions(text)
    if _contains_run_expression(text, "${{ inputs.break_glass_reason }}"):
        raise WorkflowPolicyError("Deploy Guard must pass break-glass reason through env")


def _validate_aws_capability_boundary(directory: Path) -> None:
    approved = {
        DEPLOY_GUARD_WORKFLOW,
        RELEASE_WORKFLOW,
        DRIFT_WORKFLOW,
        RECORDS_RELEASE_WORKFLOW,
        RECORDS_BACKFILL_WORKFLOW,
        ROSTER_RELEASE_WORKFLOW,
        ROSTER_PUBLISH_WORKFLOW,
    }
    for path in sorted((*directory.glob("*.yml"), *directory.glob("*.yaml"))):
        if path.name in approved:
            continue
        text = path.read_text(encoding="utf-8")
        # These workflows have separate exact per-job permission checks.
        forbidden_permissions = path.name not in {
            ANDROID_RELEASE_WORKFLOW,
            ROSTER_UPDATE_WORKFLOW,
        } and _contains_forbidden_non_guard_permissions(text)
        if forbidden_permissions or AWS_OR_DEPLOY_CAPABILITY.search(text):
            raise WorkflowPolicyError(
                f"workflow {path.name} contains AWS or deployment capability outside Deploy Guard"
            )


_ROSTER_PUBLISH_CALL = (
    "    permissions:\n"
    "      actions: read\n"
    "      checks: read\n"
    "      contents: read\n"
    "      id-token: write\n"
    f"    uses: ./.github/workflows/{ROSTER_PUBLISH_WORKFLOW}\n"
    "    with:\n"
)


def _roster_steps(job: str, label: str) -> list[list[str]]:
    """Compare executable steps without freezing display names or reviewed Action updates."""
    _require_full_action_pins(job, label)
    steps = job.partition("\n    steps:\n")[2]
    blocks = re.split(r"(?m)^      - name: [^\n]+\n", steps)
    if blocks[0] or len(blocks) < 2:
        raise WorkflowPolicyError(f"{label} requires literal named steps")
    return [
        [
            re.sub(r"^(uses: [^@ ]+)@[a-f0-9]{40}(?: +#.*)?$", r"\1", line.strip())
            for line in block.splitlines()
            if line.strip()
        ]
        for block in blocks[1:]
    ]


def _check_roster_checkout(steps: list[list[str]], label: str) -> None:
    if (
        len(steps) != 3
        or steps[0][:2] != ["working-directory: ${{ runner.temp }}", "run: |"]
        or steps[0][-1:] != ["PY_TLS"]
        or steps[1]
        != [
            "uses: actions/checkout",
            "with:",
            "ref: ${{ github.sha }}",
            "persist-credentials: false",
        ]
        or steps[2] != ["uses: ./.github/actions/configure-tls"]
    ):
        raise WorkflowPolicyError(f"{label} requires a credential-free trusted checkout")


def _validate_roster_update(directory: Path) -> None:
    """Only the fixed reusable publisher may receive OIDC from the roster updater."""
    path = directory / ROSTER_UPDATE_WORKFLOW
    if not path.is_file():
        raise WorkflowPolicyError("Roster update workflow is required")
    text = path.read_text(encoding="utf-8")
    header, _, jobs = text.partition("\njobs:\n")
    if (
        _top_level_triggers(header) != ("schedule", "workflow_dispatch")
        or re.findall(r"(?m)^  (\S.*)$", jobs) != ["calendar:", "update:", "dispatch:"]
        or "concurrency:\n  group: student-gacha-roster-update\n  cancel-in-progress: false\n"
        not in header
        or "continue-on-error:" in text
        or _contains_untrusted_run_expression(text)
        or _contains_run_expression(text, "${{ inputs.")
    ):
        raise WorkflowPolicyError("Roster update requires the scheduled or manual main workflow")
    calendar = _workflow_job_block(jobs, "calendar")
    update = _workflow_job_block(jobs, "update")
    dispatch = _workflow_job_block(jobs, "dispatch")
    main = "github.ref == 'refs/heads/main'"
    if (
        "permissions: {}" not in header.splitlines()
        or _permission_blocks(header) != ((),)
        or _permission_blocks(calendar)
        or _permission_blocks(update) != ((("contents", "read"),),)
        or dispatch.rstrip()
        != (
            "  dispatch:\n"
            "    needs: update\n"
            f"    if: {main} && needs.update.outputs.digest != ''\n"
            f"{_ROSTER_PUBLISH_CALL}"
            "      expected_sha: ${{ github.sha }}\n"
            "      expected_digest: ${{ needs.update.outputs.digest }}"
        )
    ):
        raise WorkflowPolicyError("Roster update must limit OIDC to its SHA-bound publisher")
    if (
        f"    if: github.repository == 'pitekusu/shittim-chest' && {main}"
        not in calendar.splitlines()
        or "      due: ${{ steps.calendar.outputs.due }}" not in calendar.splitlines()
        or f"    needs: calendar\n    if: {main} && needs.calendar.outputs.due == 'true'\n"
        not in update
        or "      digest: ${{ steps.compare.outputs.digest }}" not in update.splitlines()
        or "    environment: student-gacha-roster-update" not in update.splitlines()
        or text.count("environment:") != 1
        or re.findall(r"(?m)^    runs-on: (.+)$", jobs) != ["ubuntu-26.04"] * 2
        or re.search(r"(?m)^\s*(?:-\s*)?uses:", calendar)
        or re.findall(r"(?m)^\s*(?:-\s*)?run: (.+)$", calendar) != ["|"]
        or len(re.findall(r"(?i)\bsecrets\b", text)) != 1
        or text.count("steps.app.outputs") != 1
        or text.count("github.token") != 1
    ):
        raise WorkflowPolicyError("Roster update must retain its main and Environment gates")

    steps = _roster_steps(update, "Roster update")
    _check_roster_checkout(steps[:3], "Roster update")
    # No owner/repositories override or PR permissions. Only commit receives the App token.
    changed = "if: steps.compare.outputs.changed == 'true'"
    if steps[3:] != [
        [
            "id: compare",
            "env:",
            "GH_TOKEN: ${{ github.token }}",
            "run: python3 -m tools.maintain_student_gacha_roster compare",
        ],
        [
            changed,
            "id: app",
            "uses: actions/create-github-app-token",
            "with:",
            "client-id: ${{ vars.ROSTER_APP_CLIENT_ID }}",
            "private-key: ${{ secrets.ROSTER_APP_PRIVATE_KEY }}",
            "permission-contents: write",
        ],
        [
            changed,
            "env:",
            "GH_TOKEN: ${{ steps.app.outputs.token }}",
            "ROSTER_BASE: ${{ steps.compare.outputs.base }}",
            "ROSTER_DIGEST: ${{ steps.compare.outputs.digest }}",
            "run: python3 -m tools.maintain_student_gacha_roster commit",
        ],
    ]:
        raise WorkflowPolicyError("Roster update must bind the contents-only App to verified data")


def _validate_roster_release(directory: Path) -> None:
    """Fence the roster-only AWS publication from general deployment workflows."""
    caller = (directory / ROSTER_RELEASE_WORKFLOW).read_text(encoding="utf-8")
    publisher = (directory / ROSTER_PUBLISH_WORKFLOW).read_text(encoding="utf-8")
    for text, trigger in ((caller, "workflow_dispatch"), (publisher, "workflow_call")):
        header = text.partition("\njobs:\n")[0]
        inputs = re.sub(r'(?m)^        description: "[^"\n]+"\n', "", header)
        if (
            _top_level_triggers(header) != (trigger,)
            or f"on:\n  {trigger}:\n    inputs:\n"
            "      expected_digest:\n        required: true\n        type: string\n"
            "      expected_sha:\n        required: true\n        type: string\n\n"
            "permissions: {}\n"
            not in inputs
        ):
            raise WorkflowPolicyError(f"Roster release must require SHA and digest via {trigger}")
        if (
            _permission_blocks(text) != ((), _permission_blocks(_ROSTER_PUBLISH_CALL)[0])
            or re.search(
                r"(?im)^\s*(?:if:|continue-on-error:)|\bsecrets\b|"
                r"\b(?:aws|gh workflow run|cdk deploy)\s+|runs-on:\s*self-hosted",
                text,
            )
            or _contains_untrusted_run_expression(text)
            or _contains_run_expression(text, "${{ inputs.")
        ):
            raise WorkflowPolicyError("Roster release contains unauthorized workflow capability")
    if caller.partition("\njobs:\n")[2].rstrip() != (
        "  publish:\n"
        f"{_ROSTER_PUBLISH_CALL}"
        "      expected_digest: ${{ inputs.expected_digest }}\n"
        "      expected_sha: ${{ inputs.expected_sha }}"
    ):
        raise WorkflowPolicyError("Roster release must pass only the requested SHA and digest")
    if (
        "concurrency:" in caller
        or "concurrency:\n  group: student-gacha-roster-release\n  cancel-in-progress: false\n"
        not in publisher
        or "environment:" in caller
        or re.findall(r"(?m)^\s*environment:\s*(.+)$", publisher) != ["student-gacha-roster"]
        or re.findall(r"(?m)^  (\S.*)$", publisher.partition("\njobs:\n")[2]) != ["publish:"]
        or "    runs-on: ubuntu-26.04" not in publisher.splitlines()
    ):
        raise WorkflowPolicyError("Roster release must serialize in its isolated Environment")

    steps = _roster_steps(publisher, "Roster release publisher")
    _check_roster_checkout(steps[1:4], "Roster release publisher")
    workflows = "${GITHUB_REPOSITORY}/.github/workflows"
    update = f'"{workflows}/{ROSTER_UPDATE_WORKFLOW}@refs/heads/main:"'
    manual = f'"{workflows}/{ROSTER_RELEASE_WORKFLOW}@refs/heads/main:"'
    if steps[0] != [
        "env:",
        "EXPECTED_SHA: ${{ inputs.expected_sha }}",
        "RELEASE_ENABLED: ${{ vars.STUDENT_GACHA_ROSTER_RELEASE_ENABLED }}",
        "run: |",
        'test "${RELEASE_ENABLED}" = true',
        'test "${GITHUB_REPOSITORY}" = pitekusu/shittim-chest',
        'test "${GITHUB_REPOSITORY_ID}" = 1302516701',
        'test "${GITHUB_REF}" = refs/heads/main',
        'case "${GITHUB_WORKFLOW_REF}:${GITHUB_EVENT_NAME}" in',
        f"{update}schedule|\\",
        f"{update}workflow_dispatch|\\",
        f"{manual}workflow_dispatch) ;;",
        "*) exit 1 ;;",
        "esac",
        '[[ "${EXPECTED_SHA}" =~ ^[a-f0-9]{40}$ ]]',
        'test "${GITHUB_SHA}" = "${EXPECTED_SHA}"',
        'test "${GITHUB_WORKFLOW_SHA}" = "${EXPECTED_SHA}"',
    ]:
        raise WorkflowPolicyError("Roster release must verify the approved main workflow and SHA")
    if len(steps) != 8 or steps[4] != [
        "id: source",
        "env:",
        "ROSTER_DIGEST: ${{ inputs.expected_digest }}",
        "GH_TOKEN: ${{ github.token }}",
        "run: |",
        'test "$(gh api "repos/${GITHUB_REPOSITORY}/git/ref/heads/main" '
        '--jq \'.object.sha\')" = "${GITHUB_SHA}"',
        "python3 tools/check_release_ci.py",
        "python3 -m tools.maintain_student_gacha_roster prepare",
        "python3 -m tools.update_student_gacha_roster --check --roster "
        '"$RUNNER_TEMP/roster-candidate.json"',
    ]:
        raise WorkflowPolicyError("Roster release must verify same-SHA CI and the selected roster")
    if (
        steps[5]
        != [
            "id: identity",
            "env:",
            "RELEASE_PLAN_ROLE: ${{ vars.AWS_RELEASE_PLAN_ROLE_ARN }}",
            "run: |",
            '[[ "${RELEASE_PLAN_ROLE}" =~ ^arn:aws:iam::([0-9]{12}):'
            "role/ShittimChest-Prod-GitHub-ReleasePlan$ ]]",
            "account=${BASH_REMATCH[1]}",
            'echo "::add-mask::${account}"',
            "{",
            'echo "account=${account}"',
            'echo "role=arn:aws:iam::${account}:role/'
            'ShittimChest-Prod-GitHub-StudentGachaRosterRelease"',
            '} >> "${GITHUB_OUTPUT}"',
        ]
        or steps[6]
        != [
            "uses: aws-actions/configure-aws-credentials",
            "with:",
            "role-to-assume: ${{ steps.identity.outputs.role }}",
            "aws-region: ${{ env.AWS_REGION }}",
            "allowed-account-ids: ${{ steps.identity.outputs.account }}",
            "role-session-name: roster-${{ github.run_id }}-${{ github.run_attempt }}",
            "role-duration-seconds: 900",
            "mask-aws-account-id: true",
            "unset-current-credentials: true",
            "retry-max-attempts: 3",
            "action-timeout-s: 60",
        ]
        or steps[7]
        != [
            "env:",
            "GH_TOKEN: ${{ github.token }}",
            "ROSTER_DIGEST: ${{ inputs.expected_digest }}",
            "ROSTER_COMMIT: ${{ steps.source.outputs.commit }}",
            "ROSTER_ACCOUNT: ${{ steps.identity.outputs.account }}",
            "run: bash tools/publish_student_gacha_roster.sh",
        ]
    ):
        raise WorkflowPolicyError("Roster release must publish only through its isolated role")


def _validate_android_release(directory: Path) -> None:
    """Allow narrowly scoped Play OIDC without exempting the workflow from AWS policy."""

    path = directory / ANDROID_RELEASE_WORKFLOW
    if not path.is_file():
        return
    text = path.read_text(encoding="utf-8")
    if _top_level_triggers(text) != ("workflow_dispatch",):
        raise WorkflowPolicyError("Android Release must use exactly workflow_dispatch")
    if (
        _permission_blocks(text)
        != (
            (),
            (("actions", "read"), ("contents", "read"), ("id-token", "write")),
        )
        or re.search(r"(?m)^permissions: \{\}$", text) is None
    ):
        raise WorkflowPolicyError("Android Release permissions are not canonical")
    _require_full_action_pins(text, "Android Release")
    job_names = re.findall(r"(?m)^  ([a-zA-Z0-9_-]+):\s*$", text.split("jobs:\n", 1)[-1])
    if job_names != ["release"]:
        raise WorkflowPolicyError("Android Release must have one literal release job")
    job = _workflow_job_block(text, "release")
    if any(
        marker not in job.splitlines()
        for marker in (
            "    if: github.repository == 'pitekusu/shittim-chest' "
            "&& github.ref == 'refs/heads/main'",
            "    environment: android-internal",
        )
    ):
        raise WorkflowPolicyError("Android Release must retain its trusted main-only boundary")
    required = (
        "cancel-in-progress: false",
        "ref: ${{ github.sha }}",
        "persist-credentials: false",
    )
    if any(marker not in text for marker in required) or "continue-on-error:" in text:
        raise WorkflowPolicyError("Android Release must retain its trusted main-only boundary")
    if _contains_untrusted_run_expression(text) or _contains_run_expression(text, "${{ inputs."):
        raise WorkflowPolicyError("Android Release must pass untrusted inputs through env")
    notes_input = re.search(r"(?m)^      release_notes_ja:\n((?: {8}.+\n)+)", text)
    notes_fields = (
        re.findall(r"(?m)^        ([a-z_]+):[ \t]*(.*)$", notes_input.group(1))
        if notes_input is not None
        else []
    )
    if (
        len(notes_fields) != 3
        or set(dict(notes_fields)) != {"description", "type", "required"}
        or dict(notes_fields).get("type") != "string"
        or dict(notes_fields).get("required") != "true"
    ):
        raise WorkflowPolicyError("Android Release must require release notes without a default")
    protected_steps = (
        "Require successful same-SHA main CI and CodeQL",
        "Authenticate only to inspect current Play versions",
        "Verify signature certificate package version and immutable bundle digest",
        "Renew federated credentials immediately before publishing",
        "Upload the verified AAB to the closed track with the maintained Action",
        "Read back the submitted closed track and bundle digest",
        "Retain only non-secret verification and submission receipt",
        "Remove private signing Firebase and Gradle log files",
    )
    if any(text.count(f"      - name: {name}\n") != 1 for name in protected_steps):
        raise WorkflowPolicyError("Android Release must retain its mandatory trust-boundary steps")
    positions = [text.index(f"      - name: {name}\n") for name in protected_steps]
    if positions != sorted(positions):
        raise WorkflowPolicyError(
            "Android Release must verify its bundle before renewed auth and publish"
        )
    materialize_name = "Prepare private upload signing and Firebase inputs"
    materialize = _workflow_step_block(text, materialize_name)
    if (
        text.count(f"      - name: {materialize_name}\n") != 1
        or materialize.count(
            'run: uv run --frozen python -m tools.android_release materialize --state "${STATE}"'
        )
        != 1
        or materialize.count("          RELEASE_NOTES_JA: ${{ inputs.release_notes_ja }}\n") != 1
        or "        if:" in materialize
        or text.index(f"      - name: {materialize_name}\n") > positions[1]
    ):
        raise WorkflowPolicyError(
            "Android Release must validate release notes before Play inspection"
        )
    for name, action in ((protected_steps[2], "verify"), (protected_steps[5], "readback")):
        block = _workflow_step_block(text, name)
        command = (
            f'run: uv run --frozen python -m tools.android_release {action} --state "${{STATE}}"'
        )
        if block.count(command) != 1 or "        if:" in block:
            raise WorkflowPolicyError(
                "Android Release must verify and read back only after prior steps succeed"
            )
    gate = _workflow_step_block(text, "Require successful same-SHA main CI and CodeQL")
    if (
        gate.count("uv run --frozen python tools/check_release_ci.py") != 1
        or "GH_TOKEN: ${{ github.token }}" not in gate
        or 'test "${RELEASE_ENABLED}" = true' not in gate
        or 'test "${GITHUB_RUN_ATTEMPT}" = 1' not in gate
        or "        if:" in gate
    ):
        raise WorkflowPolicyError(
            "Android Release must unconditionally require same-SHA main gates"
        )
    auth_action = "google-github-actions/auth@"
    if text.count(f"uses: {auth_action}") != 2 or re.search(
        r"credentials_json:|token_format:|\.outputs\.(?:auth|access|id)_token\b|"
        r"ANDROID_PUBLISHER_CREDENTIALS",
        text,
    ):
        raise WorkflowPolicyError("Android Release must use only two federated ADC authentications")
    for name in (
        "Authenticate only to inspect current Play versions",
        "Renew federated credentials immediately before publishing",
    ):
        block = _workflow_step_block(text, name)
        if (
            any(
                marker not in block
                for marker in (
                    f"uses: {auth_action}",
                    "workload_identity_provider: ${{ vars.PLAY_WORKLOAD_IDENTITY_PROVIDER }}",
                    "service_account: ${{ vars.PLAY_SERVICE_ACCOUNT }}",
                    "create_credentials_file: true",
                    "export_environment_variables: true",
                )
            )
            or "        if:" in block
        ):
            raise WorkflowPolicyError(
                "Android Release must use the fixed WIF and Play service account"
            )
    renewed_auth = _workflow_step_block(text, protected_steps[3])
    if renewed_auth.count("        id: play-auth\n") != 1:
        raise WorkflowPolicyError("Android Release must name its renewed WIF credentials")
    upload = _workflow_step_block(text, protected_steps[4])
    upload_action = "uses: r0adkll/upload-google-play@"
    expected_inputs = {
        "serviceAccountJson": "${{ steps.play-auth.outputs.credentials_file_path }}",
        "packageName": "dev.pitekusu.shittim.records",
        "releaseFiles": "${{ runner.temp }}/android-release/verified/app-release.aab",
        "tracks": "alpha",
        "status": "completed",
        "releaseName": '"0.0.${{ steps.version.outputs.version_code }}"',
        "whatsNewDirectory": "${{ runner.temp }}/android-release/whatsnew",
    }
    inputs = re.findall(r"(?m)^          (\S[^:\n]*):[ \t]*(.*)$", upload)
    if (
        text.count(upload_action) != 1
        or upload.count(upload_action) != 1
        or "        if:" in upload
        or len(inputs) != len(expected_inputs)
        or dict(inputs) != expected_inputs
    ):
        raise WorkflowPolicyError(
            "Android Release must upload its single verified closed-track AAB once "
            "with only WIF inputs"
        )
    receipts = _workflow_step_block(
        text, "Retain only non-secret verification and submission receipt"
    )
    paths = re.search(r"(?m)^          path: \|\n((?: {12}.+\n)+)", receipts)
    expected_paths = tuple(
        f"${{{{ runner.temp }}}}/android-release/{name}.json"
        for name in ("verification", "receipt")
    )
    if (
        text.count("uses: actions/upload-artifact@") != 1
        or paths is None
        or tuple(line.strip() for line in paths.group(1).splitlines()) != expected_paths
        or "          retention-days: 7" not in receipts.splitlines()
    ):
        raise WorkflowPolicyError("Android Release may retain only its non-secret JSON receipts")
    if "        if: always()" not in receipts.splitlines():
        raise WorkflowPolicyError("Android Release must retain receipts even after cancellation")
    cleanup = _workflow_step_block(text, protected_steps[7])
    if (
        'run: uv run --frozen python -m tools.android_release cleanup --state "${STATE}"'
        not in cleanup
        or "        if: always()" not in cleanup.splitlines()
    ):
        raise WorkflowPolicyError("Android Release must always clean up private release inputs")


def _validate_release_main_checks(text: str) -> None:
    name = (
        "Require immutable OIDC identity and successful main gates"
        if "name: Production Release" in text
        else "Require successful main Records and CodeQL gates"
    )
    block = _workflow_step_block(text, name)
    if (
        block.count("python3 tools/check_release_ci.py") != 1
        or "        if:" in block
        or "GH_TOKEN: ${{ github.token }}" not in block
    ):
        raise WorkflowPolicyError("Release must unconditionally verify the shared main check set")


def _validate_release(directory: Path) -> None:
    path = directory / RELEASE_WORKFLOW
    if not path.is_file():
        raise WorkflowPolicyError("the production Release workflow is required")
    text = path.read_text(encoding="utf-8")
    if _top_level_triggers(text) != ("workflow_dispatch",):
        raise WorkflowPolicyError("Release must use exactly workflow_dispatch")
    if _permission_blocks(text) != (
        (),
        (
            ("actions", "read"),
            ("attestations", "write"),
            ("checks", "read"),
            ("contents", "read"),
            ("id-token", "write"),
        ),
        (("attestations", "read"), ("contents", "read"), ("id-token", "write")),
        (("actions", "read"), ("contents", "read"), ("id-token", "write")),
    ):
        raise WorkflowPolicyError(
            "Release permissions are not the canonical plan/deploy/cleanup split"
        )
    _validate_release_main_checks(text)
    records_release_gate = _workflow_step_block(text, "Require successful same-SHA Records release")
    required_records_release_markers = (
        "id: records_release",
        "actions/workflows/records-release.yml/runs",
        "gh api --paginate --slurp",
        ".head_sha == $sha",
        '.head_branch == "main"',
        '.event == "workflow_dispatch"',
        '.status == "completed"',
        "head_sha=${GITHUB_SHA}",
        "sort_by(.updated_at, .id, .run_attempt) | last",
        "run_id=$(jq --exit-status --raw-output '.id'",
        "run_attempt=$(jq --exit-status --raw-output '.run_attempt'",
        "updated_at=$(jq --exit-status --raw-output '.updated_at'",
        "conclusion=$(jq --exit-status --raw-output '.conclusion'",
        '[[ "${run_id}" =~ ^[1-9][0-9]*$ ]]',
        '[[ "${run_attempt}" =~ ^[1-9][0-9]*$ ]]',
        '[[ "${updated_at}" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T',
        'test "${conclusion}" = success',
        'echo "artifact_name=records-plan-${run_id}-${run_attempt}"',
    )
    if any(marker not in records_release_gate for marker in required_records_release_markers):
        raise WorkflowPolicyError(
            "Release must require a successful same-SHA Records release before Core planning"
        )
    records_evidence_download = _workflow_step_block(
        text, "Download the successful same-SHA Records evidence"
    )
    required_records_download_markers = (
        "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333",
        "name: ${{ steps.records_release.outputs.artifact_name }}",
        "path: ${{ runner.temp }}/records-release-evidence",
        "github-token: ${{ github.token }}",
        "repository: ${{ github.repository }}",
        "run-id: ${{ steps.records_release.outputs.run_id }}",
    )
    if any(marker not in records_evidence_download for marker in required_records_download_markers):
        raise WorkflowPolicyError(
            "Release must download the exact successful same-SHA Records artifact"
        )
    records_hostname_evidence = _workflow_step_block(
        text, "Verify the same-SHA Records hostname evidence"
    )
    required_records_hostname_markers = (
        "id: records_evidence",
        "records-release-manifest.json",
        'gh attestation verify "${manifest}"',
        "--deny-self-hosted-runners",
        "--signer-workflow pitekusu/shittim-chest/.github/workflows/records-release.yml",
        '--signer-digest "${GITHUB_SHA}"',
        "--source-ref refs/heads/main",
        '--source-digest "${GITHUB_SHA}"',
        'validate-manifest "${manifest}" --expected-commit-sha "${GITHUB_SHA}"',
        "hostname=$(jq --exit-status --raw-output '.records_public_hostname'",
        'test "${#hostname}" -le 253',
        'test "${hostname}" = "shittim.pitekusu.dev"',
        'echo "hostname=${hostname}" >> "${GITHUB_OUTPUT}"',
    )
    if any(marker not in records_hostname_evidence for marker in required_records_hostname_markers):
        raise WorkflowPolicyError(
            "Release must verify the attested same-SHA Records hostname evidence"
        )
    if (
        "Bind Records hostname to the deployed Records stacks" in text
        or "--stack-name ShittimChest-Prod-RecordsApplication" in text
        or "--stack-name ShittimChest-Prod-RecordsEdge" in text
    ):
        raise WorkflowPolicyError(
            "Core Release must consume Records hostname evidence without Records stack access"
        )
    required = (
        "name: Production Release",
        "group: production-release",
        "cancel-in-progress: false",
        "runs-on: ubuntu-26.04-arm",
        'node-version: "26.15.1"',
        'EXPECTED_REPOSITORY_ID: "1302516701"',
        ".use_immutable_subject == true",
        "ACTIONS_ID_TOKEN_REQUEST_URL",
        "repository_owner_id",
        "python3 tools/check_release_ci.py",
        "map({Status, TagKey, Type})",
        "signing-profiles/shittim_chest_ecr$",
        "tools/wait_release_image_evidence.sh",
        "vars.AWS_RELEASE_PLAN_ROLE_ARN",
        "vars.AWS_RELEASE_DEPLOY_ROLE_ARN",
        "actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6",
        "create-storage-record: false",
        "target: production",
        'SOURCE_DATE_EPOCH: "0"',
        "tools/install_aws_signer_notation.sh",
        "tools/install_ecr_credential_helper.sh",
        'AWS_ECR_DISABLE_CACHE: "true"',
        "notation verify",
        "describe-images",
        "list-image-referrers",
        "--deny-self-hosted-runners",
        "--signer-digest",
        "tools/check_container_risk_acceptance.py",
        "--image-config-digest-file",
        "--config-digest-only",
        "Validate release image configs before push",
        "Push the prevalidated image once",
        "docker image inspect",
        "docker image push --quiet",
        "aws ecr batch-get-image",
        'test "${actual_config}" = "${expected_config}"',
        "steps.push-images.outputs.normal_digest",
        "--normal-config-digest-file",
        "Prepare pinned vulnerability data before image push",
        "create-cdk-assets",
        "bind-cdk-asset-checksums",
        "validate-cdk-assets",
        "publish-assets",
        "--unstable=publish-assets",
        "--exclusively",
        "--force",
        "jq --compact-output '.files[]'",
        ".s3_checksum_sha256",
        "--checksum-mode ENABLED",
        "Fail fast on unstable stacks, stale plans, and unavailable AWS APIs",
        "Recover stale unexecuted release change sets before planning",
        "--stale-before-plan",
        "aws ssm describe-parameters",
        "/discord/moderator/public-key",
        "aws cloudformation describe-events --generate-cli-skeleton input",
        "Remove this failed plan's unexecuted change sets",
        "Remove this release's unexecuted change sets",
        "tools/cleanup_release_change_sets.sh",
        "Capture bounded CloudFormation failure diagnostics",
        "tools.control_records validate-compatible",
        "tools.control_records guard",
        "--lock-seconds 3600",
        "validate-change-set",
        "grep --fixed-strings '(ValidationError)'",
        "REVIEW_IN_PROGRESS) type=CREATE",
        "REVIEW_IN_PROGRESS) create_stack=true",
        "tools/release_supply_chain.py create-manifest",
        "--if-none-match '*'",
        "head-object",
        "environment: production",
        "tools.control_records acquire",
        "tools.control_records release",
        "control_schema_migrated",
        "--rollback-control-schema",
        "control-schema-release.json",
        "execute-change-set",
        "describe-task-definition",
        "if: always() && steps.acquire.outputs.acquired == 'true'",
        "evidence_name: ${{ steps.evidence.outputs.artifact_name }}",
        "plan_attempt: ${{ steps.evidence.outputs.run_attempt }}",
        "name: ${{ steps.evidence.outputs.artifact_name }}",
        "name: ${{ needs.plan.outputs.evidence_name }}",
        "if: ${{ needs.plan.result == 'success' && "
        "fromJSON(needs.plan.outputs.plan_attempt) == github.run_attempt }}",
        "needs: [plan, deploy]",
        "Acquire plan-role cleanup credentials",
        "Confirm this release has no unexecuted change sets",
        "EVIDENCE_RESULT: ${{ steps.cleanup_evidence.outcome }}",
        "continue-on-error: true",
        '[[ ! "${PLAN_ATTEMPT}" =~ ^[1-9][0-9]*$ ]]',
        'change_set_name="release-${GITHUB_SHA}-${GITHUB_RUN_ID}-${PLAN_ATTEMPT}"',
        "--attempt-name",
        "A failed-jobs-only rerun cannot reuse an earlier release plan",
        'contains(fromJSON(\'["success","failure","cancelled"]\'), steps.prepare_changes.outcome)',
        "guard_id=$(uv run --frozen python -c 'import uuid; print(uuid.uuid7())')",
        "retention-days: 90",
    )
    if 'guard_id="release-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"' in text:
        raise WorkflowPolicyError("Release deployment lock must use a canonical UUIDv7 guard ID")
    for marker in required:
        if marker not in text:
            raise WorkflowPolicyError(f"Release lacks required policy marker: {marker}")
    forbidden_same_sha_config_markers = (
        "Resolve the successful same-SHA main CI run",
        "Download the same-SHA CI image evidence",
        "main-ci-image/production-image-config-digest.txt",
        'test "${NORMAL_CONFIG_DIGEST}" = "${ci_normal_config}"',
    )
    if any(marker in text for marker in forbidden_same_sha_config_markers):
        raise WorkflowPolicyError(
            "Release must not require a cross-run same-SHA config digest comparison"
        )
    if text.count("name: ${{ needs.plan.outputs.evidence_name }}") != 2:
        raise WorkflowPolicyError(
            "Release deploy and cleanup must consume the exact planned artifact"
        )
    if text.count('SOURCE_DATE_EPOCH: "0"') != 1:
        raise WorkflowPolicyError(
            "Release must make the production image build reproducible with the Unix epoch"
        )
    bundle_checksum_conversion = (
        "bundle_code_sha256=$(printf '%s' \"${bundle_hash}\" | xxd -r -p | base64 -w 0)"
    )
    if (
        text.count(bundle_checksum_conversion) != 2
        or text.count('"ParameterKey=LambdaBundleCodeSha256,ParameterValue=${bundle_code_sha256}"')
        != 1
        or text.count('--expected-parameter "LambdaBundleCodeSha256=${bundle_code_sha256}"') != 2
    ):
        raise WorkflowPolicyError(
            "Release must bind the exact Lambda bundle checksum to the published version"
        )
    if (
        "RECORDS_PUBLIC_HOSTNAME: ${{ vars.RECORDS_PUBLIC_HOSTNAME }}" in text
        or "records_public_hostname: ${{ steps.records_evidence.outputs.hostname }}" in text
        or "${{ needs.plan.outputs.records_public_hostname }}" in text
        or text.count("RECORDS_PUBLIC_HOSTNAME: ${{ steps.records_evidence.outputs.hostname }}")
        != 1
        or text.count("${{ runner.temp }}/records-release-evidence/records-release-manifest.json")
        != 1
        or text.count(
            'records_manifest="${RUNNER_TEMP}/release/records-release-evidence/'
            'records-release-manifest.json"'
        )
        != 3
        or text.count(
            "--signer-workflow pitekusu/shittim-chest/.github/workflows/records-release.yml"
        )
        != 2
        or text.count('gh attestation verify "${records_manifest}"') != 1
        or text.count("uv run --frozen python tools/records_release_manifest.py validate-manifest")
        != 1
        or text.count('"${records_manifest}" --expected-commit-sha "${GITHUB_SHA}"') != 1
        or text.count("records_public_hostname=$(jq --exit-status --raw-output") != 2
        or text.count("'.records_public_hostname' \"${records_manifest}\")") != 2
        or text.count('test "${#records_public_hostname}" -le 253') != 2
        or text.count(
            '[[ "${records_public_hostname}" =~ ^[a-z0-9]'
            "([a-z0-9-]{0,61}[a-z0-9])?"
            "(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$ ]]"
        )
        != 2
        or text.count('test "${records_public_hostname}" = "shittim.pitekusu.dev"') != 2
        or text.count(
            '"ParameterKey=RecordsPublicHostname,ParameterValue=${RECORDS_PUBLIC_HOSTNAME}"'
        )
        != 1
        or text.count('--expected-parameter "RecordsPublicHostname=${RECORDS_PUBLIC_HOSTNAME}"')
        != 1
        or text.count('--expected-parameter "RecordsPublicHostname=${records_public_hostname}"')
        != 1
        or text.count('test "${#hostname}" -le 253') != 1
        or text.count('expected_memorial_url="https://${records_public_hostname}/memorial"') != 1
        or text.count('select(.name == "SHITTIM_RECORDS_MEMORIAL_URL")') != 1
    ):
        raise WorkflowPolicyError(
            "Release must bind the exact Records Memorial URL through its plan/deploy boundary"
        )
    if (
        text.count("PYTHONDONTWRITEBYTECODE") != 1
        or '  PYTHONDONTWRITEBYTECODE: "1"' not in text[: text.index("\njobs:")]
    ):
        raise WorkflowPolicyError(
            "Release tools must inherit PYTHONDONTWRITEBYTECODE=1 from workflow env"
        )
    reproducible_docker_exporter = (
        "outputs: type=docker,rewrite-timestamp=true,compression=gzip,"
        "compression-level=6,force-compression=true"
    )
    if text.count(reproducible_docker_exporter) != 1:
        raise WorkflowPolicyError("Release must use the CI-identical deterministic Docker exporter")
    if "outputs: type=registry" in text:
        raise WorkflowPolicyError(
            "Release must not rebuild risk-bound images with another exporter"
        )
    required_cache_scopes = (
        "cache-from: type=gha,scope=container-arm64-production",
        "cache-to: type=gha,mode=max,scope=container-arm64-production,ignore-error=true",
    )
    if any(text.count(marker) != 1 for marker in required_cache_scopes):
        raise WorkflowPolicyError("Release must reuse the exact main CI image cache scopes")
    if text.count("--config-digest-only") != 1:
        raise WorkflowPolicyError("Release must validate the local config before push")
    local_config_block = _workflow_step_block(text, "Validate release image configs before push")
    push_block = _workflow_step_block(text, "Push the prevalidated image once")
    references_block = _workflow_step_block(text, "Record immutable image references")
    required_config_archive = (
        "set -o pipefail",
        "trap 'rm -f \"${archive}\"' EXIT",
        'docker image save --output "${archive}" "${normal_image}"',
        'config_path=$(tar -xOf "${archive}" manifest.json | jq --exit-status --raw-output',
        r"select(length == 1) | .[0].Config | "
        r'select(test("^(blobs/sha256/[0-9a-f]{64}|[0-9a-f]{64}\\.json)$"))',
        'config_sha256=$(tar -xOf "${archive}" "${config_path}" | sha256sum | cut -d \' \' -f 1)',
        'NORMAL_CONFIG_DIGEST="sha256:${config_sha256}"',
        'printf \'%s\\n\' "${local_image_id}" > "${RUNNER_TEMP}/normal.local-id"',
    )
    if (
        "steps.build-normal.outputs.imageid" in text
        or any(marker not in local_config_block for marker in required_config_archive)
        or "--config-digest-only" not in local_config_block
        or 'NORMAL_CONFIG_DIGEST=$(cat "${RUNNER_TEMP}/normal.config-digest")' not in push_block
        or '"$(cat "${RUNNER_TEMP}/normal.local-id")"' not in push_block
        or 'test "${normal_config_digest}" = "$(cat "${RUNNER_TEMP}/normal.config-digest")"'
        not in references_block
    ):
        raise WorkflowPolicyError(
            "Release must preserve the saved raw config digest through push and ECR verification"
        )
    release_risk_block = _workflow_step_block(
        text, "Apply signed vendor VEX and the time-bounded risk policy"
    )
    if 'GRYPE_DB_AUTO_UPDATE: "false"' not in release_risk_block:
        raise WorkflowPolicyError(
            "Release image risk checking must use the prepared Grype database"
        )
    deploy_manifest_block = _workflow_step_block(
        text, "Revalidate the manifest and its GitHub attestation"
    )
    for block, evidence in (
        (release_risk_block, "${RUNNER_TEMP}"),
        (deploy_manifest_block, "${RUNNER_TEMP}/release"),
    ):
        required_image_risk_gate = (
            "uv run --frozen python tools/check_container_risk_acceptance.py \\",
            "--policy security/container-risk-acceptance.json \\",
            f'--raw-report "{evidence}/normal.raw-grype.json" \\',
            f'--vex-report "{evidence}/normal.vex-grype.json" \\',
            "--image-kind production \\",
            f'--image-manifest-digest-file "{evidence}/normal.digest" \\',
            f'--image-config-digest-file "{evidence}/normal.config-digest"',
        )
        gate_lines = {line.strip() for line in block.splitlines()}
        if any(marker not in gate_lines for marker in required_image_risk_gate):
            raise WorkflowPolicyError(
                "Release plan and deploy must verify fixable High/Critical and residual image risk"
            )
    if text.count("docker image push --quiet") != 1:
        raise WorkflowPolicyError("Release must push the prevalidated loaded image exactly once")
    if "steps.build-normal.outputs.digest" in text:
        raise WorkflowPolicyError("Release must use only registry-confirmed manifest digests")
    if text.count("steps.push-images.outputs.normal_digest") != 4:
        raise WorkflowPolicyError(
            "Release manifest, evidence, and attestations must share registry-confirmed digests"
        )
    if text.count("environment: production") != 1:
        raise WorkflowPolicyError("Release must use production Environment only for deploy")
    if re.search(r"secrets\.AWS[A-Z0-9_]*|AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY", text):
        raise WorkflowPolicyError("Release must not use static AWS credentials")
    if re.search(r"runs-on:\s*self-hosted|\b(?:git\s+push|gh\s+pr\s+merge)\b", text):
        raise WorkflowPolicyError("Release contains a forbidden runner or repository mutation")
    if re.search(r"\bnotation\s+login\b", text):
        raise WorkflowPolicyError("Release must use the ECR credential helper for Notation")
    _validate_release_ecr_authentication(text)
    _validate_release_plan_tasks(text)
    _validate_release_attestation_verifier(directory)
    _validate_release_referrer_delta(text)
    _validate_release_attestation_summary(text)
    if text.count("${RUNNER_TEMP}/release/cdk.out/${artifact}.template.json") != 2:
        raise WorkflowPolicyError(
            "Release must revalidate downloaded CDK templates at their preserved artifact paths"
        )
    if text.count('--slurpfile actual "${RUNNER_TEMP}/normal.verification.json"') != 1:
        raise WorkflowPolicyError(
            "Release must load the regenerated image verification document before comparison"
        )
    deploy_reverification = _workflow_step_block(
        text, "Reverify AWS evidence and immutable change sets"
    )
    forbidden_scan_comparisons = (
        ".images.normal.scan == $actual[0].scan",
        ".images.normal.scan.scanned_at == $actual[0].scan.scanned_at",
    )
    if any(marker in deploy_reverification for marker in forbidden_scan_comparisons):
        raise WorkflowPolicyError(
            "Release deploy must not compare mutable scan evidence across verification times"
        )
    normalized_scan_comparison = (
        "(.images.normal.scan | del(.scanned_at)) ==\n"
        "               ($actual[0].scan | del(.scanned_at)) and"
    )
    if deploy_reverification.count(normalized_scan_comparison) != 1:
        raise WorkflowPolicyError(
            "Release deploy must compare all current scan evidence except its mutable timestamp"
        )
    try:
        synth_index = text.index("name: Synthesize and publish the complete CDK asset closure")
        publish_index = text.index("npm run cdk -- publish-assets")
        tool_install_index = text.index("name: Install pinned Syft, Grype, and Docker Scout")
        notation_install_index = text.index(
            "name: Install and cryptographically verify AWS Signer Notation"
        )
        helper_install_index = text.index(
            "name: Install and configure the pinned ECR credential helper"
        )
        vulnerability_data_index = text.index(
            "name: Prepare pinned vulnerability data before image push"
        )
        build_index = text.index("name: Build and load the production image once")
        config_preflight_index = text.index("name: Validate release image configs before push")
        push_index = text.index("name: Push the prevalidated image once")
        change_set_index = text.index("name: Prepare immutable CloudFormation change sets")
    except ValueError as error:
        raise WorkflowPolicyError("Release CDK asset publication steps are incomplete") from error
    if not (
        synth_index
        < publish_index
        < tool_install_index
        < notation_install_index
        < helper_install_index
        < vulnerability_data_index
        < build_index
        < config_preflight_index
        < push_index
        < change_set_index
    ):
        raise WorkflowPolicyError(
            "Release must finish asset and verifier preflights before image build and change sets"
        )
    try:
        image_checkout_index = text.index("name: Check out the immutable image build context")
        image_context_check_index = text.index(
            "name: Require the immutable clean image build context"
        )
        buildx_index = text.index("name: Set up Buildx", vulnerability_data_index)
    except ValueError as error:
        raise WorkflowPolicyError("Release immutable image build context is incomplete") from error
    if not (
        vulnerability_data_index
        < image_checkout_index
        < image_context_check_index
        < buildx_index
        < build_index
        < config_preflight_index
    ):
        raise WorkflowPolicyError(
            "Release must create and verify the immutable image context after all pre-build gates"
        )
    image_checkout_block = _workflow_step_block(text, "Check out the immutable image build context")
    required_checkout_markers = (
        "uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
        "ref: ${{ github.sha }}",
        "path: release-image-context",
        "persist-credentials: false",
    )
    if any(marker not in image_checkout_block for marker in required_checkout_markers):
        raise WorkflowPolicyError(
            "Release immutable image checkout must pin github.sha without persisted credentials"
        )
    image_context_check_block = _workflow_step_block(
        text, "Require the immutable clean image build context"
    )
    required_context_check_markers = (
        'git -C "${RELEASE_IMAGE_CONTEXT}" rev-parse HEAD',
        '"${GITHUB_SHA}"',
        'git -C "${RELEASE_IMAGE_CONTEXT}" rev-parse --show-toplevel',
        'git -C "${RELEASE_IMAGE_CONTEXT}" status',
        "--porcelain=v1 --untracked-files=all",
    )
    if any(marker not in image_context_check_block for marker in required_context_check_markers):
        raise WorkflowPolicyError(
            "Release must verify the dedicated image checkout SHA and clean worktree"
        )
    context_env = "${{ env.RELEASE_IMAGE_CONTEXT }}"
    if (
        text.count("  RELEASE_IMAGE_CONTEXT: ${{ github.workspace }}/release-image-context") != 1
        or f"working-directory: {context_env}" in text
    ):
        raise WorkflowPolicyError(
            "Release must reserve one dedicated image context exclusively for Docker builds"
        )
    production_build_block = _workflow_step_block(text, "Build and load the production image once")
    expected_context = f"context: {context_env}"
    expected_dockerfile = f"file: {context_env}/Dockerfile"
    if (
        production_build_block.count(expected_context) != 1
        or production_build_block.count(expected_dockerfile) != 1
        or re.search(r"(?m)^\s+context:\s*\.\s*$", production_build_block)
    ):
        raise WorkflowPolicyError("Release production build must use the immutable image context")
    if "BUILDKIT_MULTI_PLATFORM" in production_build_block:
        raise WorkflowPolicyError(
            "Release Docker image export must not request a manifest-list result"
        )
    if production_build_block.count("no-cache-filters: builder,runtime-base") != 1:
        raise WorkflowPolicyError(
            "Release production build must regenerate the builder snapshot and final runtime stage"
        )
    immutable_context_region = text[image_checkout_index:build_index]
    forbidden_context_gate = re.compile(
        r"\b(?:pytest|uv\s+build|npm\s+run\s+check:infra|cdk\s+synth)\b"
    )
    if forbidden_context_gate.search(immutable_context_region):
        raise WorkflowPolicyError(
            "Release must not run test, synth, or package gates after the image checkout"
        )
    publish_end = text.find("\n      - name:", publish_index)
    publish_block = text[publish_index : None if publish_end == -1 else publish_end]
    required_publish_markers = (
        "Stateful Runtime Operations CostGovernance",
        '--app "${RUNNER_TEMP}/cdk.out"',
        "--exclusively",
        "--unstable=publish-assets",
        "--force",
        "--ci",
    )
    if any(marker not in publish_block for marker in required_publish_markers):
        raise WorkflowPolicyError("Release CDK asset publisher is incomplete")
    if text.count("tools/release_supply_chain.py validate-cdk-assets") != 2:
        raise WorkflowPolicyError(
            "Release must revalidate CDK assets before and after AWS approval"
        )
    try:
        create_change_set_index = text.index("arn=$(aws cloudformation create-change-set")
        record_change_set_index = text.index(
            'jq --arg stack "${stack}" --arg arn "${arn}"',
            create_change_set_index,
        )
        poll_change_set_index = text.index("for attempt in $(seq 1 60)", create_change_set_index)
    except ValueError as error:
        raise WorkflowPolicyError("Release change set recording is incomplete") from error
    if not create_change_set_index < record_change_set_index < poll_change_set_index:
        raise WorkflowPolicyError("Release must record each change set before polling it")
    prepare_block = _workflow_step_block(text, "Prepare immutable CloudFormation change sets")
    failure_markers = (
        '"${RUNNER_TEMP}/${artifact}.failed-change-set.raw.json"',
        '"${RUNNER_TEMP}/${artifact}.change-set-failure.json"',
        'status_reason: ((.StatusReason // "") | scrub)',
        "jq --compact-output .",
        "reason=$(jq --raw-output .status_reason",
    )
    if any(marker not in prepare_block for marker in failure_markers):
        raise WorkflowPolicyError(
            "Release must retain a bounded Change Set failure reason before cleanup"
        )
    failed_status_index = prepare_block.index('if [ "${status}" = "FAILED" ]')
    evidence_index = prepare_block.index(
        '"${RUNNER_TEMP}/${artifact}.change-set-failure.json"',
        failed_status_index,
    )
    exit_index = prepare_block.index("*) exit 1 ;;", failed_status_index)
    if not failed_status_index < evidence_index < exit_index:
        raise WorkflowPolicyError("Release must record Change Set failure evidence before exiting")
    failure_upload = _workflow_step_block(text, "Retain bounded Change Set failure evidence")
    required_failure_upload = (
        "failure()",
        "steps.prepare_changes.outcome == 'failure'",
        "*.change-set-failure.json",
        "if-no-files-found: error",
    )
    if any(marker not in failure_upload for marker in required_failure_upload):
        raise WorkflowPolicyError(
            "Release must upload bounded Change Set failure evidence before cleanup"
        )
    if (
        text.count('change_set_name="release-${GITHUB_SHA}-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"')
        != 4
    ):
        raise WorkflowPolicyError(
            "Release recovery, plan, and both partial-plan cleanup paths must use "
            "only this run's exact name"
        )
    cleanup_call = "bash tools/cleanup_release_change_sets.sh"
    plan_job_start = text.index("\n  plan:\n")
    deploy_job_start = text.index("\n  deploy:\n")
    plan_job = text[plan_job_start:deploy_job_start]
    stale_cleanup_start = plan_job.index(
        "name: Recover stale unexecuted release change sets before planning"
    )
    fail_fast_start = plan_job.index(
        "name: Fail fast on unstable stacks, stale plans, and unavailable AWS APIs"
    )
    stale_cleanup = plan_job[stale_cleanup_start:fail_fast_start]
    if (
        cleanup_call not in stale_cleanup
        or "--stale-before-plan" not in stale_cleanup
        or 'change_set_name="release-${GITHUB_SHA}-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"'
        not in stale_cleanup
    ):
        raise WorkflowPolicyError("Release stale-plan recovery is not bound to this run")
    plan_cleanup_start = plan_job.index("name: Remove this failed plan's unexecuted change sets")
    plan_cleanup = plan_job[plan_cleanup_start:]
    required_plan_cleanup = (
        "always()",
        "steps.plan_aws.outcome == 'success'",
        "steps.prepare_changes.outcome",
        "job.status != 'success'",
        cleanup_call,
        "--change-set-name",
    )
    if any(marker not in plan_cleanup for marker in required_plan_cleanup):
        raise WorkflowPolicyError("Release partial-plan cleanup is not fail-safe")
    deploy_cleanup_start = text.index("name: Remove this release's unexecuted change sets")
    deploy_cleanup_end = text.index("name: Release the exact deployment fence")
    deploy_cleanup = text[deploy_cleanup_start:deploy_cleanup_end]
    cleanup_job_start = text.index("\n  cleanup:\n")
    cleanup_job = text[cleanup_job_start:]
    if (
        cleanup_call not in deploy_cleanup
        or cleanup_call not in cleanup_job
        or "--manifest" not in deploy_cleanup
        or "--manifest" not in cleanup_job
    ):
        raise WorkflowPolicyError(
            "Release cleanup must use the attested change set ARN across failed-job reruns"
        )
    if "GITHUB_RUN_ATTEMPT" in deploy_cleanup or "change_set_name=" in deploy_cleanup:
        raise WorkflowPolicyError("Deploy cleanup must not reconstruct a rerun change set name")
    diagnostics_start = text.index("name: Capture bounded CloudFormation failure diagnostics")
    diagnostics_end = text.index("name: Remove this release's unexecuted change sets")
    diagnostics = text[diagnostics_start:diagnostics_end]
    if "--change-set-name" in diagnostics:
        raise WorkflowPolicyError(
            "Release failure diagnostics must query the surviving stack, not an executed change set"
        )
    required_diagnostic_call = (
        "aws cloudformation describe-events",
        '--stack-name "${stack}"',
        "--filters FailedEvents=true",
        "--max-items 100",
    )
    if any(marker not in diagnostics for marker in required_diagnostic_call):
        raise WorkflowPolicyError(
            "Release failure diagnostics must preserve the DescribeEvents call shape "
            "for the surviving stack"
        )
    required_diagnostic_isolation = (
        "id: failure_diagnostics",
        "if: failure() && steps.acquire.outputs.acquired == 'true'",
        "continue-on-error: true",
    )
    if any(marker not in diagnostics for marker in required_diagnostic_isolation):
        raise WorkflowPolicyError(
            "Release diagnostic failure must remain distinct from the original deploy failure"
        )
    account_binding = _workflow_step_block(
        text,
        "Bind deploy handles to the approved production account",
    )
    if "tools.control_records validate-compatible" not in account_binding:
        raise WorkflowPolicyError(
            "Release preflight must accept one uniform immediately previous control schema"
        )
    if "tools.control_records validate \\\n" in account_binding:
        raise WorkflowPolicyError(
            "Release preflight must not require the candidate control schema before locking"
        )
    acquire_block = _workflow_step_block(text, "Acquire the fenced production deployment lock")
    required_acquire_schema_evidence = (
        ".control_schema_before",
        ".control_schema_after",
        ".control_schema_migrated",
        "control_schema_before=${control_schema_before}",
        "control_schema_after=${control_schema_after}",
        "control_schema_migrated=${control_schema_migrated}",
    )
    if any(marker not in acquire_block for marker in required_acquire_schema_evidence):
        raise WorkflowPolicyError(
            "Release lock acquisition must export the atomic control-schema migration evidence"
        )
    release_fence = _workflow_step_block(text, "Release the exact deployment fence")
    required_release_decision = (
        "CONTROL_SCHEMA_BEFORE: ${{ steps.acquire.outputs.control_schema_before }}",
        "CONTROL_SCHEMA_AFTER: ${{ steps.acquire.outputs.control_schema_after }}",
        "CONTROL_SCHEMA_MIGRATED: ${{ steps.acquire.outputs.control_schema_migrated }}",
        "aws cloudformation describe-stacks",
        "aws ecs describe-services",
        "aws ecs describe-task-definition",
        "tools.control_records release-decision",
        "control-schema-release.json",
        "release_args+=(--rollback-control-schema)",
        'if [ "${rollback}" = true ]',
        'if [ "${rollback}" != false ]',
    )
    if any(marker not in release_fence for marker in required_release_decision):
        raise WorkflowPolicyError(
            "Release fence must prove the candidate Runtime or atomically restore the old schema"
        )
    decision_index = release_fence.index("tools.control_records release-decision")
    release_index = release_fence.index("tools.control_records release \\\n", decision_index)
    if decision_index >= release_index:
        raise WorkflowPolicyError(
            "Release must decide control-schema rollback before opening the deployment fence"
        )
    cleanup_checkout_end = cleanup_job.index(
        "name: Download the exact planned release evidence for cleanup"
    )
    cleanup_checkout = cleanup_job[:cleanup_checkout_end]
    required_cleanup_checkout = (
        "if: ${{ always() }}",
        "actions/checkout@",
        "ref: ${{ github.sha }}",
        "persist-credentials: false",
    )
    if any(marker not in cleanup_checkout for marker in required_cleanup_checkout):
        raise WorkflowPolicyError("Release independent cleanup is not always available")
    required_independent_cleanup = (
        "if: ${{ needs.plan.result == 'success' }}",
        "id: cleanup_evidence",
        "continue-on-error: true",
        "PLAN_RESULT: ${{ needs.plan.result }}",
        "EVIDENCE_RESULT: ${{ steps.cleanup_evidence.outcome }}",
        'if [ "${PLAN_RESULT}" = success ] && [ "${EVIDENCE_RESULT}" = success ]',
        '[[ ! "${PLAN_ATTEMPT}" =~ ^[1-9][0-9]*$ ]]',
        'change_set_name="release-${GITHUB_SHA}-${GITHUB_RUN_ID}-${PLAN_ATTEMPT}"',
        "--manifest",
        "--attempt-name",
        "--change-set-name",
        "Release evidence download failed",
        "Release planning did not succeed",
        "DEPLOY_RESULT: ${{ needs.deploy.result }}",
        'if [ "${DEPLOY_RESULT}" != success ]',
        "Deployment did not succeed. Change sets were cleaned",
    )
    if any(marker not in cleanup_job for marker in required_independent_cleanup):
        raise WorkflowPolicyError(
            "Release cleanup must preserve the original plan or deploy failure"
        )
    try:
        planned_name = cleanup_job.index(
            'change_set_name="release-${GITHUB_SHA}-${GITHUB_RUN_ID}-${PLAN_ATTEMPT}"'
        )
        attempt_cleanup = cleanup_job.index("--attempt-name", planned_name)
        current_name = cleanup_job.index(
            'change_set_name="release-${GITHUB_SHA}-${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"',
            attempt_cleanup,
        )
        partial_cleanup = cleanup_job.index("--change-set-name", current_name)
    except ValueError as error:
        raise WorkflowPolicyError("Release cleanup fallback identity is incomplete") from error
    if not planned_name < attempt_cleanup < current_name < partial_cleanup:
        raise WorkflowPolicyError("Release cleanup fallback is not bound to the planned attempt")
    rerun_rejection = cleanup_job.index('if [ "${PLAN_ATTEMPT}" != "${GITHUB_RUN_ATTEMPT}" ]')
    if (
        cleanup_job[:rerun_rejection].count(cleanup_call) != 3
        or cleanup_job.count(cleanup_call) != 3
    ):
        raise WorkflowPolicyError("Release cleanup must precede failed-rerun rejection")
    secrets = set(re.findall(r"secrets\.([A-Z0-9_]+)", text))
    if secrets != {"DHI_TOKEN", "DHI_USERNAME", "OPERATOR_NOTIFICATION_EMAIL"}:
        raise WorkflowPolicyError("Release secret allowlist changed")
    _require_full_action_pins(text, "Release")


def _validate_release_ecr_authentication(text: str) -> None:
    """Each runner installs the registry-scoped helper before its first OCI use."""

    if (
        re.search(r"\b(?:get-login(?:-password)?|get-authorization-token)\b", text)
        or "aws-actions/amazon-ecr-login@" in text
        or re.findall(r"\bdocker\s+login\s+(\S+)", text) != ["dhi.io"]
        or re.search(r"\bregctl\s+registry\s+login\b", text)
        or text.count("AWS_ECR_DISABLE_CACHE:") != 1
    ):
        raise WorkflowPolicyError("Release must use the ECR helper without direct registry login")
    install = 'run: bash tools/install_ecr_credential_helper.sh "${ECR_REPOSITORY_URI%%/*}"'
    for job_id, verb, binding, first_use in (
        ("plan", "Install", "Bind all public AWS handles", "docker login dhi.io"),
        (
            "deploy",
            "Reinstall",
            "Bind deploy handles",
            "Cryptographically reverify the image identity",
        ),
    ):
        job = _workflow_job_block(text, job_id)
        name = f"{verb} and configure the pinned ECR credential helper"
        expected = (
            f"      - name: {name}\n"
            "        env:\n"
            "          ECR_REPOSITORY_URI: ${{ vars.ECR_REPOSITORY_URI }}\n"
            f"        {install}"
        )
        if (
            job.count("tools/install_ecr_credential_helper.sh") != 1
            or expected not in job
            or _workflow_step_block(job, name) != expected
            or not (
                0
                <= job.find(f"Acquire {job_id}-only AWS credentials")
                < job.find(binding)
                < job.index(expected)
                < job.find(first_use)
            )
        ):
            raise WorkflowPolicyError(
                f"Release {job_id} must configure the ECR helper before OCI use"
            )


def _validate_release_plan_tasks(text: str) -> None:
    """Every batch must finish successfully before its outputs are consumed."""
    batches = (
        ("Recover stale unexecuted release change sets before planning", ()),
        ("Fail fast on unstable stacks, stale plans, and unavailable AWS APIs", (4, 4)),
        ("Generate the pushed-digest SPDX SBOM", (2,)),
        ("Prepare immutable CloudFormation change sets", (2, 2)),
    )
    for name, sizes in batches:
        try:
            step = _workflow_step_block(text, name)
        except ValueError as error:
            raise WorkflowPolicyError(f"Release plan step is missing: {name}") from error
        if re.search(r"(?m)^\s*(?:if|continue-on-error):", step) or "|| true" in step:
            raise WorkflowPolicyError(f"Release plan checks must be mandatory: {name}")
        if not sizes:
            continue
        phases = re.split(r"(?m)^          wait_plan_tasks$", step)
        if "source tools/release_plan_tasks.sh" not in phases[0] or tuple(
            part.count("start_plan_task ") for part in phases
        ) != (*sizes, 0):
            raise WorkflowPolicyError(f"Release plan must wait for every batch: {name}")


def _validate_release_attestation_verifier(directory: Path) -> None:
    path = directory.parents[1] / RELEASE_ATTESTATION_VERIFIER
    required = (
        'gh attestation verify "oci://${reference}"',
        "--bundle-from-oci",
        "--deny-self-hosted-runners",
        "--repo pitekusu/shittim-chest",
        '--signer-digest "${GITHUB_SHA}"',
        "--signer-workflow pitekusu/shittim-chest/.github/workflows/release.yml",
        '--source-digest "${GITHUB_SHA}"',
        "--source-ref refs/heads/main",
        '--predicate-type "${predicate}"',
    )
    script = path.read_text(encoding="utf-8") if path.is_file() else ""
    if any(marker not in script for marker in required):
        raise WorkflowPolicyError("Release must verify OCI attestations from the exact main SHA")


def _validate_release_referrer_delta(text: str) -> None:
    if text.count("aws ecr list-image-referrers") != 3:
        raise WorkflowPolicyError(
            "Release must capture pre-attestation, post-attestation, and deploy referrers"
        )
    if "--no-paginate" in text or "--max-results" in text:
        raise WorkflowPolicyError("Release referrer snapshots must use complete AWS pagination")
    if (
        text.count("select-release-referrers") != 2
        or text.count("--before-referrers") != 2
        or text.count("--after-referrers") != 2
        or text.count("--notation-inspection") != 2
        or text.count('--referrers "${RUNNER_TEMP}/normal.referrers.json"') != 2
    ):
        raise WorkflowPolicyError(
            "Release must pass only the selected current-run referrers to verify-image"
        )

    try:
        preflight = _workflow_step_block(text, "Wait for managed signing and enhanced ECR scans")
        refresh = _workflow_step_block(
            text, "Refresh ECR and Inspector findings immediately before vulnerability attestation"
        )
        vulnerability = _workflow_step_block(text, "Attest normal image vulnerability assessment")
        baseline = _workflow_step_block(
            text, "Capture ACTIVE referrer baselines before attestations"
        )
        publish = _workflow_step_block(text, "Publish the signed image attestations to ECR")
        plan_verify = _workflow_step_block(
            text, "Strictly verify the Signer identity and four referrers"
        )
        deploy_identity = _workflow_step_block(
            text, "Cryptographically reverify the image identity"
        )
        deploy_verify = _workflow_step_block(
            text, "Reverify AWS evidence and immutable change sets"
        )
        acquire = _workflow_step_block(text, "Acquire the fenced production deployment lock")
    except ValueError as error:
        raise WorkflowPolicyError("Release referrer delta steps are incomplete") from error
    for step, phase in ((preflight, "preflight"), (refresh, "final")):
        command = " ".join(step.replace("\\\n", " ").split())
        if (
            "if:" in step
            or "continue-on-error:" in step
            or (
                f"bash tools/wait_release_image_evidence.sh --phase {phase} "
                '--repository "${repository}" --digest "${NORMAL_DIGEST}" '
                '--signing-profile-arn "${SIGNING_PROFILE_ARN}" --output-dir "${RUNNER_TEMP}"'
            )
            not in command
        ):
            raise WorkflowPolicyError("Release must collect both scoped ECR and Inspector checks")
    if (
        text.count("create-vulnerability-predicate") != 1
        or refresh.find("create-vulnerability-predicate") < refresh.index("--phase final")
        or '--scan "${RUNNER_TEMP}/normal.scan.json"' not in refresh
        or '--coverage "${RUNNER_TEMP}/normal.coverage.json"' not in refresh
        or '--output "${RUNNER_TEMP}/normal.vulnerability.json"' not in refresh
        or "predicate-path: ${{ runner.temp }}/normal.vulnerability.json" not in vulnerability
        or f"{refresh}\n{vulnerability}" not in text
    ):
        raise WorkflowPolicyError("Release must refresh findings immediately before signing")
    required_baseline = (
        "aws ecr list-image-referrers",
        '"${RUNNER_TEMP}/normal.referrers-before.json"',
    )
    required_plan = (
        'notation inspect --output json "${NORMAL_REFERENCE}"',
        '"${RUNNER_TEMP}/normal.referrers-after.json"',
        "select-release-referrers",
        '--before-referrers "${RUNNER_TEMP}/normal.referrers-before.json"',
        '--after-referrers "${RUNNER_TEMP}/normal.referrers-after.json"',
        '--notation-inspection "${RUNNER_TEMP}/normal.notation.json"',
        '--profile-arn "${SIGNING_PROFILE_ARN}"',
        '--output "${RUNNER_TEMP}/normal.referrers.json"',
        '--referrers "${RUNNER_TEMP}/normal.referrers.json"',
        '--slurpfile predicate "${RUNNER_TEMP}/normal.vulnerability.json"',
        ".scan == $predicate[0]",
    )
    required_deploy_identity = (
        """reference=$(jq --raw-output '.images.normal.reference' "${manifest}")""",
        'notation verify "${reference}"',
        'notation inspect --output json "${reference}"',
        '> "${RUNNER_TEMP}/normal.notation.json"',
    )
    required_deploy = (
        '"${RUNNER_TEMP}/normal.referrers-current.json"',
        "select-release-referrers",
        '"${RUNNER_TEMP}/release/normal.referrers-before.json"',
        '--after-referrers "${RUNNER_TEMP}/normal.referrers-current.json"',
        '--notation-inspection "${RUNNER_TEMP}/normal.notation.json"',
        '--profile-arn "${SIGNING_PROFILE_ARN}"',
        '--output "${RUNNER_TEMP}/normal.referrers.json"',
        '--referrers "${RUNNER_TEMP}/normal.referrers.json"',
    )
    if any(marker not in baseline for marker in required_baseline):
        raise WorkflowPolicyError("Release pre-attestation referrer baseline is incomplete")
    required_publish = (
        "ECR_REPOSITORY_URI: ${{ vars.ECR_REPOSITORY_URI }}",
        "uv run --frozen python tools/release_supply_chain.py publish-image-attestations",
        '--regctl "${RUNNER_TEMP}/dhi-regctl"',
        '--repository-uri "${ECR_REPOSITORY_URI}" --digest "${NORMAL_DIGEST}"',
    )
    if (
        any(marker not in publish for marker in required_publish)
        or text.count("publish-image-attestations") != 1
        or "if:" in publish
        or "continue-on-error:" in publish
    ):
        raise WorkflowPolicyError("Release must publish all signed image bundles through regctl")
    for kind in ("provenance", "sbom", "vulnerability"):
        variable = kind.upper() + "_BUNDLE"
        source = "${{ steps.attest_normal_" + kind + ".outputs.bundle-path }}"
        if f"{variable}: {source}" not in publish or f'--{kind} "${{{variable}}}"' not in publish:
            raise WorkflowPolicyError(f"Release must publish the signed {kind} bundle")
    if any(marker not in plan_verify for marker in required_plan):
        raise WorkflowPolicyError("Release plan referrer delta verification is incomplete")
    if any(marker not in deploy_identity for marker in required_deploy_identity):
        raise WorkflowPolicyError("Release deploy Notation identity inspection is incomplete")
    if any(marker not in deploy_verify for marker in required_deploy):
        raise WorkflowPolicyError("Release deploy referrer delta verification is incomplete")
    for step, reference in ((plan_verify, "NORMAL_REFERENCE"), (deploy_identity, "reference")):
        command = f'          bash {RELEASE_ATTESTATION_VERIFIER} "${{{reference}}}"'
        if "if:" in step or "continue-on-error:" in step or not step.endswith(f"\n{command}"):
            raise WorkflowPolicyError("Release plan and deploy must require all OCI attestations")
    if (
        not text.index(deploy_identity) < text.index(deploy_verify) < text.index(acquire)
        or "if:" in deploy_verify
        or "continue-on-error:" in deploy_verify
        or "if:" in acquire
    ):
        raise WorkflowPolicyError("Release must reverify OCI and AWS evidence before locking")

    try:
        risk_index = text.index("name: Apply signed vendor VEX and the time-bounded risk policy")
        managed_index = text.index('notation verify "${NORMAL_REFERENCE}"')
        bundle_index = text.index("name: Create and publish the content-addressed Lambda bundle")
        prepare_index = text.index("name: Prepare immutable CloudFormation change sets")
        baseline_index = text.index("name: Capture ACTIVE referrer baselines before attestations")
        first_attestation_index = text.index("name: Attest normal image provenance")
        sbom_attestation_index = text.index("name: Attest normal image SBOM")
        last_attestation_index = text.index("name: Attest normal image vulnerability assessment")
        verify_index = text.index("name: Strictly verify the Signer identity and four referrers")
        manifest_index = text.index("name: Create the canonical release manifest")
    except ValueError as error:
        raise WorkflowPolicyError("Release referrer delta step order is incomplete") from error
    if not (
        risk_index
        < text.index(preflight)
        < managed_index
        < bundle_index
        < prepare_index
        < baseline_index
        < first_attestation_index
        < sbom_attestation_index
        < text.index(refresh)
        < last_attestation_index
        < text.index(publish)
        < verify_index
        < manifest_index
    ):
        raise WorkflowPolicyError(
            "Release must capture referrers before creating and verifying attestations"
        )


def _validate_release_attestation_summary(text: str) -> None:
    action = "actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6"
    attestation_steps = (
        ("Attest normal image provenance", "attest_normal_provenance"),
        ("Attest normal image SBOM", "attest_normal_sbom"),
        ("Attest normal image vulnerability assessment", "attest_normal_vulnerability"),
        ("Attest the release manifest", "attest_release_manifest"),
    )
    if text.count(f"uses: {action}") != len(attestation_steps):
        raise WorkflowPolicyError("Release must create exactly four attestations")
    try:
        for name, step_id in attestation_steps:
            block = _workflow_step_block(text, name)
            if step_id.startswith("attest_normal_") and (
                "subject-name: ${{ vars.ECR_REPOSITORY_URI }}" not in block
                or "subject-digest: ${{ steps.push-images.outputs.normal_digest }}" not in block
                or "push-to-registry: false" not in block
            ):
                raise WorkflowPolicyError(
                    "Release image attestations must use helper-backed publication"
                )
            if f"id: {step_id}" not in block or "show-summary: false" not in block:
                raise WorkflowPolicyError(
                    "Release attestation actions must defer to the canonical summary"
                )
        summary = _workflow_step_block(text, "Record canonical attestation links")
    except ValueError as error:
        raise WorkflowPolicyError("Release canonical attestation summary is incomplete") from error

    if "https://github.com/pitekusu/shittim-chest/attestations/" in summary:
        raise WorkflowPolicyError("Release attestation summary URL is vulnerable to owner masking")
    required_summary_markers = (
        "steps.attest_normal_provenance.outputs.attestation-id",
        "steps.attest_normal_sbom.outputs.attestation-id",
        "steps.attest_normal_vulnerability.outputs.attestation-id",
        "steps.attest_release_manifest.outputs.attestation-id",
        '[[ ! "${attestation_id}" =~ ^[0-9]+$ ]]',
        "https://github.com/pitek&#117;su/shittim-chest/attestations/",
        "https://github.com/pitek%75su/shittim-chest/attestations/",
        '>> "${GITHUB_STEP_SUMMARY}"',
    )
    if any(marker not in summary for marker in required_summary_markers):
        raise WorkflowPolicyError("Release canonical attestation summary is incomplete")
    if summary.count('write_attestation_link "') != len(attestation_steps):
        raise WorkflowPolicyError("Release must summarize every created attestation exactly once")


def _validate_ci_container_risk(directory: Path) -> None:
    path = directory / "ci.yml"
    if not path.is_file():
        raise WorkflowPolicyError("CI workflow is required")
    text = path.read_text(encoding="utf-8")
    required = (
        "name: Build and load the production image",
        'docker image save --output "${archive}" shittim-chest:step-08b-arm64',
        "--image-kind production",
        "--image-config-digest-file",
    )
    for marker in required:
        if marker not in text:
            raise WorkflowPolicyError(f"CI container risk gate lacks required marker: {marker}")
    digest_block = _workflow_step_block(text, "Record the tested image digest and size")
    required_config_archive = (
        "set -o pipefail",
        "trap 'rm -f \"${archive}\"' EXIT",
        'config_path=$(tar -xOf "${archive}" manifest.json | jq --exit-status --raw-output',
        r"select(length == 1) | .[0].Config | "
        r'select(test("^(blobs/sha256/[0-9a-f]{64}|[0-9a-f]{64}\\.json)$"))',
        'config_sha256=$(tar -xOf "${archive}" "${config_path}" | sha256sum | cut -d \' \' -f 1)',
        'IMAGE_CONFIG_DIGEST="sha256:${config_sha256}"',
    )
    if "steps.build-production.outputs.imageid" in text or any(
        marker not in digest_block for marker in required_config_archive
    ):
        raise WorkflowPolicyError("CI must derive its config digest from the saved raw config")
    if text.count('SOURCE_DATE_EPOCH: "0"') != 2:
        raise WorkflowPolicyError("CI must make production and fault image builds reproducible")
    reproducible_docker_exporter = (
        "outputs: type=docker,rewrite-timestamp=true,compression=gzip,"
        "compression-level=6,force-compression=true"
    )
    if text.count(reproducible_docker_exporter) != 2:
        raise WorkflowPolicyError(
            "CI must deterministically compress both timestamp-normalized image exports"
        )
    production_build_block = _workflow_step_block(text, "Build and load the production image")
    fault_build_block = _workflow_step_block(text, "Build and load the CI-only fault image")
    for block in (production_build_block, fault_build_block):
        if "BUILDKIT_MULTI_PLATFORM" in block:
            raise WorkflowPolicyError(
                "CI Docker image exports must not request a manifest-list result"
            )
    if text.count("production-image-rootfs-diffids.json") != 2:
        raise WorkflowPolicyError(
            "CI must record and retain the risk-bound image rootfs diff ID list"
        )
    if production_build_block.count("no-cache-filters: builder,runtime-base") != 1:
        raise WorkflowPolicyError(
            "CI production build must regenerate the builder snapshot and final runtime stage"
        )
    try:
        buildx_index = text.index("name: Set up Docker Buildx")
        proof_index = text.index("name: Prove Docker ignores generated source bytecode")
        production_index = text.index("name: Build and load the production image")
    except ValueError as error:
        raise WorkflowPolicyError("CI Docker context bytecode proof is required") from error
    if not buildx_index < proof_index < production_index:
        raise WorkflowPolicyError(
            "CI Docker context bytecode proof must precede the production image build"
        )
    proof_block = _workflow_step_block(text, "Prove Docker ignores generated source bytecode")
    proof_markers = (
        'git archive --format=tar "${GITHUB_SHA}" src',
        "python3 -m py_compile src/shittim_chest/__init__.py",
        "'FROM scratch' 'COPY src /src'",
        "docker buildx build",
        '--file "${proof_root}/Dockerfile"',
        '--output "type=local,dest=${proof_root}/actual"',
        'diff --recursive --brief "${proof_root}/clean/src" "${proof_root}/actual/src"',
        "__pycache__",
        "*.py[cod]",
        "\n            .\n",
    )
    if any(marker not in proof_block for marker in proof_markers) or "--ignorefile" in proof_block:
        raise WorkflowPolicyError(
            "CI Docker context proof must compare clean src with actual .dockerignore output"
        )

    risk_block = _workflow_step_block(text, "Enforce fixable severity and residual-risk gates")
    image_risk_markers = (
        "python tools/check_container_risk_acceptance.py \\",
        "--policy security/container-risk-acceptance.json",
        '--raw-report "${RUNNER_TEMP}/grype-image-arm64.full.json"',
        '--vex-report "${RUNNER_TEMP}/grype-image-arm64.vex.json"',
        "--image-kind production",
        '--image-manifest-digest-file "${RUNNER_TEMP}/grype-input/image/image-manifest-digest.txt"',
        "--image-config-digest-file",
        '"${RUNNER_TEMP}/grype-input/image/production-image-config-digest.txt" || status=$?',
    )
    if any(marker not in risk_block for marker in image_risk_markers):
        raise WorkflowPolicyError("CI must verify fixable High/Critical and residual image risk")
    source_risk_markers = (
        '"sbom:${RUNNER_TEMP}/grype-input/source/source-sbom.cdx.json"',
        '--name "source-sbom-actionable"',
        "--only-fixed",
        "--fail-on high || status=$?",
    )
    if risk_block.count("--fail-on high") != 1 or any(
        marker not in risk_block for marker in source_risk_markers
    ):
        raise WorkflowPolicyError("CI must retain the independent fixable source SBOM gate")


def _validate_dhi_vex_evidence(directory: Path) -> None:
    """Keep signed inputs and actual inventory bound to CI and deploy VEX replay."""
    for workflow, sbom_step in (
        ("ci.yml", "Generate and validate the final image SPDX SBOM"),
        (RELEASE_WORKFLOW, "Generate the pushed-digest SPDX SBOM"),
    ):
        text = (directory / workflow).read_text(encoding="utf-8")
        fetch_step = (
            "Fetch and verify the DHI VEX attestation"
            if workflow == "ci.yml"
            else "Prepare pinned vulnerability data before image push"
        )
        fetch = _workflow_step_block(text, fetch_step)
        sbom = _workflow_step_block(text, sbom_step)
        required_fetch = (
            "python -m tools.fetch_dhi_attestations",
            '--regctl "${RUNNER_TEMP}/dhi-regctl"',
            '--cosign "${RUNNER_TEMP}/dhi-cosign"',
            '--scout "${RUNNER_TEMP}/docker-scout"',
        )
        base_inventory = (
            (
                'base_digest=$(cat "${RUNNER_TEMP}/dhi-evidence/base-digest.txt")',
                '"registry:dhi.io/python@${base_digest}"',
                '--base-digest "${base_digest}"',
            )
            if workflow == RELEASE_WORKFLOW
            else ('"registry:dhi.io/python@$(cat "${RUNNER_TEMP}/dhi-evidence/base-digest.txt")"',)
        )
        required_sbom = (
            "SYFT_FILE_METADATA_SELECTION: all",
            *base_inventory,
            "python -m tools.derive_dhi_vex",
            '--vendor-sbom "${RUNNER_TEMP}/dhi-evidence/vendor-spdx.intoto.json"',
            '--vendor-vex-evidence "${RUNNER_TEMP}/dhi-evidence"',
            '--base-package-inventory "${RUNNER_TEMP}/dhi-evidence/base.syft.json"',
            "--package-inventory",
            "--image-config-digest-file",
            "--report",
        )
        if (
            any(marker not in fetch for marker in required_fetch)
            or any(marker not in sbom for marker in required_sbom)
            or "${{ runner.temp }}/dhi-evidence/" not in text
            or "bash tools/install_dhi_verification_tools.sh" not in text
        ):
            raise WorkflowPolicyError("DHI VEX must retain signed and actual package evidence")
        if workflow == RELEASE_WORKFLOW:
            replay = _workflow_step_block(
                text, "Revalidate the manifest and its GitHub attestation"
            )
            required_replay = (
                "python -m tools.derive_dhi_vex",
                '--vendor-sbom "${RUNNER_TEMP}/release/dhi-evidence/vendor-spdx.intoto.json"',
                '--vendor-vex-evidence "${RUNNER_TEMP}/release/dhi-evidence"',
                '--base-package-inventory "${RUNNER_TEMP}/release/dhi-evidence/base.syft.json"',
                '--package-inventory "${RUNNER_TEMP}/release/normal.syft.json"',
                (
                    'cmp "${RUNNER_TEMP}/replayed.openvex.json" '
                    '"${RUNNER_TEMP}/release/normal.openvex.json"'
                ),
                (
                    'cmp "${RUNNER_TEMP}/replayed.vex-mapping.json" '
                    '"${RUNNER_TEMP}/release/normal.vex-mapping.json"'
                ),
            )
            if any(marker not in replay for marker in required_replay):
                raise WorkflowPolicyError("DHI VEX deploy must replay its evidence exactly")


def _validate_android_ci(directory: Path) -> None:
    """Only screen execution is optional; builds and device-bound checks remain required."""

    text = (directory / "ci.yml").read_text(encoding="utf-8")
    try:
        gate = _workflow_job_block(text, "android-gate")
        lint = _workflow_job_block(text, "android-lint")
        android = _workflow_job_block(text, "android-device")
        aggregate = _workflow_step_block(gate, "Preserve one required Android result")
        checks = _workflow_step_block(lint, "Check Kotlin formatting and run Android Lint")
        build = _workflow_step_block(android, "Build debug APKs")
        selection = _workflow_step_block(android, "Select Android instrumentation suite")
        verify = _workflow_step_block(
            android, "Run the selected instrumentation tests on one emulator"
        )
        results = _workflow_step_block(android, "Require executed Android test results")
    except ValueError as error:
        raise WorkflowPolicyError(
            "Android CI must retain its static checks, device tests and aggregate gate"
        ) from error
    if (
        "    if: always()" not in gate.splitlines()
        or "    needs:\n      - changes\n      - android-lint\n      - android-device\n" not in gate
        or "if:" in aggregate
        or not {
            "CI_CHANGES_RESULT: ${{ needs.changes.result }}",
            "CI_SCOPES: ${{ toJSON(needs.changes.outputs) }}",
            "CI_DEPENDENCY_RESULTS: ${{ toJSON(needs) }}",
            "python3 tools/check_ci_scope.py",
            "--job android-lint=android",
            "--job android-device=android",
        }.issubset(line.strip() for line in aggregate.splitlines())
    ):
        raise WorkflowPolicyError("Android gate must aggregate both jobs and the path decision")
    for job, required_steps in (
        (lint, ("verify-android-lint", "reports-android-lint")),
        (
            android,
            (
                "build-android",
                "android-tests",
                "verify-android",
                "verify-android-results",
                "reports-android",
            ),
        ),
    ):
        header = job.split("    steps:\n", 1)[0]
        if not {
            "    needs: changes",
            "    if: needs.changes.outputs.android == 'true'",
            "      CI_CHANGES_RESULT: ${{ needs.changes.result }}",
            "      CI_REQUIRED: ${{ needs.changes.outputs.android }}",
        }.issubset(header.splitlines()):
            raise WorkflowPolicyError("Android jobs must run independently for the same scope")
        final = job.rsplit("\n      - name:", 1)[-1]
        if not {
            "if: always()",
            "CI_STEP_RESULTS: ${{ toJSON(steps) }}",
            "python3 tools/check_ci_scope.py",
            *(f"--require-step {step}" for step in required_steps),
        }.issubset(line.strip() for line in final.splitlines()):
            raise WorkflowPolicyError("Android jobs must verify every required step outcome")

    if (
        "spotlessCheck :app:lintDebug" not in checks
        or "apps/records-android/gradlew -p apps/records-android --continue" not in checks
        or "spotlessApply" in lint
        or ":app:lintDebug" in android
        or "apps/records-android/app/build/reports/lint-results-debug.*" not in lint
        or "if-no-files-found: error" not in lint
        or any(
            task not in build.split()
            for task in (":app:assembleDebug", ":app:assembleDebugAndroidTest")
        )
    ):
        raise WorkflowPolicyError(
            "Android CI must check Spotless and Lint separately from APK builds"
        )
    required_verify = (
        "timeout 12m",
        "-Pandroid.testInstrumentationRunnerArguments.timeout_msec=120000",
        "${{ steps.android-tests.outputs.runner_args }}",
        ":app:connectedDebugAndroidTest",
    )
    if any(marker not in verify for marker in required_verify):
        raise WorkflowPolicyError("Android CI must run bounded selected instrumentation tests")
    if (
        "id: verify-android-results" not in results
        or "python3 tools/check_ci_scope.py --junit-reports "
        "apps/records-android/app/build/outputs/androidTest-results/connected/debug"
        not in " ".join(results.split())
    ):
        raise WorkflowPolicyError("Android CI must require executed JUnit test results")
    input_block = re.search(r"(?m)^      android_screen_tests:\n((?:        .+\n)+)", text)
    required_selection = (
        "id: android-tests",
        "RUN_SCREEN_TESTS: ${{ github.event_name == 'workflow_dispatch' "
        "&& inputs.android_screen_tests }}",
        'if [ "${RUN_SCREEN_TESTS}" = true ]; then',
        'echo "runner_args=" >> "${GITHUB_OUTPUT}"',
        "runner_args=-Pandroid.testInstrumentationRunnerArguments.notAnnotation="
        "dev.pitekusu.shittim.records.ScreenTest",
    )
    if (
        input_block is None
        or "        type: boolean\n" not in input_block[1]
        or "        default: false\n" not in input_block[1]
        or any(marker not in selection for marker in required_selection)
    ):
        raise WorkflowPolicyError("Android screen tests must be an explicit manual opt-in")
    if any("continue-on-error:" in job or "|| true" in job for job in (lint, android, gate)):
        raise WorkflowPolicyError("Android CI must not mask build or instrumentation failures")


def _validate_ty_sarif(text: str, job_id: str, category: str) -> None:
    job = _workflow_job_block(text, job_id)
    expected_permissions = ((("contents", "read"), ("security-events", "write")),)
    workflow_header = text.split("\njobs:\n", 1)[0]
    if _permission_blocks(workflow_header) != ((("contents", "read"),),) or (
        _permission_blocks(job) != expected_permissions
    ):
        raise WorkflowPolicyError("ty SARIF permissions must remain limited to its analysis job")
    check = _workflow_step_block(job, "Check types with ty")
    expected_check = (
        "      - name: Check types with ty\n"
        "        id: ty\n"
        "        run: >-\n"
        "          uv run --frozen ty check --output-format sarif\n"
        f'          > "${{RUNNER_TEMP}}/{category}.sarif"'
    )
    if check.strip() != expected_check.strip():
        raise WorkflowPolicyError("ty SARIF must preserve the frozen type check exit status")
    upload = _workflow_step_block(job, "Upload ty results to code scanning")
    upload, pin_count = re.subn(
        r"(?m)^(        uses: github/codeql-action/upload-sarif)"
        r"@[0-9a-f]{40} # v[0-9]+\.[0-9]+\.[0-9]+$",
        r"\1",
        upload,
    )
    expected_upload = (
        "      - name: Upload ty results to code scanning\n"
        "        if: ${{ !cancelled() && (steps.ty.outcome == 'success' || "
        "steps.ty.outcome == 'failure') }}\n"
        "        uses: github/codeql-action/upload-sarif\n"
        "        with:\n"
        f"          sarif_file: ${{{{ runner.temp }}}}/{category}.sarif\n"
        "          checkout_path: ${{ github.workspace }}\n"
        f"          category: {category}"
    )
    if pin_count != 1 or upload.strip() != expected_upload.strip():
        raise WorkflowPolicyError("ty SARIF must use the standard upload even after type errors")


def _validate_ci_path_isolation(directory: Path) -> None:
    ci_text = (directory / "ci.yml").read_text(encoding="utf-8")
    records_path = directory / RECORDS_CI_WORKFLOW
    if not records_path.is_file():
        raise WorkflowPolicyError("Records CI workflow is required")
    records_text = records_path.read_text(encoding="utf-8")
    _require_full_action_pins(records_text, "Records CI")

    for workflow, text in (("ci.yml", ci_text), (RECORDS_CI_WORKFLOW, records_text)):
        if text.count("python3 tools/classify_ci_paths.py") != 1:
            raise WorkflowPolicyError(f"{workflow} must use the canonical path classifier once")

    _validate_ty_sarif(ci_text, "quality", "ty-core")
    _validate_ty_sarif(records_text, "records-python", "ty-records")

    cdk = _workflow_job_block(ci_text, "cdk")
    if cdk.count("python3 tools/run_npm_audit.py -- npm run audit:infra") != 1:
        raise WorkflowPolicyError(
            "CI CDK job must use the fail-closed npm outage-aware audit runner"
        )

    records_triggers = _top_level_triggers(records_text)
    if records_triggers != ("pull_request", "push", "workflow_dispatch"):
        raise WorkflowPolicyError(
            "Records CI must always create its required result for PR, main, and manual runs"
        )
    trigger_end = records_text.index("\npermissions:")
    if re.search(r"(?m)^\s{4,}(?:paths|paths-ignore):", records_text[:trigger_end]):
        raise WorkflowPolicyError("Records CI triggers must not use path filters")

    scopes = {
        "tests": ("core_tests", ("verify-tests",)),
        "package": ("core_package", ("build-package", "verify-package")),
        "cdk": ("infra", ("audit-infra", "verify-infra")),
        "container-arm64": (
            "runtime_container",
            ("verify-container", "verify-tls", "verify-sbom", "verify-record", "retain-sbom"),
        ),
        "grype": (
            "runtime_container",
            ("scan", "verify-reports", "source-sarif", "image-sarif", "verify-risk"),
        ),
    }
    for job, (scope, steps) in scopes.items():
        block = _workflow_job_block(ci_text, job)
        header = block.split("    steps:\n", 1)[0]
        required = (
            "    if: always()\n",
            "CI_CHANGES_RESULT: ${{ needs.changes.result }}",
            "CI_REQUIRED: ${{ needs.changes.outputs." + scope + " }}",
        )
        if any(marker not in header for marker in required):
            raise WorkflowPolicyError(f"CI {job} must use the canonical fail-closed scope")
        guard = _workflow_step_block(block, "Require an explicit CI scope")
        final = _workflow_step_block(
            block, "Verify the required work or report it as not applicable"
        )
        # Buildx publishes the full registry CA bundle in its node outputs. Only
        # outcomes belong in this environment; the full steps object exceeds the
        # Linux per-variable limit before the required verification can start.
        if job == "container-arm64":
            results_valid = (
                "CI_STEP_RESULTS: >-" in final
                and "toJSON(steps)" not in final
                and all(
                    f'"{step}": {{' in final
                    and all(
                        f'"{field}": "' + "${{ steps['" + step + "']." + field + ' }}"' in final
                        for field in ("outcome", "conclusion")
                    )
                    for step in steps
                )
            )
        else:
            results_valid = "CI_STEP_RESULTS: ${{ toJSON(steps) }}" in final
        if (
            'python3 tools/check_ci_scope.py --github-output "${GITHUB_OUTPUT}"' not in guard
            or "if: always()" not in final
            or "python3 tools/check_ci_scope.py" not in final
            or not results_valid
            or any(f"--require-step {step}" not in final for step in steps)
        ):
            raise WorkflowPolicyError(f"CI {job} must verify every required step outcome")
        for name in re.findall(r"(?m)^      - name: (.+)$", block):
            if name in {
                "Verify hosted runner trust before checkout",
                "Check out the tested commit",
                "Require an explicit CI scope",
                "Verify the required work or report it as not applicable",
            }:
                continue
            if "steps.scope.outputs.required == 'true'" not in _workflow_step_block(block, name):
                raise WorkflowPolicyError(f"CI {job} must scope every heavy step")
        if job == "grype" and any(
            f"--require-dependency {dependency}" not in guard
            for dependency in ("security", "container-arm64")
        ):
            raise WorkflowPolicyError("CI Grype must require successful SBOM producers")

    for job in ("records-python", "records-web"):
        block = _workflow_job_block(records_text, job)
        scope = job.replace("-", "_")
        condition = f"if: needs.records-changes.outputs.{scope} == 'true'"
        if block.count(condition) != 1:
            raise WorkflowPolicyError(f"Records CI {job} must use the canonical path decision")

    records_python = _workflow_job_block(records_text, "records-python")
    if "npm run synth:records" not in cdk or not all(
        marker in records_python
        for marker in (
            "-m shittim_records.generate_contracts",
            "--output ../../contracts/records/v1 --check",
        )
    ):
        raise WorkflowPolicyError("Records CI needs contract checks and shared CDK synthesis")
    required_records_audit = (
        "uv export --quiet --frozen --all-groups --no-emit-local --no-annotate",
        "records-audit-requirements.txt",
        "uv run --frozen pip-audit --strict --require-hashes",
    )
    if any(marker not in records_python for marker in required_records_audit):
        raise WorkflowPolicyError("Records CI must audit the frozen Records Python lock")
    # Several modules use the same DynamoDB fixtures. A file argument silently
    # leaves tests outside that file skipped in an ordinary unit-test invocation.
    tests_name = "Run all Records tests with DynamoDB Local"
    tests_step = (
        f"      - name: {tests_name}\n"
        "        run: uv run --frozen python ../../tools/run_dynamodb_local.py"
    )
    if (
        tests_step not in records_python
        or _workflow_step_block(records_python, tests_name) != tests_step
    ):
        raise WorkflowPolicyError("Records CI must run the full suite with DynamoDB Local")

    records_web = _workflow_job_block(records_text, "records-web")
    setup = _workflow_step_block(records_web, "Set up the pinned Records Web toolchain")
    if any(marker not in setup for marker in RECORDS_WEB_SETUP):
        raise WorkflowPolicyError("Records CI must use the pinned Records Web setup")
    web_install_name = "Install locked Records web dependencies"
    web_install = _workflow_step_block(records_web, web_install_name)
    if f"{PINNED_PNPM_VERSION_CHECK}\n          vp install --frozen-lockfile" not in web_install:
        raise WorkflowPolicyError(
            "Records CI must verify the pinned pnpm version before the frozen install"
        )
    engine_audit_name = "Audit Records web dependency engines"
    if f"name: {engine_audit_name}" not in records_web:
        raise WorkflowPolicyError("Records CI must report Web dependency engine compatibility")
    engine_audit = _workflow_step_block(records_web, engine_audit_name)
    web_check_name = "Check Records web formatting, lint, and types"
    if (
        "pnpm audit engines --json" not in engine_audit
        or "${GITHUB_STEP_SUMMARY}" not in engine_audit
        or re.search(r"(?m)^\s*(?:if|continue-on-error):", engine_audit)
        or not (
            records_web.index(web_install_name)
            < records_web.index(engine_audit_name)
            < records_web.index(web_check_name)
        )
    ):
        raise WorkflowPolicyError("Records CI must report Web dependency engine compatibility")
    signature_step_name = "Verify Records web dependency signatures"
    if f"name: {signature_step_name}" not in records_web:
        raise WorkflowPolicyError("Records CI must retain the dependency signature audit")
    signatures = _workflow_step_block(records_web, signature_step_name)
    signature_condition = "if: needs.records-changes.outputs.records_web_dependencies == 'true'"
    if (
        signature_condition not in signatures
        or "run: pnpm audit signatures" not in signatures
        or "continue-on-error:" in signatures
        or records_web.index(signature_step_name) < records_web.index(web_install_name)
    ):
        raise WorkflowPolicyError("Records CI must fail closed on dependency signature errors")
    changes = _workflow_job_block(records_text, "records-changes")
    dependency_output = (
        "records_web_dependencies: ${{ steps.classify.outputs.records_web_dependencies }}"
    )
    if dependency_output not in changes:
        raise WorkflowPolicyError("Records CI must classify dependency signature audit inputs")
    web_check = _workflow_step_block(records_web, web_check_name)
    if "        run: pnpm run check" not in web_check.splitlines() or re.search(
        r"(?m)^\s*(?:if|continue-on-error):", web_check
    ):
        raise WorkflowPolicyError("Records CI must retain the frozen install and web gates")
    required_records_web = (
        "vp install --frozen-lockfile",
        "pnpm exec vp test",
        "pnpm run build",
        "python3 ../../tools/run_npm_audit.py -- pnpm run audit",
    )
    if any(marker not in records_web for marker in required_records_web):
        raise WorkflowPolicyError("Records CI must retain the frozen install and web gates")
    if "npm ci" in records_web or "package-lock.json" in records_web:
        raise WorkflowPolicyError("Records CI must not fall back to the retired npm lock")

    browser_step_name = "Test Records browser flows and visual contracts"
    comparisons_step_name = "Preserve Records browser comparison images"
    if f"name: {comparisons_step_name}" not in records_web:
        raise WorkflowPolicyError("Records CI must retain bounded browser comparison images")
    browser = _workflow_step_block(records_web, browser_step_name)
    comparisons = _workflow_step_block(records_web, comparisons_step_name)
    required_browser = ("id: browser-tests", "run: pnpm exec playwright test")
    required_comparisons = (
        "if: ${{ failure() && steps.browser-tests.outcome == 'failure' }}",
        "uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2",
        "name: records-web-comparison-${{ github.run_id }}-${{ github.run_attempt }}",
        "if-no-files-found: ignore",
        "retention-days: 7",
    )
    if (
        any(marker not in browser for marker in required_browser)
        or "continue-on-error:" in browser
        or records_web.count("uses: actions/upload-artifact@") != 1
        or any(marker not in comparisons for marker in required_comparisons)
        or records_web.index(comparisons_step_name) < records_web.index(browser_step_name)
    ):
        raise WorkflowPolicyError("Records CI must retain bounded browser comparison images")
    paths = re.search(r"(?m)^          path: \|\n((?:            [^\n]+\n)+)", comparisons)
    expected_paths = (
        "apps/records-web/test-results/**/*-actual.png",
        "apps/records-web/test-results/**/*-expected.png",
        "apps/records-web/test-results/**/*-diff.png",
    )
    if (
        paths is None
        or tuple(line.strip() for line in paths.group(1).splitlines()) != expected_paths
    ):
        raise WorkflowPolicyError("Records CI browser evidence must include only comparison PNGs")

    records_gate = _workflow_job_block(records_text, "records-gate")
    required_records_gate = (
        "if: always()",
        "- records-changes",
        "- records-python",
        "- records-web",
        "CI_CHANGES_RESULT: ${{ needs.records-changes.result }}",
        "CI_SCOPES: ${{ toJSON(needs.records-changes.outputs) }}",
        "CI_DEPENDENCY_RESULTS: ${{ toJSON(needs) }}",
        "python3 tools/check_ci_scope.py",
        "--job records-python=records_python",
        "--job records-web=records_web",
    )
    if any(marker not in records_gate for marker in required_records_gate):
        raise WorkflowPolicyError(
            "Records CI must preserve one required result around all conditional Records jobs"
        )


def _validate_records_workflows(directory: Path) -> None:
    web_package = directory.parent.parent / "apps/records-web/package.json"
    try:
        scripts = json.loads(web_package.read_text(encoding="utf-8"))["scripts"]
        check_script = scripts["check"]
        audit_script = scripts["audit"]
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise WorkflowPolicyError("Records web gates require the shared check script") from error
    # Vite+ can read lint and format settings without running vite.config.ts.
    expected_check = (
        "vp check --deny-warnings --continue-on-error && tsc --noEmit && pnpm run contracts:check"
    )
    if check_script != expected_check or (
        scripts.get("contracts:check") != "node scripts/generate-contract-validator.mjs --check"
    ):
        raise WorkflowPolicyError(
            "Records web gates must report all diagnostics, fail on warnings, "
            "and check declarations and generated validators"
        )
    if audit_script != (
        "pnpm audit --audit-level=low --json | "
        "node ../../infra/check-audit.mjs npm-audit-exceptions.json"
    ):
        raise WorkflowPolicyError("Records web gates must use the dated dependency audit gate")

    release_path = directory / RECORDS_RELEASE_WORKFLOW
    backfill_path = directory / RECORDS_BACKFILL_WORKFLOW
    if not release_path.is_file() or not backfill_path.is_file():
        raise WorkflowPolicyError("Records release and backfill workflows are required")
    release = release_path.read_text(encoding="utf-8")
    backfill = backfill_path.read_text(encoding="utf-8")
    _require_full_action_pins(release, "Records Release")
    _validate_release_main_checks(release)
    _require_full_action_pins(backfill, "Records Backfill")
    if _top_level_triggers(release) != ("workflow_dispatch",):
        raise WorkflowPolicyError("Records Release must use exactly workflow_dispatch")
    if _top_level_triggers(backfill) != ("workflow_dispatch",):
        raise WorkflowPolicyError("Records Backfill must use exactly workflow_dispatch")
    if "secrets." in release or "secrets." in backfill:
        raise WorkflowPolicyError("Records workflows must consume only pre-registered handles")

    setup = _workflow_step_block(release, "Set up the pinned Records Web toolchain")
    if any(marker not in setup for marker in RECORDS_WEB_SETUP):
        raise WorkflowPolicyError("Records Release must use the pinned Records Web setup")

    install_step = _workflow_step_block(release, "Install frozen build environments")
    app_local_pnpm = (
        "          (\n"
        "            cd apps/records-web\n"
        f"            {PINNED_PNPM_VERSION_CHECK}\n"
        "            vp install --frozen-lockfile\n"
        "          )"
    )
    if PINNED_PNPM_VERSION_CHECK not in install_step:
        raise WorkflowPolicyError(
            "Records Release must verify the pinned pnpm version before the frozen install"
        )
    if install_step.count(app_local_pnpm) != 1:
        raise WorkflowPolicyError(
            "Records Release must resolve pinned pnpm from the Records Web package boundary"
        )
    if "pnpm --dir apps/records-web" in install_step:
        raise WorkflowPolicyError("Records Release must not resolve pnpm from the repository root")

    web_build = _workflow_step_block(release, "Build and audit Records web")
    if not all(
        marker in web_build
        for marker in (
            "working-directory: apps/records-web",
            "pnpm run build",
            "python3 ../../tools/run_npm_audit.py -- pnpm run audit",
        )
    ) or re.search(r"(?m)^\s*(?:if|continue-on-error):", web_build):
        raise WorkflowPolicyError("Records Release must build and audit the Records Web package")

    plan_handles = _workflow_step_block(release, "Validate Records plan handles")
    if 'test "${PUBLIC_HOSTNAME}" = "shittim.pitekusu.dev"' not in plan_handles:
        raise WorkflowPolicyError(
            "Records Release hostname must match the fixed Memorial upload CORS origin"
        )

    executable_filter = (
        '| if type == "boolean" then tostring else error("executable must be boolean") end'
    )
    if release.count(executable_filter) != 2:
        raise WorkflowPolicyError(
            "Records Release must extract executable as a boolean-safe string"
        )

    safety_command = "tools/records_release_manifest.py validate-change-set-safety"
    edge_migration_markers = (
        "--include-property-values",
        '--expected-edge-hostname "${PUBLIC_HOSTNAME}"',
        '--expected-edge-zone-id "${HOSTED_ZONE_ID}"',
        '--expected-edge-zone-name "${HOSTED_ZONE_NAME}"',
    )
    if (
        release.count(safety_command) != 2
        or release.count('--logical-name "${logical_name}"') != 2
        or any(release.count(marker) != 1 for marker in edge_migration_markers)
    ):
        raise WorkflowPolicyError(
            "Records Release must scope replacements to immutable application resources "
            "and the exact edge alias migration"
        )
    deployed_hostname = _workflow_step_block(
        release, "Verify the deployed Records hostname against attested evidence"
    )
    required_deployed_hostname_markers = (
        "records-release-manifest.json",
        "hostname=$(jq --exit-status --raw-output '.records_public_hostname'",
        "--stack-name ShittimChest-Prod-RecordsApplication",
        "--stack-name ShittimChest-Prod-RecordsEdge",
        'select(.ParameterKey == "RecordsPublicHostname")',
        'select(.OutputKey == "RecordsPublicOrigin")',
        'test "${hostname}" = "${application_hostname}"',
        'test "${application_hostname}" = "${edge_hostname}"',
        'test "${public_origin}" = "https://${hostname}"',
    )
    if any(marker not in deployed_hostname for marker in required_deployed_hostname_markers):
        raise WorkflowPolicyError(
            "Records Release must bind its attested hostname to the deployed Records stacks"
        )
    change_set_calls = (
        "create_plan stateful ShittimChest-Prod-RecordsStateful",
        "create_plan application ShittimChest-Prod-RecordsApplication",
        "create_plan edge ShittimChest-Prod-RecordsEdge",
    )
    if any(release.count(call) != 1 for call in change_set_calls):
        raise WorkflowPolicyError("Records Release must propagate each create_plan safety failure")
    plan_step = _workflow_step_block(release, "Create and validate the three Records Change Sets")
    mobile_settings = (
        'any(.Stacks[0].Parameters[]; .ParameterKey == "MobileDebateEnabled")',
        'any(.Stacks[0].Parameters[]; .ParameterKey == "MobileDebateChannelId")',
        "ParameterKey=MobileDebateEnabled,UsePreviousValue=true",
        "ParameterKey=MobileDebateChannelId,UsePreviousValue=true",
        "ParameterKey=MobileDebateEnabled,ParameterValue=false",
        '"ParameterKey=MobileDebateChannelId,ParameterValue=")',
        '"$@" "${mobile_debate_parameters[@]}" --query Id --output text',
        '--expected-parameter "MobileDebateEnabled=${mobile_debate_enabled}"',
    )
    if any(marker not in plan_step for marker in mobile_settings):
        raise WorkflowPolicyError(
            "Records Release must preserve fail-closed mobile debate settings"
        )
    if 'select(.ParameterKey == "MobileDebateChannelId")' in plan_step:
        raise WorkflowPolicyError("Records Release must not read the NoEcho mobile channel value")
    if (
        "          set -e\n          create_plan stateful" not in plan_step
        or "|| true" in plan_step
    ):
        raise WorkflowPolicyError("Records Release must propagate each create_plan safety failure")
    stack_status_markers = (
        'error("expected exactly one stack")',
        ".[0].StackStatus",
        '""|REVIEW_IN_PROGRESS) type=CREATE ;;',
    )
    if "DeletionTime" in plan_step:
        raise WorkflowPolicyError("Records Release must not infer stack absence from DeletionTime")
    if "REVIEW_IN_PROGRESS|ROLLBACK_COMPLETE) type=CREATE ;;" in plan_step:
        raise WorkflowPolicyError("Records Release must reject an active ROLLBACK_COMPLETE stack")
    if any(marker not in plan_step for marker in stack_status_markers):
        raise WorkflowPolicyError("Records Release must classify a named stack by StackStatus")
    if (
        "records_distribution_id=" in plan_step
        or '--expected-parameter "RecordsPublicHostname=${PUBLIC_HOSTNAME}"' not in plan_step
    ):
        raise WorkflowPolicyError(
            "Records Release must allow Edge recovery without a pre-existing distribution"
        )
    if (
        release.count(
            'memorial_upload_origin_domain="shittim-chest-production-records-memorial-upload-'
            '${account}.s3.${AWS_REGION}.amazonaws.com"'
        )
        != 2
        or release.count(
            "ParameterKey=RecordsMemorialUploadOriginDomain,"
            'ParameterValue="${memorial_upload_origin_domain}"'
        )
        != 1
        or release.count(
            '--expected-parameter "RecordsMemorialUploadOriginDomain='
            '${memorial_upload_origin_domain}"'
        )
        != 2
        or release.count("\"connect-src 'self' ${expected_upload_origin}\"") != 1
    ):
        raise WorkflowPolicyError(
            "Records Release must bind and verify the exact Memorial upload origin"
        )

    release_markers = (
        "name: Records Release",
        "group: production-release",
        "runs-on: ubuntu-26.04-arm",
        "source_stream_arn:",
        "python3 tools/check_release_ci.py",
        "npm run synth:records",
        "tools/build_records_bundle.py",
        "--only-binary=:all:",
        '--python-version "${PYTHON_VERSION}"',
        "--python-platform aarch64-manylinux_2_28",
        "tools/build_records_web_artifact.py",
        "--format cyclonedx1.5",
        "vars.AWS_RECORDS_PLAN_ROLE_ARN",
        "vars.AWS_RECORDS_DEPLOY_ROLE_ARN",
        "Verify Records deployment account and parameter metadata",
        "aws sts get-caller-identity --query Account --output text",
        'test "${stream_account}" = "${account}"',
        "aws ssm describe-parameters",
        "/shittim-chest/production/records/identity-hmac-key",
        "/shittim-chest/production/records/presentation/v0001",
        "/shittim-chest/production/records/discord/oauth/v0001",
        "/shittim-chest/production/records/discord/client-secret",
        "/shittim-chest/production/records/session-key",
        "/shittim-chest/production/records/openai/admin-key",
        "/shittim-chest/production/records/openai/inspector-translation-api-key",
        "/shittim-chest/production/records/openai/memorial-api-key",
        "/shittim-chest/production/records/openai/project-id",
        "/shittim-chest/production/records/admin/discord-user-id",
        '.[0].Name == $name and .[0].Type == "SecureString" and',
        '.[0].Tier == "Standard" and (.[0].Version | type == "number" and . >= 1)',
        "records-release-${{ github.run_id }}-${{ github.run_attempt }}-stateful",
        "records-release-${{ github.run_id }}-${{ github.run_attempt }}-application",
        "records-release-${{ github.run_id }}-${{ github.run_attempt }}-edge",
        "ShittimChest-Prod-RecordsStateful",
        "ShittimChest-Prod-RecordsApplication",
        "ShittimChest-Prod-RecordsEdge",
        "RecordsPublicHostname",
        "RecordsHostedZoneId",
        "--include-property-values",
        "--expected-edge-hostname",
        "--expected-edge-zone-id",
        "--expected-edge-zone-name",
        "RecordsApiOriginDomain",
        "RecordsMediaOriginDomain",
        "records-web.zip",
        "web_artifact_sha256",
        "records-web-sbom.cdx.json",
        "web_sbom_sha256",
        "records_public_hostname",
        "cloudfront create-invalidation",
        "Restore the previous Records Web files after a post-publish failure",
        "records-previous-index-version",
        "s3api copy-object",
        "s3api delete-object",
        "tools/records_release_manifest.py create-entry",
        "tools/records_release_manifest.py create-manifest",
        '--records-public-hostname "${PUBLIC_HOSTNAME}"',
        "tools/records_release_manifest.py validate-manifest",
        "--signer-workflow pitekusu/shittim-chest/.github/workflows/records-release.yml",
        "--source-ref refs/heads/main",
        '--type "${type}"',
        'if [ "${executable}" = false ]',
        "Remove attested no-op Records Change Sets before approval",
        "uses: actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6 # v4",
        "environment: production",
        "Execute only the attested Records Change Sets",
        'case "${type}" in',
        "stack-create-complete",
        "stack-update-complete",
        "cloudformation update-termination-protection",
        "--enable-termination-protection",
        "EnableTerminationProtection",
        ".Stacks[0].EnableTerminationProtection == true",
        "Clean up only unexecuted Records Change Sets",
        "Confirm this Records release has no unexecuted Change Sets",
        "RecordsBundleCodeSha256",
        "RecordsPublicHostname",
        'ParameterKey=RecordsPublicHostname,ParameterValue="${PUBLIC_HOSTNAME}"',
        "bundle_code_sha256=$(printf '%s' \"${bundle_hash}\" | xxd -r -p | base64 -w0)",
        '--expected-parameter "RecordsBundleCodeSha256=${bundle_code_sha256}"',
        "Verify anonymous and protected Records API boundaries",
        '"${endpoint}/api/v1/session?contract=admin-v1"',
        '"${endpoint}/api/v1/records"',
        '"${endpoint}/api/v1/admin/status"',
        ".isAdmin == false",
        '.error.code == "AUTHENTICATION_REQUIRED"',
    )
    if any(marker not in release for marker in release_markers):
        raise WorkflowPolicyError("Records Release is missing its immutable plan/deploy boundary")
    if (
        release.count(
            "--signer-workflow pitekusu/shittim-chest/.github/workflows/records-release.yml"
        )
        != 2
        or release.count("--source-ref refs/heads/main") != 2
    ):
        raise WorkflowPolicyError("Records Release is missing its immutable plan/deploy boundary")
    if release.count('--expected-parameter "RecordsBundleCodeSha256=') != 2:
        raise WorkflowPolicyError(
            "Records Release must verify the Lambda code checksum during plan and deploy"
        )
    if release.count('--type "${type}"') != 2:
        raise WorkflowPolicyError("Records Release must attest and revalidate each Change Set type")
    deploy_block = _workflow_job_block(release, "deploy")
    if deploy_block.count("environment: production") != 1:
        raise WorkflowPolicyError("Records deploy requires one production Environment approval")
    if "ChangeSetType" in release:
        raise WorkflowPolicyError("Records Release must use only the attested Change Set type")
    if release.index("execute stateful") >= release.index("execute application"):
        raise WorkflowPolicyError("Records Release must preserve Stateful before Application")
    if release.index("execute application") >= release.index("execute edge"):
        raise WorkflowPolicyError("Records Release must preserve Application before Edge")
    execute_start = release.index("          execute() {")
    execute_end = release.index("          manifest=", execute_start)
    execute_step = release[execute_start:execute_end]
    if 'if [ "${executable}" = false ]; then\n              return 0' in execute_step:
        raise WorkflowPolicyError(
            "Records Release must protect stable no-op stacks before continuing"
        )
    if execute_step.index("cloudformation update-termination-protection") <= execute_step.index(
        "cloudformation execute-change-set"
    ):
        raise WorkflowPolicyError(
            "Records Release must enable termination protection after execution"
        )
    if release.count(".Stacks[0].EnableTerminationProtection == true") != 2:
        raise WorkflowPolicyError(
            "Records Release must verify termination protection during and after deployment"
        )
    stable_noop_statuses = (
        "CREATE_COMPLETE|UPDATE_COMPLETE|UPDATE_ROLLBACK_COMPLETE|IMPORT_COMPLETE) ;;"
    )
    if release.count(stable_noop_statuses) != 2:
        raise WorkflowPolicyError(
            "Records Release must preserve all stable statuses accepted by its no-op plan"
        )
    if "docker build" in release or "docker push" in release:
        raise WorkflowPolicyError("Records Release must not build or push a Fargate image")
    web_publish_block = _workflow_step_block(release, "Publish the attested Records Web artifact")
    asset_upload = 'aws s3 cp "${web_stage}/assets" "s3://${web_bucket}/assets"'
    app_links_upload = 'aws s3 cp "${assetlinks}" "s3://${web_bucket}/.well-known/assetlinks.json"'
    entry_upload = 'aws s3 cp "${web_stage}/index.html" "s3://${web_bucket}/index.html"'
    if (
        web_publish_block.count(asset_upload) != 1
        or web_publish_block.count(app_links_upload) != 1
        or web_publish_block.count(entry_upload) != 1
        or web_publish_block.count("public,max-age=31536000,immutable") != 1
        or not (
            web_publish_block.index(asset_upload)
            < web_publish_block.index(app_links_upload)
            < web_publish_block.index(entry_upload)
        )
        or '--content-type "application/json"' not in web_publish_block
        or '"/.well-known/assetlinks.json"' not in web_publish_block
        or "--delete" in web_publish_block
    ):
        raise WorkflowPolicyError(
            "Records Release must publish assets and App Links before index "
            "without deleting old hashes"
        )
    web_rollback_block = _workflow_step_block(
        release, "Restore the previous Records Web files after a post-publish failure"
    )
    if (
        web_publish_block.count("records-previous-assetlinks-version") < 2
        or web_publish_block.count("records-assetlinks-published") != 1
        or 'if [ -f "${RUNNER_TEMP}/records-assetlinks-published" ]; then' not in web_rollback_block
        or "--key .well-known/assetlinks.json" not in web_rollback_block
        or (
            'aws s3api delete-object --bucket "${web_bucket}" \\\n'
            "                --key .well-known/assetlinks.json"
        )
        not in web_rollback_block
        or '"/.well-known/assetlinks.json"' not in web_rollback_block
    ):
        raise WorkflowPolicyError(
            "Records Release must restore the prior App Links file after a publish failure"
        )

    backfill_markers = (
        "name: Records Backfill",
        "group: records-backfill",
        "environment: production",
        "timeout-minutes: 60",
        "vars.AWS_RECORDS_BACKFILL_ROLE_ARN",
        "role-duration-seconds: 3600",
        'test "${MODE}" = dry-run || test "${MODE}" = apply',
        'test "${PAGE_LIMIT}" -ge 1',
        'test "${PAGE_LIMIT}" -le 100',
        'BACKFILL_MAX_PAGES: "25"',
        "lambda get-function-configuration",
        "lambda invoke",
        "shittim-chest-production-records-backfill",
        'keys == ["candidates","complete","mode","projected","skipped","validated"]',
        ".validated == .candidates",
        "for ((page = 1; page <= BACKFILL_MAX_PAGES; page++)); do",
        'test "${complete}" = true',
    )
    if any(marker not in backfill for marker in backfill_markers):
        raise WorkflowPolicyError("Records Backfill is not bounded and content-free")
    if "while " in backfill:
        raise WorkflowPolicyError("Records Backfill completion loop must remain bounded")


def _workflow_job_block(text: str, job_id: str) -> str:
    """Return one literal top-level workflow job for strict policy checks."""

    marker = f"  {job_id}:\n"
    start = text.index(marker)
    next_job = re.search(r"(?m)^  [a-zA-Z0-9_-]+:\s*$", text[start + len(marker) :])
    if next_job is None:
        return text[start:]
    end = start + len(marker) + next_job.start()
    return text[start:end]


def _workflow_step_block(text: str, name: str) -> str:
    """Return one literal top-level workflow step for strict policy checks."""

    marker = f"      - name: {name}"
    start = text.index(marker)
    end = text.find("\n      - name:", start + len(marker))
    return text[start : len(text) if end == -1 else end]


def _validate_drift(directory: Path) -> None:
    path = directory / DRIFT_WORKFLOW
    if not path.is_file():
        raise WorkflowPolicyError("the infrastructure Drift workflow is required")
    text = path.read_text(encoding="utf-8")
    if _top_level_triggers(text) != ("schedule", "workflow_dispatch"):
        raise WorkflowPolicyError("Drift must use only schedule and workflow_dispatch")
    if _permission_blocks(text) != (
        (),
        (("contents", "read"), ("id-token", "write"), ("issues", "write")),
    ):
        raise WorkflowPolicyError("Drift permissions are not canonical")
    required = (
        "name: Infrastructure Drift",
        "cancel-in-progress: false",
        "timeout-minutes: 90",
        "vars.AWS_RELEASE_DRIFT_ROLE_ARN",
        "vars.AWS_RECORDS_DRIFT_ROLE_ARN",
        "detect-stack-drift",
        "describe-stack-drift-detection-status",
        "Detect Records stack drift without remediation",
        "ShittimChest-Prod-RecordsStateful",
        "ShittimChest-Prod-RecordsApplication",
        "ShittimChest-Prod-RecordsEdge",
        "--label infrastructure-drift",
        "This workflow never remediates drift.",
    )
    for marker in required:
        if marker not in text:
            raise WorkflowPolicyError(f"Drift lacks required policy marker: {marker}")
    if text.count("role-duration-seconds: 3600") != 2:
        raise WorkflowPolicyError("Drift roles must cover their serial detection windows")
    for name in ("Acquire read-only AWS credentials", "Acquire read-only Records AWS credentials"):
        if f"      - name: {name}\n" not in text:
            raise WorkflowPolicyError(f"Drift lacks credential step: {name}")
        step = _workflow_step_block(text, name)
        for setting in (
            "retry-max-attempts: 3",
            "action-timeout-s: 60",
            "aws-client-timeout-ms: 10000",
        ):
            if f"          {setting}" not in step.splitlines():
                raise WorkflowPolicyError(f"Drift credentials require {setting} in {name}")
    if re.search(
        r"secrets\.|environment:\s*production|execute-change-set|create-change-set|"
        r"\b(?:update|delete)-stack\b|\bcdk\s+deploy\b|runs-on:\s*self-hosted",
        text,
    ):
        raise WorkflowPolicyError("Drift contains mutation beyond its single Issue")
    _require_full_action_pins(text, "Drift")


def _validate_grype_database_action(directory: Path) -> None:
    text = (directory.parent / "actions/prepare-grype-db/action.yml").read_text()
    _require_full_action_pins(text, "Grype database")
    update = text.split("    - name: Require a successful database update", 1)[-1]
    update = update.split("    - name:", 1)[0]
    if (
        'run: python3 tools/prepare_grype_db.py --binary "${RUNNER_TEMP}/grype" --update'
        not in update
        or "if:" in update
        or "continue-on-error:" in text
        or "if: ${{ github.ref == 'refs/heads/main' && steps.cache.outputs.cache-hit != 'true' }}"
        not in text
    ):
        raise WorkflowPolicyError("Grype cache must require freshness and only save from main")


def _validate_android_jdk_action(directory: Path) -> None:
    action = directory.parent / "actions/setup-android-jdk/action.yml"
    if not action.is_file():
        raise WorkflowPolicyError("Android JDK setup action is required")
    _require_full_action_pins(action.read_text(encoding="utf-8"), "Android JDK setup")


def _require_full_action_pins(text: str, label: str) -> None:
    for action in re.findall(r"(?m)^\s*(?:-\s*)?uses:\s*([^\s#]+)", text):
        # These repository actions are bound to the immutable checkout SHA.
        if action in {
            "./.github/actions/prepare-grype-db",
            "./.github/actions/configure-tls",
            "./.github/actions/setup-android-jdk",
        }:
            continue
        _, separator, revision = action.rpartition("@")
        if not separator or re.fullmatch(r"[0-9a-f]{40}", revision) is None:
            raise WorkflowPolicyError(f"{label} action is not pinned to a full commit SHA")


def _validate_consistent_action_pins(directory: Path) -> None:
    """Require one commit for every repeated action version across workflows."""

    pins: dict[tuple[str, str], str] = {}
    pattern = re.compile(r"(?m)^\s*uses:\s*([^@\s#]+)@([0-9a-f]{40})\s+#\s*([^\s#]+)\s*$")
    for path in sorted((*directory.glob("*.yml"), *directory.glob("*.yaml"))):
        for action, revision, version in pattern.findall(path.read_text(encoding="utf-8")):
            key = (action, version)
            previous = pins.setdefault(key, revision)
            if previous != revision:
                raise WorkflowPolicyError(f"inconsistent action pin for {action} {version}")


def _validate_canonical_deploy_guard_permissions(text: str) -> None:
    """Require the only OIDC-capable workflow to use one literal permission block."""

    expected = ((), (("contents", "read"), ("id-token", "write")))
    if _permission_blocks(text) != expected:
        raise WorkflowPolicyError(
            "Deploy Guard must grant exactly canonical contents: read and id-token: write"
        )


def _contains_forbidden_non_guard_permissions(text: str) -> bool:
    """Allow only literal actions: read and categorically reserve id-token for Deploy Guard."""

    return any(
        permission == "id-token" or (permission == "actions" and access != "read")
        for block in _permission_blocks(text)
        for permission, access in block
    )


def _validate_permission_syntax(directory: Path) -> None:
    """Reject permission obfuscation before applying workflow-specific policy."""

    for path in sorted((*directory.glob("*.yml"), *directory.glob("*.yaml"))):
        try:
            _permission_blocks(path.read_text(encoding="utf-8"))
        except WorkflowPolicyError as error:
            raise WorkflowPolicyError(
                f"workflow {path.name} contains non-canonical permissions: {error}"
            ) from None


# Several checks parse the same workflow. Key by contents so edits are seen immediately.
@lru_cache(maxsize=32)
def _permission_blocks(text: str) -> tuple[tuple[tuple[str, str], ...], ...]:
    """Parse canonical GitHub permission mappings and reject YAML indirection."""

    uncommented = tuple(_strip_yaml_comment(line) for line in text.splitlines())
    normalized = tuple(_decode_yaml_hexadecimal_escapes(line) for line in uncommented)
    headers: list[tuple[int, int, str]] = []
    permission_key_count = 0
    for index, (raw, decoded) in enumerate(zip(uncommented, normalized, strict=True)):
        matches = PERMISSIONS_KEY.findall(decoded)
        permission_key_count += len(matches)
        if not matches:
            continue
        match = re.fullmatch(r"(?P<indent> *)permissions:(?P<tail>.*)", raw)
        if match is None or decoded != raw or len(matches) != 1:
            raise WorkflowPolicyError("permissions keys must use literal canonical YAML")
        headers.append((index, len(match.group("indent")), match.group("tail").strip()))
    if len(headers) != permission_key_count:
        raise WorkflowPolicyError("permissions mappings must not use duplicate syntax")

    blocks: list[tuple[tuple[str, str], ...]] = []
    for index, indentation, tail in headers:
        if tail == "{}":
            blocks.append(())
            continue
        if tail:
            raise WorkflowPolicyError("permissions mappings must not use shorthand or flow syntax")
        entries: list[tuple[str, str]] = []
        for raw in uncommented[index + 1 :]:
            if not raw.strip():
                continue
            nested_indentation = len(raw) - len(raw.lstrip())
            if nested_indentation <= indentation:
                break
            if nested_indentation != indentation + 2:
                raise WorkflowPolicyError("permission entries must use canonical indentation")
            match = re.fullmatch(
                rf" {{{indentation + 2}}}([a-z][a-z-]*): (read|write|none)",
                raw,
            )
            if match is None:
                raise WorkflowPolicyError("permission entries must use literal read/write/none")
            entry = (match.group(1), match.group(2))
            if any(existing[0] == entry[0] for existing in entries):
                raise WorkflowPolicyError("permission entries must not be duplicated")
            entries.append(entry)
        blocks.append(tuple(entries))
    return tuple(blocks)


def _decode_yaml_hexadecimal_escapes(value: str) -> str:
    def replacement(match: re.Match[str]) -> str:
        raw = next(group for group in match.groups() if group is not None)
        try:
            return chr(int(raw, 16))
        except ValueError:  # pragma: no cover - the regular expression proves hexadecimal input
            return match.group(0)

    return YAML_HEXADECIMAL_ESCAPE.sub(replacement, value)


def _strip_yaml_comment(line: str) -> str:
    """Remove YAML comments while retaining hashes inside quoted scalars."""

    single_quoted = False
    double_quoted = False
    escaped = False
    for index, character in enumerate(line):
        if double_quoted:
            if escaped:
                escaped = False
            elif character == "\\":
                escaped = True
            elif character == '"':
                double_quoted = False
            continue
        if single_quoted:
            if character != "'":
                continue
            if index + 1 < len(line) and line[index + 1] == "'":
                continue
            single_quoted = False
            continue
        if character == '"':
            double_quoted = True
        elif character == "'":
            single_quoted = True
        elif character == "#" and (index == 0 or line[index - 1].isspace()):
            return line[:index].rstrip()
    return line.rstrip()


def _top_level_triggers(text: str) -> tuple[str, ...]:
    lines = text.splitlines()
    for index, line in enumerate(lines):
        if line == "on:":
            triggers: list[str] = []
            for nested in lines[index + 1 :]:
                if nested and not nested[0].isspace() and not nested.lstrip().startswith("#"):
                    break
                match = re.match(r"^  ([a-zA-Z_][a-zA-Z0-9_-]*):(?:\s|$)", nested)
                if match is not None:
                    triggers.append(match.group(1))
            return tuple(triggers)
        if line.startswith("on:"):
            return ()
    return ()


def _validate_workflow_run_allowlist(directory: Path) -> None:
    path = directory / WORKFLOW_RUN_NOTIFICATION
    if not path.is_file():
        raise WorkflowPolicyError("the workflow-run Discord notification is required")
    text = path.read_text(encoding="utf-8")
    for workflow in (
        "Production Deploy Guard",
        "Production Release",
        "Infrastructure Drift",
        "Student Gacha Roster Update",
    ):
        marker = f"      - {workflow}"
        if text.count(marker) != 1 or marker not in text.splitlines():
            raise WorkflowPolicyError(f"{workflow} must be in the notification allowlist")
    if "pull-requests: read" not in text:
        raise WorkflowPolicyError("workflow-run PR metadata lookup requires pull-requests: read")


def _validate_vulnerability_alerts_permission(directory: Path) -> None:
    uses: list[tuple[str, str]] = []
    for path in sorted((*directory.glob("*.yml"), *directory.glob("*.yaml"))):
        for line in path.read_text(encoding="utf-8").splitlines():
            if "vulnerability-alerts:" in line and not line.lstrip().startswith("#"):
                uses.append((path.name, line.strip()))
    expected = [("discord-security-digest.yml", "vulnerability-alerts: read")]
    if uses != expected:
        raise WorkflowPolicyError(
            "vulnerability-alerts is restricted to one read-only Security Digest permission"
        )


def main() -> int:
    try:
        count = validate_notification_workflows()
    except (OSError, UnicodeDecodeError, WorkflowPolicyError) as error:
        print(error, file=sys.stderr)
        return 1
    print(f"notification workflow policy is valid: {count} target workflow")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
