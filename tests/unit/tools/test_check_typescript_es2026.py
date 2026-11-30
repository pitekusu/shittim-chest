"""Tests for the TypeScript stable-release capability monitor."""

import json
import subprocess
from pathlib import Path

import pytest
from tools import check_typescript_es2026 as monitor


@pytest.mark.parametrize(
    ("option_code", "diagnostics", "compile_code", "expected"),
    [
        (0, "", 0, "supported"),
        (
            1,
            "error TS6046: Argument for '--target' option must be: 'es2025'.\n"
            "error TS6046: Argument for '--lib' option must be: 'es2025'.",
            0,
            "unsupported",
        ),
        (0, "", 1, None),
        (1, "error TS6046: Argument for '--module' option must be: 'commonjs'.", 0, None),
        (-9, "", 0, None),
    ],
)
def test_probe_uses_exact_npm_stable_and_types_es2026(
    monkeypatch: pytest.MonkeyPatch,
    option_code: int,
    diagnostics: str,
    compile_code: int,
    expected: str | None,
) -> None:
    commands: list[list[str]] = []

    def latest(package: str) -> str:
        assert package == "typescript"
        return "7.1.0"

    def run(command: list[str], directory: Path, timeout: int) -> subprocess.CompletedProcess[str]:
        commands.append(command)
        if command[0] == "/test/bin/npm":
            assert command[-1] == "typescript@7.1.0"
            assert "--ignore-scripts" in command
            assert "--package-lock=false" in command
            assert "--registry=https://registry.npmjs.org/" in command
            for name in ("user", "global"):
                config = directory / f"{name}.npmrc"
                assert f"--{name}config={config}" in command
                assert config.read_text() == ""
            assert f"--cache={directory / 'npm-cache'}" in command
            assert timeout == 120
            return subprocess.CompletedProcess(command, 0, "", "")
        assert command[0] == str(directory / "node_modules/.bin/tsc")
        assert command[1:5] == ["--project", "tsconfig.json", "--pretty", "false"]
        assert timeout == 30
        config = json.loads((directory / "tsconfig.json").read_text())
        options = config["compilerOptions"]
        assert options["target"] == "ES2026"
        assert options["lib"] == ["ES2026"]
        assert options["types"] == []
        assert options["noEmit"] is True
        assert "Math.sumPrecise(" in (directory / "check.ts").read_text()
        if len(commands) == 2:
            assert command[5:] == ["--target", "ES2026", "--lib", "ES2026", "--showConfig"]
            return subprocess.CompletedProcess(command, option_code, diagnostics, "")
        assert len(command) == 5
        return subprocess.CompletedProcess(command, compile_code, "", "")

    monkeypatch.setattr(monitor, "fetch_latest_npm_version", latest)
    monkeypatch.setattr(monitor.shutil, "which", lambda _: "/test/bin/npm")
    monkeypatch.setattr(monitor, "_run", run)

    if expected is None:
        with pytest.raises(RuntimeError, match="probe did not"):
            monitor.probe()
    else:
        assert monitor.probe() == (expected, "7.1.0")
    assert len(commands) == (3 if option_code == 0 else 2)


def test_child_process_does_not_inherit_github_or_npm_settings(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GH_TOKEN", "must-not-be-forwarded")
    monkeypatch.setenv("GITHUB_OUTPUT", "must-not-be-forwarded")
    monkeypatch.setenv("NPM_CONFIG_REGISTRY", "must-not-be-forwarded")
    monkeypatch.setenv("SSL_CERT_FILE", "/public-ca-bundle")

    def run(
        command: list[str], *, cwd: Path, env: dict[str, str], **kwargs: object
    ) -> subprocess.CompletedProcess[str]:
        assert cwd == tmp_path
        assert env["SSL_CERT_FILE"] == "/public-ca-bundle"
        assert not {"GH_TOKEN", "GITHUB_OUTPUT", "NPM_CONFIG_REGISTRY"} & env.keys()
        return subprocess.CompletedProcess(command, 0, "", "")

    monkeypatch.setattr(monitor.subprocess, "run", run)
    assert monitor._run(["npm"], tmp_path, 30).returncode == 0


def _config(path: Path, target: str, *libraries: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"compilerOptions": {"target": target, "lib": libraries}}))


def test_report_names_only_projects_with_a_lower_target_or_base_lib(tmp_path: Path) -> None:
    _config(tmp_path / "tsconfig.json", "es2026", "ES2026")
    _config(tmp_path / "apps/records-web/tsconfig.json", "ES2026", "ES2025")
    issue = tmp_path / "issue.md"
    issue.write_text("<!-- release-tool-versions -->\n")

    assert monitor.report("supported", "7.1.0", issue, tmp_path) == 1
    text = issue.read_text()
    assert text.startswith("<!-- release-tool-versions -->\n")
    assert "TypeScript 7.1.0" in text
    assert "移行候補は Records Web です。" in text


@pytest.mark.parametrize(
    ("state", "version", "status"),
    [
        ("supported", "7.1.0", 0),
        ("unsupported", "7.0.2", 0),
        ("supported", "7.1.0-beta", 2),
        ("supported", "7.1.0\nmalformed=data", 2),
        ("", "", 2),
    ],
)
def test_report_leaves_existing_issue_body_for_ready_projects_or_no_verified_support(
    tmp_path: Path, state: str, version: str, status: int
) -> None:
    _config(tmp_path / "tsconfig.json", "ES2026", "ES2027")
    _config(
        tmp_path / "apps/records-web/tsconfig.json", "ESNext", "DOM", "ESNext.Collection", "ESNext"
    )
    issue = tmp_path / "issue.md"
    issue.write_text("existing tool audit\n")

    assert monitor.report(state, version, issue, tmp_path) == status
    assert issue.read_text() == "existing tool audit\n"
