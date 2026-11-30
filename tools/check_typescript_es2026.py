#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Check whether the stable TypeScript compiler can type-check ES2026."""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Sequence
from pathlib import Path

from tools.check_tool_versions import VERSION_PATTERN, fetch_latest_npm_version

PROJECTS = (("CDK", "tsconfig.json"), ("Records Web", "apps/records-web/tsconfig.json"))
EDITION_PATTERN = re.compile(r"es([0-9]{4}|[356])", re.IGNORECASE)
UNSUPPORTED_OPTION = re.compile(r"error TS6046: Argument for '--(?:target|lib)' option must be: .+")
CHILD_ENVIRONMENT = ("PATH", "SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_OPTIONS", "NODE_EXTRA_CA_CERTS")


def _run(command: list[str], directory: Path, timeout: int) -> subprocess.CompletedProcess[str]:
    return subprocess.run(  # noqa: S603 - fixed local executables and validated package version
        command,
        cwd=directory,
        env={key: os.environ[key] for key in CHILD_ENVIRONMENT if key in os.environ},
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
        check=False,
    )


def probe() -> tuple[str, str]:
    version = fetch_latest_npm_version("typescript")
    npm = shutil.which("npm")
    if npm is None:
        raise RuntimeError("npm is unavailable")

    with tempfile.TemporaryDirectory(prefix="typescript-es2026-") as temporary:
        directory = Path(temporary)
        user_config = directory / "user.npmrc"
        global_config = directory / "global.npmrc"
        user_config.touch()
        global_config.touch()
        installed = _run(
            [
                npm,
                "install",
                "--ignore-scripts",
                "--no-audit",
                "--no-fund",
                "--no-save",
                "--package-lock=false",
                "--registry=https://registry.npmjs.org/",
                f"--userconfig={user_config}",
                f"--globalconfig={global_config}",
                f"--cache={directory / 'npm-cache'}",
                f"typescript@{version}",
            ],
            directory,
            120,
        )
        if installed.returncode != 0:
            raise RuntimeError("could not install the stable TypeScript package")

        (directory / "tsconfig.json").write_text(
            json.dumps(
                {
                    "compilerOptions": {
                        "target": "ES2026",
                        "lib": ["ES2026"],
                        "strict": True,
                        "noEmit": True,
                        "types": [],
                    },
                    "files": ["check.ts"],
                }
            ),
            encoding="utf-8",
        )
        (directory / "check.ts").write_text(
            "const sum: number = Math.sumPrecise([0.1, 0.2]);\n", encoding="utf-8"
        )
        compiler = [
            str(directory / "node_modules/.bin/tsc"),
            "--project",
            "tsconfig.json",
            "--pretty",
            "false",
        ]
        # Explicit flags make the CLI report unsupported editions before checking library types.
        options = _run(
            [*compiler, "--target", "ES2026", "--lib", "ES2026", "--showConfig"],
            directory,
            30,
        )
        if options.returncode != 0:
            diagnostics = [
                line for line in f"{options.stdout}\n{options.stderr}".splitlines() if line.strip()
            ]
            if (
                options.returncode > 0
                and diagnostics
                and all(UNSUPPORTED_OPTION.search(line) for line in diagnostics)
            ):
                return "unsupported", version
            raise RuntimeError("the stable TypeScript probe did not validate the compiler options")
        if _run(compiler, directory, 30).returncode != 0:
            raise RuntimeError("the stable TypeScript probe did not type-check the ES2026 source")
        return "supported", version


def _includes_es2026(edition: object) -> bool | None:
    """Return None for entries that do not name an ECMAScript base edition."""
    if not isinstance(edition, str):
        return None
    if edition.lower() == "esnext":
        return True
    match = EDITION_PATTERN.fullmatch(edition)
    return int(match[1]) >= 2026 if match is not None else None


def _needs_es2026(config: Path) -> bool:
    document = json.loads(config.read_text(encoding="utf-8"))
    options = document.get("compilerOptions") if isinstance(document, dict) else None
    libraries = options.get("lib") if isinstance(options, dict) else None
    if not isinstance(options, dict) or not isinstance(libraries, list):
        raise ValueError("TypeScript configuration has no explicit target and base lib")
    target_is_current = _includes_es2026(options.get("target"))
    base_libraries = [_includes_es2026(library) for library in libraries]
    if target_is_current is None or all(library is None for library in base_libraries):
        raise ValueError("TypeScript configuration has no explicit target and base lib")
    return not (target_is_current and any(base_libraries))


def report(state: str, version: str, issue_report: Path, root: Path) -> int:
    if not VERSION_PATTERN.fullmatch(version) or state not in {"supported", "unsupported"}:
        print("TypeScript ES2026 は未確認です。安定版の取得・型検査結果を確認してください。")
        return 2
    if state == "unsupported":
        print(f"安定版の TypeScript {version} の `target` / `lib` に `ES2026` を併用できません。")
        return 0

    pending = ", ".join(label for label, path in PROJECTS if _needs_es2026(root / path))
    if not pending:
        print(f"安定版の TypeScript {version} で ES2026 を確認しました。対象の設定は対応済みです。")
        return 0

    section = (
        f"\n## TypeScript {version} の ES2026 対応\n\n"
        f"[npm の安定版](https://www.npmjs.com/package/typescript/v/{version})で "
        "`target` と `lib` に `ES2026` を指定し、`Math.sumPrecise` の型検査が通りました。\n"
        f"移行候補は {pending} です。コンパイラを更新する際に既存の試験と、"
        "使用する API の Node.js・ブラウザー対応を確認してください。\n"
    )
    with issue_report.open("a", encoding="utf-8") as output:
        output.write(section)
    print(section)
    return 1


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    modes.add_parser("probe", help="Write the stable compiler result as workflow outputs")
    report_parser = modes.add_parser("report", help="Add an actionable result to the issue report")
    report_parser.add_argument("--state", required=True)
    report_parser.add_argument("--version", required=True)
    report_parser.add_argument("--issue-report", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        if args.mode == "probe":
            state, version = probe()
            print(f"state={state}\nversion={version}")
            return 0
        return report(args.state, args.version, args.issue_report, Path.cwd())
    except (OSError, RuntimeError, ValueError, subprocess.TimeoutExpired) as error:
        print(f"TypeScript ES2026 は未確認です。{error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
