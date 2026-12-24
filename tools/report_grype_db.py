#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Summarize the raw Grype image scan for CI and Core Release."""

from __future__ import annotations

import argparse
import json
import re
from collections import Counter
from contextlib import suppress
from datetime import UTC, datetime
from pathlib import Path

# Bound both rows and cells to stay below GitHub's 1 MiB step summary limit.
MAX_ROWS = 1000
SAFE_FIELD = re.compile(r"[A-Za-z0-9][A-Za-z0-9._+~:/-]{0,127}")


def _field(value: object, *path: str) -> object:
    for field in path:
        if not isinstance(value, dict):
            return None
        value = value.get(field)
    return value


def _timestamp(report: object, *path: str) -> str:
    value = _field(report, *path)
    if isinstance(value, str):
        with suppress(OverflowError, ValueError):
            timestamp = datetime.fromisoformat(value)
            if timestamp.tzinfo is not None:
                utc = timestamp.astimezone(UTC).isoformat().replace("+00:00", "Z")
                return f"`{utc}`"
    return "Unavailable"


def _cell(record: object, field: str) -> str:
    # The same Markdown goes to the job summary and the runner's command log.
    value = _field(record, field)
    if isinstance(value, str) and SAFE_FIELD.fullmatch(value):
        return f"`{value}`"
    return "Unavailable"


def _findings(report: object) -> str:
    matches = _field(report, "matches")
    heading = "\n### Grype image findings before VEX\n\n"
    if not isinstance(matches, list):
        return heading + "Unavailable\n"
    if not matches:
        return heading + "No matches.\n"

    cpus: Counter[str] = Counter()
    rows = []
    for match in matches:
        artifact = _field(match, "artifact")
        cpu = _cell(artifact, "architecture")
        cpus[cpu] += 1
        if len(rows) >= MAX_ROWS:
            continue
        vulnerability = _field(match, "vulnerability")
        rows.append(
            f"| {_cell(vulnerability, 'id')} | {_cell(vulnerability, 'severity')} "
            f"| {_cell(artifact, 'name')} | {_cell(artifact, 'version')} | {cpu} |"
        )
    counts = ", ".join(f"{cpu} ({count})" for cpu, count in cpus.most_common(MAX_ROWS))
    if len(cpus) > MAX_ROWS:
        counts += f", {len(cpus) - MAX_ROWS} more CPU values"
    table = "\n".join(rows)
    details = "Package and vulnerability details"
    if len(matches) > MAX_ROWS:
        details += f" (first {MAX_ROWS} of {len(matches)} matches)"
    return (
        f"{heading}**Matches by package CPU**  {counts}\n\n"
        f"<details><summary>{details}</summary>\n\n"
        "| Vulnerability | Severity | Package | Installed | Package CPU |\n"
        "| --- | --- | --- | --- | --- |\n"
        f"{table}\n\n</details>\n"
    )


def summary(report: object) -> str:
    """Render UTC database timestamps and the package CPU recorded for each match."""
    built = _timestamp(report, "descriptor", "db", "status", "built")
    captured = _timestamp(report, "descriptor", "db", "providers", "dhi", "captured")
    return (
        "### Grype image scan database\n\n"
        f"- Grype database built: {built}\n"
        f"- DHI provider data captured: {captured}\n"
        f"{_findings(report)}"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image_report", type=Path)
    args = parser.parse_args()
    report = None
    with suppress(OSError, ValueError):
        report = json.loads(args.image_report.read_bytes())
    print(summary(report), end="")


if __name__ == "__main__":
    main()
