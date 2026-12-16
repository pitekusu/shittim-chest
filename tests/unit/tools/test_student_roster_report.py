# SPDX-License-Identifier: MIT
"""Test the public student roster summary using synthetic entries."""

import os
import subprocess
from pathlib import Path

import pytest
from tools import update_student_gacha_roster as roster
from tools.student_roster_report import roster_report


def _student(name: str, school: str, rarity: int) -> roster.StudentRow:
    return {"name": name, "school": school, "rarity": rarity}


_BASE = [_student(f"生徒{i}", "共通校", i) for i in range(5)]


def test_roster_report_ignores_row_order() -> None:
    summary = roster_report(roster._serialize(_BASE), roster._serialize(_BASE[::-1]))
    assert "更新前 5件 → 更新後 5件" in summary
    assert "変更なし" in summary
    assert "生徒名" not in summary


def test_roster_report_lists_each_change_with_both_sides() -> None:
    before = [*_BASE, _student("転校生", "東校", 0), _student("旧生徒", "西校", 1)]
    after = [
        *_BASE,
        _student("転校生", "北校", 3),
        _student("新生徒", "南校", 2),
        _student("A&B", "www.example.org", 0),
    ]
    summary = roster_report(roster._serialize(before), roster._serialize(after))
    assert "更新前 7件 → 更新後 8件" in summary
    assert "追加2件、削除1件、変更1件" in summary
    assert "| 追加 | `新生徒` | — | `南校` ★2 |" in summary
    assert "| 追加 | `A&B` | — | `www.example.org` ★0 |" in summary
    assert "| 削除 | `旧生徒` | `西校` ★1 | — |" in summary
    assert "| 変更 | `転校生` | `東校` ★0 | `北校` ★3 |" in summary
    assert "共通校" not in summary


def test_secret_rows_are_hidden_even_when_rarity_changes() -> None:
    before = [
        *_BASE,
        _student("秘密甲", "秘密校", 4),
        _student("秘密乙", "秘密校", 4),
        _student("秘密丙", "別校", 3),
    ]
    after = [
        *_BASE,
        _student("秘密乙", "別校", 3),
        _student("秘密丙", "秘密校", 4),
        _student("秘密丁", "秘密校", 4),
    ]
    summary = roster_report(roster._serialize(before), roster._serialize(after))
    assert "追加1件、削除1件、変更2件" in summary
    assert "★4を含む4件の詳細は非公開です。" in summary
    assert "秘密" not in summary
    assert "別校" not in summary
    assert "生徒名" not in summary


@pytest.mark.parametrize("unsafe", ["@team", "A\n## B", "<b>生徒</b>", "A|B", "`自動リンク`"])
def test_roster_report_rejects_unsafe_wiki_text(unsafe: str) -> None:
    original = roster._serialize(_BASE)
    with pytest.raises(ValueError, match="使用できない名前または所属"):
        roster_report(original, roster._serialize([*_BASE, _student("生徒", unsafe, 1)]))


_PUBLISH = Path(__file__).resolve().parents[3] / "tools/publish_student_gacha_roster.sh"
_STUB = r"""
git() { cat "$roster_path"; }
gh() { echo "$GITHUB_SHA"; }
metadata() {
  jq -n --arg sha "$GITHUB_SHA" --arg sum "$checksum" --argjson size "$size" '
    {VersionId:"after", ETag:"\"new\"", ChecksumSHA256:$sum, ChecksumType:"FULL_OBJECT",
     ContentLength:$size, ContentType:"application/json", CacheControl:"private, no-store",
     ServerSideEncryption:"AES256", Metadata:{"source-commit":$sha}}'
}
aws() {
  case "$2" in
    get-bucket-versioning) echo Enabled ;;
    head-object)
      if [[ -f written || "$SCENARIO" == current ]]; then
        metadata
      elif [[ "$SCENARIO" == initial ]]; then
        echo '(404) when calling the HeadObject operation' >&2
        return 1
      else
        echo '{"VersionId":"before","ETag":"\"old\""}'
      fi ;;
    get-object)
      if [[ "$*" == *--version-id=before* && ! -f written ]]; then
        cp before.json "${!#}"
        if [[ "$SCENARIO" == wrong-version ]]; then
          echo '{"VersionId":"another","ETag":"\"old\""}'
        else
          echo '{"VersionId":"before","ETag":"\"old\""}'
        fi
      elif [[ "$*" == *--version-id=after* ]]; then
        cp "$roster_path" "${!#}"
        if [[ "$SCENARIO" == corrupt ]]; then echo invalid > "${!#}"; fi
        metadata
      else return 2; fi ;;
    put-object)
      [[ ! -s "$GITHUB_STEP_SUMMARY" ]] || exit 2
      echo "$*" >> written
      if [[ "$SCENARIO" == reconciled ]]; then return 1; fi
      metadata ;;
    *) return 2 ;;
  esac
}
source "$1"
"""


@pytest.mark.parametrize(
    ("scenario", "expected"),
    [
        ("published", "追加1件、削除0件、変更0件"),
        ("reconciled", "Student Gacha roster: reconciled"),
        ("current", "変更なし"),
        ("initial", "初回配信"),
        ("legacy", "比較できません"),
        ("wrong-version", None),
        ("invalid-candidate", None),
        ("corrupt", None),
    ],
)
def test_publish_reports_only_verified_changes(
    tmp_path: Path, scenario: str, expected: str | None
) -> None:
    candidate = tmp_path / roster.ROSTER_PATH.relative_to(_PUBLISH.parents[1])
    candidate.parent.mkdir(parents=True)
    candidate.write_bytes(roster._serialize([*_BASE, _student("追加生徒", "北校", 3)]))
    if scenario == "invalid-candidate":
        candidate.write_bytes(b"[]")
    baseline = b'{"legacy":true}' if scenario == "legacy" else roster._serialize(_BASE)
    (tmp_path / "before.json").write_bytes(baseline)
    summary = tmp_path / "summary"
    result = subprocess.run(  # noqa: S603 - git, gh and aws are local bash fixtures.
        ["/usr/bin/bash", "-c", _STUB, "test", str(_PUBLISH)],
        cwd=tmp_path,
        env={
            "PATH": os.environ["PATH"],
            "PYTHONPATH": str(_PUBLISH.parents[1]),
            "GITHUB_REF": "refs/heads/main",
            "GITHUB_REPOSITORY": "pitekusu/shittim-chest",
            "GITHUB_SHA": "a" * 40,
            "GITHUB_STEP_SUMMARY": str(summary),
            "ROSTER_ACCOUNT": "000000000000",
            "RUNNER_TEMP": str(tmp_path),
            "SCENARIO": scenario,
        },
        timeout=10,
        capture_output=True,
        text=True,
        check=False,
    )
    assert not list(tmp_path.glob("student-gacha-roster.*"))
    written = tmp_path / "written"
    if scenario in {"current", "wrong-version", "invalid-candidate"}:
        assert not written.exists()
    else:
        precondition = "--if-none-match *" if scenario == "initial" else '--if-match "old"'
        assert written.read_text().count(precondition) == 1
    if expected is None:
        assert result.returncode != 0
        assert not summary.exists()
        return

    assert result.returncode == 0, result.stderr
    output = summary.read_text()
    assert expected in output
    assert ("追加生徒" in output) == (scenario in {"published", "reconciled"})
    if scenario in {"legacy", "initial"}:
        assert "件" not in output
