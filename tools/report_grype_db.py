#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Print the database and DHI provider timestamps from a Grype image report."""

from __future__ import annotations

import argparse
import json
from contextlib import suppress
from datetime import UTC, datetime
from pathlib import Path


def _timestamp(report: object, *path: str) -> str:
    value = report
    for field in path:
        if not isinstance(value, dict):
            return "Unavailable"
        value = value.get(field)
    if isinstance(value, str):
        with suppress(OverflowError, ValueError):
            timestamp = datetime.fromisoformat(value)
            if timestamp.tzinfo is not None:
                utc = timestamp.astimezone(UTC).isoformat().replace("+00:00", "Z")
                return f"`{utc}`"
    return "Unavailable"


def summary(report: object) -> str:
    """Render the report's database build and provider capture times in UTC."""
    built = _timestamp(report, "descriptor", "db", "status", "built")
    captured = _timestamp(report, "descriptor", "db", "providers", "dhi", "captured")
    return (
        "### Grype image scan database\n\n"
        f"- Grype database built: {built}\n"
        f"- DHI provider data captured: {captured}\n"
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
