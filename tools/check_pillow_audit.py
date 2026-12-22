# SPDX-License-Identifier: MIT
"""Check the single temporary Pillow acceptance after a nonzero pip-audit exit."""

import json
import sys
from datetime import UTC, date, datetime
from pathlib import Path

EXPIRES = date(2026, 12, 29)
# Match the entire finding, including an empty list of available fixes.
PILLOW = {
    "name": "pillow",
    "version": "13.0.0",
    "vulns": [{"id": "CVE-2026-137940", "aliases": ["GHSA-rr9w-vmjp-9cg9"], "fix_versions": []}],
}


def check(report: object, *, status: int, today: date, root: Path) -> None:
    if status != 1 or not isinstance(report, dict) or report.get("fixes") != []:
        raise ValueError("Unexpected pip-audit result")
    dependencies = report.get("dependencies")
    if not isinstance(dependencies, list):
        raise ValueError("Missing pip-audit dependencies")
    findings = []
    seen: set[str] = set()
    for dep in dependencies:
        if not isinstance(dep, dict) or dep.keys() != {"name", "version", "vulns"}:
            raise ValueError("Skipped or malformed pip-audit dependency")
        name, version = dep["name"], dep["version"]
        if not isinstance(name, str) or not name or name in seen:
            raise ValueError("Missing or duplicate dependency name")
        seen.add(name)
        if not isinstance(version, str) or not version:
            raise ValueError("Missing dependency version")
        if dep["vulns"] != []:
            findings.append(dep)
    if findings != [PILLOW]:
        raise ValueError(f"Unaccepted pip-audit findings: {findings!r}")
    if not date(2026, 12, 22) <= today < EXPIRES:
        raise ValueError("Pillow CVE-2026-137940 acceptance is outside its validity period")
    # Both projects rely on the absence of the affected operators. Reassess any new use.
    for directory in (root / "src", root / "services/records/src"):
        if not directory.is_dir():
            raise ValueError("Missing application source directory")
        for path in directory.rglob("*.py"):
            source = path.read_bytes()
            if b"ImageMath" in source or b"_imagingmath" in source:
                raise ValueError(f"Review Pillow ImageMath usage in {path.relative_to(root)}")


if __name__ == "__main__":
    try:
        check(
            json.load(sys.stdin),
            status=int(sys.argv[1]),
            today=datetime.now(UTC).date(),
            root=Path(__file__).resolve().parents[1],
        )
    except ValueError as exc:
        sys.exit(str(exc))
    print(f"::warning::pillow 13.0.0 CVE-2026-137940 accepted until {EXPIRES} 00:00 UTC")
