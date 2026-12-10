"""CI path classification regression tests."""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path
from subprocess import CompletedProcess

import pytest
import tools.classify_ci_paths as classifier
from tools.classify_ci_paths import changed_paths, classify_paths


@pytest.mark.parametrize(
    "path",
    (
        "Dockerfile",
        ".dockerignore",
        "pyproject.toml",
        "uv.lock",
        "src/shittim_chest/application/service.py",
        "tools/check_container_policy.py",
        "tools/derive_dhi_vex.py",
        "tools/fetch_dhi_attestations.py",
        "tools/install_dhi_verification_tools.sh",
        "tests/unit/tools/test_derive_dhi_vex.py",
        "tests/unit/tools/test_fetch_dhi_attestations.py",
        "tools/containers/Dockerfile",
        "tools/container_images.py",
        "security/container-risk-acceptance.json",
        "security/container-risk-acceptance.schema.json",
        ".github/tool-versions.json",
        ".github/workflows/ci.yml",
    ),
)
def test_runtime_image_or_validation_changes_require_container_gates(path: str) -> None:
    assert classify_paths((path,))["runtime_container"] is True


@pytest.mark.parametrize(
    "path",
    (
        "apps/records-web/src/styles/home.module.css",
        "services/records/src/shittim_records/contracts.py",
        "contracts/records/v1/openapi.json",
        ".github/workflows/records-ci.yml",
        ".github/workflows/records-release.yml",
        "tools/build_records_web_artifact.py",
        "tools/containers/Dockerfile",
        "tools/container_images.py",
        "tools/run_dynamodb_local.py",
        "tests/unit/tools/test_build_records_web_artifact.py",
        "infra/lib/release-identity-stack.ts",
        "infra/test/release-identity-stack.test.ts",
    ),
)
def test_records_changes_require_records_ci(path: str) -> None:
    assert classify_paths((path,))["records"] is True


@pytest.mark.parametrize(
    ("paths", "expected"),
    (
        (("apps/records-web/src/styles/home.module.css",), {"records_web"}),
        (
            ("apps/records-web/index.html",),
            {"records_python", "records_contract", "records_web"},
        ),
        (
            ("services/records/src/shittim_records/rankings.py",),
            {"records_python", "records_contract"},
        ),
        (("services/records/uv.lock",), {"records_python", "records_contract"}),
        (
            ("contracts/records/v1/openapi.json",),
            {"records_python", "records_contract", "records_web"},
        ),
        (("infra/lib/records-application-stack.ts",), {"infra", "records_infra"}),
        (("package.json",), {"infra", "records_infra", "records_web"}),
        (("package-lock.json",), {"infra", "records_infra"}),
        (
            ("infra/check-audit.mjs",),
            {"core_tests", "infra", "records_web", "records_infra"},
        ),
        (("apps/records-web/npm-audit-exceptions.json",), {"records_web"}),
        (("docs/11_Discord詳細設計.md",), set()),
        (("README.md",), set()),
        (("data/student-gacha/blue_archive_characters_with_npcs.json",), set()),
        (("data/student-gacha/unclassified.json",), set(classifier.SCOPES)),
        (("docs/24_シッテムの箱 議事録設計.md",), set()),
        (
            ("apps/records-android/app/build.gradle.kts", "docs/29_Androidアプリ設計.md"),
            {"android"},
        ),
        (
            ("apps/records-android/app/build.gradle.kts", ".github/dependabot.yml"),
            {"android", "core_tests"},
        ),
        (("tools/run_android_build.py",), {"android", "core_tests"}),
        (("tools/android_build.init.gradle.kts",), {"android", "core_tests"}),
        (("tests/unit/tools/test_run_android_build.py",), {"android", "core_tests"}),
        (
            ("apps/records-android/app/build.gradle.kts", "services/records/main.py"),
            {"android", "records_python", "records_contract"},
        ),
        (("tests/unit/application/test_service.py",), {"core_tests"}),
        (
            ("apps/records-web/src/assets/fonts/font.woff2",),
            {"records_python", "records_contract", "records_web"},
        ),
    ),
)
def test_scopes_follow_changed_inputs(paths: tuple[str, ...], expected: set[str]) -> None:
    result = classify_paths(paths)
    assert {name for name in classifier.SCOPES if result[name]} == expected
    assert result["core"] is bool(expected & {"core_tests", "core_package", "infra"})
    assert result["records"] is any(name.startswith("records_") for name in expected)


@pytest.mark.parametrize(
    "path",
    (
        "src/shittim_chest/adapters/dynamodb/codec.py",
        "pyproject.toml",
        "uv.lock",
        "PACKAGE_DESCRIPTION.md",
        "src/shittim_chest/application/generation_policy.py",
        "src/shittim_chest/adapters/openai/student_gacha.py",
    ),
)
def test_core_package_inputs_also_verify_the_records_consumer(path: str) -> None:
    result = classify_paths((path,))
    for scope in (
        "core_tests",
        "core_package",
        "runtime_container",
        "records_python",
        "records_contract",
    ):
        assert result[scope] is True
    assert result["records_web"] is (
        path
        in {
            "uv.lock",
            "src/shittim_chest/application/generation_policy.py",
            "src/shittim_chest/adapters/openai/student_gacha.py",
        }
    )


@pytest.mark.parametrize(
    "paths",
    (
        (),
        ("unknown.txt",),
        ("tools/unclassified_android_tool.py",),
        ("tools/android_release.py",),
        (".github/workflows/ci.yml",),
        ("tools/check_ci_scope.py",),
        ("tools/classify_ci_paths.py",),
    ),
)
def test_empty_unknown_and_pipeline_changes_require_all_scopes(paths: tuple[str, ...]) -> None:
    assert all(classify_paths(paths).values())


@pytest.mark.parametrize("path", sorted(classifier.HOST_TOOL_FILES))
def test_host_tool_inputs_require_non_container_gates(path: str) -> None:
    scopes = classify_paths((path,))
    assert not scopes.pop("runtime_container")
    assert all(scopes.values())


CI_BEFORE = """\
env:
  PYTHON_VERSION: "3.15.2"
jobs:
  quality:
    steps:
      - run: uv run ruff check .
  security:
    steps:
      - run: uv export --format cyclonedx1.5
  container-arm64:
    steps:
      - run: docker buildx build --platform linux/arm64 .
  grype:
    steps:
      - run: grype sbom:production.spdx.json
"""
CI_HOST_PYTHON = CI_BEFORE.replace(
    "  quality:\n",
    "  quality:\n"
    "    env:\n"
    '      PYTHON_VERSION: "3.15.3"\n'
    f"      {classifier.PYTHON_DOWNLOADS_SETTING}\n",
)


@pytest.mark.parametrize(
    ("workflow", "other_path", "runtime_required"),
    (
        (CI_HOST_PYTHON, ".node-version", False),
        (CI_HOST_PYTHON, "Dockerfile", True),
        (CI_HOST_PYTHON, "uv.lock", True),
        (CI_HOST_PYTHON, "tools/fetch_dhi_attestations.py", True),
        (CI_HOST_PYTHON, ".github/actions/configure-tls/action.yml", True),
        (CI_HOST_PYTHON, "unknown.txt", True),
        (
            CI_HOST_PYTHON.replace('  PYTHON_VERSION: "3.15.2"', '  PYTHON_VERSION: "3.15.3"'),
            "",
            True,
        ),
        (CI_HOST_PYTHON.replace("uv export", "uv export --all-groups"), "", True),
        (CI_HOST_PYTHON.replace("docker buildx", "docker --debug buildx"), "", True),
        (CI_HOST_PYTHON.replace("grype sbom:", "grype --only-fixed sbom:"), "", True),
        (None, "", True),
    ),
)
def test_runtime_scope_requires_proof_of_an_independent_diff(
    monkeypatch: pytest.MonkeyPatch,
    workflow: str | None,
    other_path: str,
    runtime_required: bool,
) -> None:
    base, head, merge_base = "a" * 40, "b" * 40, "c" * 40
    workflow_path = classifier.CI_WORKFLOW
    paths = (workflow_path, other_path) if other_path else (workflow_path,)
    monkeypatch.setattr(classifier, "changed_paths", lambda *_: paths)
    monkeypatch.setattr(classifier.shutil, "which", lambda _: "/usr/bin/git")

    def read_git(_: str, *args: str) -> str | None:
        return {
            ("merge-base", base, head): f"{merge_base}\n",
            ("show", f"{merge_base}:{workflow_path}"): CI_BEFORE,
            ("show", f"{head}:{workflow_path}"): workflow,
        }[args]

    monkeypatch.setattr(classifier, "_git_read", read_git)
    scopes = classifier.classify_changes(base, head)
    assert scopes.pop("runtime_container") is runtime_required
    assert all(scopes.values())


def test_release_workflow_can_only_change_its_node_setup_pin() -> None:
    release = ".github/workflows/release.yml"
    original = f"""\
env:
  PYTHON_VERSION: 3.15.2
jobs:
  plan:
    steps:
      - name: Install Node.js
        uses: actions/setup-node@{"a" * 40} # v7
        with:
          node-version: "26.14.0"
"""
    updated = original.replace("26.14.0", "26.15.0")
    expected = classifier._without_host_pins(release, original)
    assert classifier._without_host_pins(release, updated) == expected
    assert classifier._without_host_pins(release, updated.replace("3.15.2", "3.15.3")) != expected


def test_container_tools_are_preserved_when_comparing_host_pin_sources() -> None:
    config = {
        "tools": {"grype": {"archive_sha256": "a" * 64}},
        "sources": {"python": {"files": {".python-version": r"^([0-9.]+)"}}},
    }
    path = classifier.TOOL_VERSIONS
    expected = classifier._without_host_pins(path, json.dumps(config))
    config["sources"]["python"]["files"]["ci.yml"] = r"PYTHON_VERSION: ([0-9.]+)"
    assert classifier._without_host_pins(path, json.dumps(config)) == expected
    config["tools"]["grype"]["archive_sha256"] = "b" * 64
    assert classifier._without_host_pins(path, json.dumps(config)) != expected


def test_records_ci_pin_comparison_preserves_shared_tls_environment() -> None:
    path = ".github/workflows/records-ci.yml"
    original = """\
env:
  NODE_VERSION: "26.14.0"
  PYTHON_VERSION: "3.15.2"
  SSL_CERT_DIR: /etc/ssl/certs
"""
    updated = (
        original.replace("26.14.0", "26.15.0").replace("3.15.2", "3.15.3")
        + f"  {classifier.PYTHON_DOWNLOADS_SETTING}\n"
    )
    expected = classifier._without_host_pins(path, original)
    assert classifier._without_host_pins(path, updated) == expected
    assert classifier._without_host_pins(path, updated.replace("/etc/ssl/certs", "")) != expected


def test_classifier_transition_matches_only_the_reviewed_sources(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    before = "original routing rules\n"
    after = 'same runtime routing rules\nSPLIT_SCOPE_SHA256 = ""\n'
    digest = hashlib.sha256(after.encode()).hexdigest()
    after = after.replace('""', f'"{digest}"')
    monkeypatch.setattr(
        classifier, "LEGACY_SCOPE_SHA256", hashlib.sha256(before.encode()).hexdigest()
    )
    monkeypatch.setattr(classifier, "SPLIT_SCOPE_SHA256", digest)
    path = classifier.SCOPE_CLASSIFIER
    assert classifier._only_host_pin_changes(path, before, after)
    assert not classifier._only_host_pin_changes(path, before, after + "extra condition\n")
    assert not classifier._only_host_pin_changes(path, before + "extra condition\n", after)


def test_mixed_change_uses_the_union_without_losing_shared_dependencies() -> None:
    paths = (
        "services/records/uv.lock",
        "infra/lib/runtime-stack.ts",
        "apps/records-android/app/build.gradle.kts",
    )
    combined = classify_paths(paths)
    individual = [classify_paths((path,)) for path in paths]
    assert all(combined[scope] == any(result[scope] for result in individual) for scope in combined)


def test_repository_escape_is_rejected() -> None:
    with pytest.raises(ValueError, match="outside the repository"):
        classify_paths(("../private",))


def test_changed_paths_uses_nul_delimiters_for_japanese_and_deleted_paths(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def fake_run(command: list[str], **_: object) -> CompletedProcess[str]:
        assert "-z" in command
        assert "--no-renames" in command
        assert not any(argument.startswith("--diff-filter") for argument in command)
        return CompletedProcess(
            command,
            0,
            stdout="docs/24_シッテムの箱 議事録設計.md\0apps/records-web/removed.css\0",
            stderr="",
        )

    monkeypatch.setattr(classifier.shutil, "which", lambda _: "/usr/bin/git")
    monkeypatch.setattr(classifier.subprocess, "run", fake_run)

    assert changed_paths("a" * 40, "b" * 40) == (
        "docs/24_シッテムの箱 議事録設計.md",
        "apps/records-web/removed.css",
    )


def test_manual_full_verification_ignores_a_narrow_diff(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], tmp_path: Path
) -> None:
    monkeypatch.setattr(classifier, "changed_paths", lambda *_: ("docs/README.md",))
    output = tmp_path / "output"
    monkeypatch.setattr(
        sys,
        "argv",
        [
            "classifier",
            "--base",
            "a" * 40,
            "--head",
            "b" * 40,
            "--all",
            "--github-output",
            str(output),
        ],
    )
    classifier.main()
    assert all(json.loads(capsys.readouterr().out).values())
    assert all(line.endswith("=true") for line in output.read_text().splitlines())


def test_rename_between_scopes_requires_both_deleted_and_added_inputs() -> None:
    # git diff --no-renames reports a rename as a deletion and an addition.
    result = classify_paths(("services/records/old.py", "apps/records-web/new.ts"))
    assert {name for name in classifier.SCOPES if result[name]} == {
        "records_python",
        "records_contract",
        "records_web",
    }


def test_records_roots_are_not_reincluded_in_the_runtime_docker_context() -> None:
    repository_root = Path(__file__).resolve().parents[3]
    negated_rules = {
        rule
        for rule in (repository_root / ".dockerignore").read_text(encoding="utf-8").splitlines()
        if rule.startswith("!")
    }

    assert negated_rules == {
        "!LICENSE",
        "!PACKAGE_DESCRIPTION.md",
        "!pyproject.toml",
        "!uv.lock",
        "!tools/",
        "!tools/canonicalize_wheel_records.py",
        "!tools/install_runtime_ca.py",
        "!tools/transfer_tree_deterministically.py",
        "!src/",
        "!src/**",
        "!tests/",
        "!tests/__init__.py",
        "!tests/fixtures/",
        "!tests/fixtures/container_process.py",
    }
