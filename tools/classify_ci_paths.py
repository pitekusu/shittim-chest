#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Classify changed paths for isolated Runtime, Records, and Android CI work."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import subprocess
from collections.abc import Iterable
from pathlib import Path, PurePosixPath

RUNTIME_CONTEXT_FILES = frozenset(
    {
        ".dockerignore",
        "Dockerfile",
        "LICENSE",
        "PACKAGE_DESCRIPTION.md",
        "pyproject.toml",
        "uv.lock",
        "tests/__init__.py",
        "tests/fixtures/container_process.py",
        "tools/canonicalize_wheel_records.py",
        "tools/install_runtime_ca.py",
        "tools/transfer_tree_deterministically.py",
    }
)
RUNTIME_CONTEXT_PREFIXES = ("src/",)
STUDENT_GACHA_ROSTER_PATH = "data/student-gacha/blue_archive_characters_with_npcs.json"
RUNTIME_VALIDATION_FILES = frozenset(
    {
        "tools/check_ci_scope.py",
        "tests/unit/tools/test_check_ci_scope.py",
        "tools/containers/Dockerfile",
        "tools/container_images.py",
        ".github/tool-versions.json",
        ".github/workflows/ci.yml",
        "security/container-risk-acceptance.json",
        "security/container-risk-acceptance.schema.json",
        "tools/derive_dhi_vex.py",
        "tools/fetch_dhi_attestations.py",
        "tools/install_dhi_verification_tools.sh",
        "tools/report_grype_db.py",
        "tests/unit/tools/test_derive_dhi_vex.py",
        "tests/unit/tools/test_fetch_dhi_attestations.py",
    }
)
RUNTIME_VALIDATION_PREFIXES = (
    "tests/unit/tools/test_check_container",
    "tests/unit/tools/test_check_image_sbom.py",
    "tools/check_container",
    "tools/check_image_sbom.py",
    "tools/report_grype.py",
    "tools/run_container_gate.py",
)
RECORDS_FILES = frozenset(
    {
        "tests/unit/tools/test_build_records_web_artifact.py",
        "tools/build_records_web_artifact.py",
        "tools/sync_docs.py",
    }
)
COMMIT_SHA = re.compile(r"^[0-9a-f]{40}$")
ANDROID_PREFIX = "apps/records-android/"
ANDROID_SHARED_FILES = frozenset(
    {
        "tools/check_ci_scope.py",
        "tests/unit/tools/test_check_ci_scope.py",
        "tools/classify_ci_paths.py",
        ".github/workflows/ci.yml",
    }
)
ANDROID_BUILD_TOOL_FILES = frozenset(
    {
        "tools/run_android_build.py",
        "tools/android_build.init.gradle.kts",
        "tests/unit/tools/test_run_android_build.py",
    }
)
SCOPES = (
    "core_tests",
    "core_package",
    "infra",
    "runtime_container",
    "android",
    "records_python",
    "records_contract",
    "records_web",
    "records_infra",
)
PIPELINE_FILES = ANDROID_SHARED_FILES | {
    ".github/workflows/records-ci.yml",
    ".github/tool-versions.json",
    "tools/check_notification_workflows.py",
    "tests/unit/tools/test_check_notification_workflows.py",
}
HOST_TOOL_FILES = frozenset(
    {
        ".node-version",
        ".python-version",
        ".github/python-downloads.json",
        "tests/unit/tools/test_classify_ci_paths.py",
    }
)
CI_WORKFLOW = ".github/workflows/ci.yml"
TOOL_VERSIONS = ".github/tool-versions.json"
SCOPE_CLASSIFIER = "tools/classify_ci_paths.py"
# The initial split changes routing without changing the runtime inputs. Every later
# classifier edit requires the container check. Hash the initial source without this value.
LEGACY_SCOPE_SHA256 = "c2eade2cdd27bfb10da8b363f79bdc81eec069a34141380a2117fbd308f5e975"
SPLIT_SCOPE_SHA256 = "a4324a94d687d4f1939f46f426aff4ced891a82b70048e53dc610fba47797f4e"
HOST_PYTHON_WORKFLOWS = frozenset(
    {
        ".github/workflows/android-release.yml",
        ".github/workflows/codeql.yml",
        ".github/workflows/dependency-graph.yml",
        ".github/workflows/records-ci.yml",
    }
)
HOST_PYTHON_JOBS = frozenset({"quality", "tests", "package", "docs-public-safety"})
PYTHON_DOWNLOADS_SETTING = (
    "UV_PYTHON_DOWNLOADS_JSON_URL: ${{ github.workspace }}/.github/python-downloads.json"
)
JOB_HEADER = re.compile(r"(?m)(?=^  [\w-]+:\n)")
NODE_SETUP_PIN = re.compile(
    r"(?m)(^      - name: (?:Install Node\.js|Set up Node\.js)\n"
    r"(?:        if: [^\n]+\n)?        uses: actions/setup-node@[0-9a-f]{40}(?: #[^\n]*)?\n"
    r'        with:\n          node-version: ")26\.[0-9]+\.[0-9]+(?="\n)'
)
EXACT_PIN_FILES = HOST_PYTHON_WORKFLOWS | {
    CI_WORKFLOW,
    TOOL_VERSIONS,
    SCOPE_CLASSIFIER,
    ".github/workflows/release.yml",
    "tools/check_notification_workflows.py",
    "tests/unit/tools/test_check_notification_workflows.py",
}
INFRA_FILES = frozenset({"package.json", "package-lock.json", "tsconfig.json", "cdk.json"})
# Outside the Web project, these version pins and model settings feed the system dialog.
WEB_SYSTEM_INFO_FILES = frozenset(
    {
        "uv.lock",
        "package.json",
        "container-policy.json",
        "src/shittim_chest/application/generation_policy.py",
        "src/shittim_chest/adapters/openai/student_gacha.py",
    }
)
SHARED_CONTAINER_FILES = frozenset(
    {
        "tools/containers/Dockerfile",
        "tools/container_images.py",
        "tools/run_dynamodb_local.py",
        "tests/unit/tools/test_container_images.py",
        "tests/unit/tools/test_run_dynamodb_local.py",
    }
)
WEB_LAMBDA_ASSETS = (
    "apps/records-web/index.html",
    "apps/records-web/src/assets/fonts/",
    "apps/records-web/third_party/line-seed/",
    "apps/records-web/THIRD_PARTY_NOTICES.md",
)


def _normalized(path: str) -> str:
    normalized = PurePosixPath(path).as_posix()
    if normalized == "." or normalized.startswith("../") or normalized.startswith("/"):
        raise ValueError(f"changed path is outside the repository: {path}")
    return normalized.removeprefix("./")


def _path_scopes(path: str) -> set[str]:
    if path in PIPELINE_FILES or path.startswith(".github/actions/"):
        return set(SCOPES)
    if path == STUDENT_GACHA_ROSTER_PATH:
        # The quality job validates this data before its own S3-only release.
        return set()
    if path.startswith("docs/") or path in {"AGENTS.md", "README.md"}:
        return set()
    if path.startswith(ANDROID_PREFIX):
        return {"android"}
    if path in ANDROID_BUILD_TOOL_FILES:
        return {"core_tests", "android"}
    if path.startswith("services/records/"):
        return {"records_python", "records_contract"}
    if path.startswith("contracts/records/"):
        return {"records_python", "records_contract", "records_web"}
    if path.startswith(WEB_LAMBDA_ASSETS):
        return {"records_python", "records_contract", "records_web"}
    if path.startswith("apps/records-web/"):
        return {"records_web"}
    if path == "infra/check-audit.mjs":
        # Both package managers use this gate; its regression tests live in Core.
        return {"core_tests", "infra", "records_web", "records_infra"}
    if path.startswith("infra/") or path in INFRA_FILES:
        # records-infra owns only synthesis; the shared infra job owns all tests and audit.
        return {"infra", "records_infra"}
    if path in SHARED_CONTAINER_FILES:
        return {"core_tests", "runtime_container", "records_python", "records_contract"}
    if path in RUNTIME_CONTEXT_FILES or path.startswith(RUNTIME_CONTEXT_PREFIXES):
        # Records bundles and imports Core as a local Python dependency.
        return {
            "core_tests",
            "core_package",
            "runtime_container",
            "records_python",
            "records_contract",
        }
    if path in RUNTIME_VALIDATION_FILES or path.startswith(RUNTIME_VALIDATION_PREFIXES):
        return {"core_tests", "runtime_container"}
    if path in RECORDS_FILES or path.startswith(".github/workflows/records-"):
        return {
            "core_tests",
            "infra",
            "records_python",
            "records_contract",
            "records_web",
            "records_infra",
        }
    if path.startswith("tests/") or path == ".github/dependabot.yml":
        return {"core_tests"}
    if path in {
        "tools/check_docs.py",
        "tools/check_public_surface.py",
        "tools/check_tool_versions.py",
        ".github/actionlint.yaml",
        ".github/pull_request_template.md",
    } or path.startswith(".github/ISSUE_TEMPLATE/"):
        return {"core_tests"}
    # A new or unclassified input must never silently remove an existing verification.
    return set(SCOPES)


def classify_paths(
    paths: Iterable[str], *, host_pin_changes: frozenset[str] = frozenset()
) -> dict[str, bool]:
    normalized = tuple(_normalized(path) for path in paths if path.strip())
    host_scopes = set(SCOPES) - {"runtime_container"}
    scopes = (
        set().union(
            *(
                host_scopes
                if path in HOST_TOOL_FILES or path in host_pin_changes
                else _path_scopes(path)
                for path in normalized
            )
        )
        if normalized
        else set(SCOPES)
    )
    if WEB_SYSTEM_INFO_FILES.intersection(normalized):
        scopes.add("records_web")
    values = {scope: scope in scopes for scope in SCOPES}
    # Preserve the aggregate output names used by release routing and existing callers.
    values["core"] = any(values[name] for name in ("core_tests", "core_package", "infra"))
    values["records"] = any(values[name] for name in SCOPES if name.startswith("records_"))
    return values


def changed_paths(base: str, head: str) -> tuple[str, ...]:
    if COMMIT_SHA.fullmatch(base) is None or COMMIT_SHA.fullmatch(head) is None:
        raise ValueError("base and head must be full lowercase commit SHAs")
    git = shutil.which("git")
    if git is None:
        raise RuntimeError("git executable is unavailable")
    result = subprocess.run(  # noqa: S603 - fixed executable and validated commit SHAs
        [
            git,
            "diff",
            "--name-only",
            "-z",
            "--no-renames",
            f"{base}...{head}",
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    return tuple(path for path in result.stdout.split("\0") if path)


def _without_host_pins(path: str, text: str) -> object:
    """Compare workflow text with only exact host tool settings normalized."""
    if path == CI_WORKFLOW:
        header, separator, jobs = text.partition("\njobs:\n")
        if not separator:
            return text
        blocks = JOB_HEADER.split(jobs)
        for index, block in enumerate(blocks):
            job = block.partition(":\n")[0].strip()
            if job in HOST_PYTHON_JOBS:
                block = re.sub(
                    rf'(?m)^      PYTHON_VERSION: "3\.15\.[0-9]+"\n'
                    rf"      {re.escape(PYTHON_DOWNLOADS_SETTING)}\n",
                    "",
                    block,
                )
                blocks[index] = re.sub(r"(?m)^    env:\n(?=    steps:\n)", "", block)
            elif job == "cdk":
                blocks[index] = NODE_SETUP_PIN.sub(r"\g<1><node-version>", block)
        return header + separator + "".join(blocks)
    if path == ".github/workflows/release.yml":
        return NODE_SETUP_PIN.sub(r"\g<1><node-version>", text)
    if path in HOST_PYTHON_WORKFLOWS:
        text = re.sub(rf"(?m)^  {re.escape(PYTHON_DOWNLOADS_SETTING)}\n", "", text)
        if path == ".github/workflows/records-ci.yml":
            text = re.sub(
                r'(?m)^(  NODE_VERSION: ")26\.[0-9]+\.[0-9]+(?="\n)', r"\g<1><node-version>", text
            )
        return re.sub(
            r'(?m)^(  PYTHON_VERSION: "?|          python-version: ")3\.15\.[0-9]+',
            r"\g<1><python-version>",
            text,
        )
    if path == TOOL_VERSIONS:
        try:
            settings = json.loads(text)
            files = settings["sources"]["python"]["files"]
        except (KeyError, TypeError, ValueError) as _error:
            return text
        if isinstance(files, dict):
            settings["sources"]["python"]["files"] = {}
            return settings
        return text
    return re.sub(r"""(' *node-version: ")26\.[0-9]+\.[0-9]+(?="')""", r"\g<1><node-version>", text)


def _git_read(git: str, *args: str) -> str | None:
    result = subprocess.run(  # noqa: S603 - callers use validated SHAs and fixed paths
        [git, *args], capture_output=True, text=True, check=False
    )
    return result.stdout if result.returncode == 0 else None


def _only_host_pin_changes(path: str, previous: str, current: str) -> bool:
    if previous == current:
        return False
    if path == SCOPE_CLASSIFIER:
        initial_source = current.replace(
            f'SPLIT_SCOPE_SHA256 = "{SPLIT_SCOPE_SHA256}"', 'SPLIT_SCOPE_SHA256 = ""', 1
        )
        return (
            hashlib.sha256(previous.encode()).hexdigest() == LEGACY_SCOPE_SHA256
            and hashlib.sha256(initial_source.encode()).hexdigest() == SPLIT_SCOPE_SHA256
        )
    return _without_host_pins(path, previous) == _without_host_pins(path, current)


def classify_changes(base: str, head: str) -> dict[str, bool]:
    paths = changed_paths(base, head)
    possible_pin_changes = EXACT_PIN_FILES.intersection(paths)
    if not possible_pin_changes:
        return classify_paths(paths)
    git = shutil.which("git")
    if git is None:
        raise RuntimeError("git executable is unavailable")
    baseline = _git_read(git, "merge-base", base, head)
    if baseline is None or COMMIT_SHA.fullmatch(baseline.strip()) is None:
        return classify_paths(paths)
    host_pin_changes: set[str] = set()
    for path in possible_pin_changes:
        previous = _git_read(git, "show", f"{baseline.strip()}:{path}")
        current = _git_read(git, "show", f"{head}:{path}")
        if (
            previous is not None
            and current is not None
            and _only_host_pin_changes(path, previous, current)
        ):
            host_pin_changes.add(path)
    return classify_paths(paths, host_pin_changes=frozenset(host_pin_changes))


def _write_github_output(path: Path, values: dict[str, bool]) -> None:
    with path.open("a", encoding="utf-8") as output:
        for key, value in values.items():
            output.write(f"{key}={str(value).lower()}\n")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", required=True)
    parser.add_argument("--head", required=True)
    parser.add_argument("--github-output", type=Path)
    parser.add_argument("--all", action="store_true", dest="full", help="verify every scope")
    args = parser.parse_args()

    values = classify_paths(()) if args.full else classify_changes(args.base, args.head)
    if args.github_output is not None:
        _write_github_output(args.github_output, values)
    print(json.dumps(values, sort_keys=True))


if __name__ == "__main__":
    main()
