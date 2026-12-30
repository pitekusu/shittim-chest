# SPDX-License-Identifier: MIT
from datetime import date
from pathlib import Path

import pytest
from tools.check_pillow_audit import check

TODAY = date(2026, 12, 29)
FINDING = {"id": "CVE-2026-137940", "aliases": ["GHSA-rr9w-vmjp-9cg9"], "fix_versions": []}
PILLOW = {"name": "pillow", "version": "13.0.0", "vulns": [FINDING]}
REPORT = {"dependencies": [{"name": "a", "version": "1", "vulns": []}, PILLOW], "fixes": []}


@pytest.fixture
def root(tmp_path: Path) -> Path:
    for folder in ("src", "services/records/src"):
        (tmp_path / folder).mkdir(parents=True)
        (tmp_path / folder / "images.py").write_text("from PIL import Image, ImageDraw\n")
    return tmp_path


def test_acceptance_expires_at_midnight_utc(root: Path) -> None:
    with pytest.raises(ValueError, match="validity period"):
        check(REPORT, status=1, today=date(2026, 12, 28), root=root)
    check(REPORT, status=1, today=TODAY, root=root)
    check(REPORT, status=1, today=date(2027, 1, 4), root=root)
    with pytest.raises(ValueError, match="validity period"):
        check(REPORT, status=1, today=date(2027, 1, 5), root=root)


@pytest.mark.parametrize(
    "dependencies",
    [
        [],
        [PILLOW, {"name": "skipped", "skip_reason": "lookup failed"}],
        [PILLOW, PILLOW],
        [PILLOW | {"name": "other"}],
        [PILLOW | {"version": "12.0.0"}],
        [PILLOW | {"vulns": [FINDING | {"fix_versions": ["13.1.0"]}]}],
        [PILLOW | {"vulns": [FINDING, {"id": "other"}]}],
        [PILLOW, {"name": "other", "version": "1", "vulns": [{"id": "other"}]}],
    ],
)
def test_only_the_one_unfixed_finding_is_accepted(root: Path, dependencies: object) -> None:
    with pytest.raises(ValueError):
        check({"dependencies": dependencies, "fixes": []}, status=1, today=TODAY, root=root)


def test_execution_errors_cannot_use_the_exception(root: Path) -> None:
    with pytest.raises(ValueError, match="Unexpected"):
        check(REPORT, status=2, today=TODAY, root=root)
    with pytest.raises(ValueError, match="Missing"):
        check({"fixes": []}, status=1, today=TODAY, root=root)


@pytest.mark.parametrize("folder", ["src", "services/records/src"])
def test_new_imagemath_dependency_requires_reassessment(root: Path, folder: str) -> None:
    (root / folder / "images.py").write_text("from PIL import ImageMath\n")
    with pytest.raises(ValueError, match="ImageMath"):
        check(REPORT, status=1, today=TODAY, root=root)
