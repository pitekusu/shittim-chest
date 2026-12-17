# SPDX-License-Identifier: MIT
"""Test the public student roster summary using synthetic entries."""

import base64
import hashlib
import json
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
gh() {
  case "$2" in
    */heads/main) [[ $SCENARIO == stale-main ]] && echo stale || echo "$GITHUB_SHA" ;;
    */heads/student-gacha-roster)
      [[ $SCENARIO == stale-roster ]] && echo stale || echo "$ROSTER_COMMIT" ;;
    *) return 1 ;;
  esac
}
metadata() {
  local file=before.json version='before+/=' md
  md=$(jq -cn --arg sha "$ORIGINAL_COMMIT" '{"source-commit":$sha}')
  if [[ -f written || $SCENARIO == current || $SCENARIO == retry ]]; then
    file=roster-candidate.json
    version=after
    if [[ -f written && $SCENARIO != wrong-metadata ]]; then md=$(cat written); fi
  elif [[ $SCENARIO == wrong-version && $2 == get-object ]]; then
    version=another
  fi
  jq -n --arg v "$version" --argjson metadata "$md" --argjson size "$(wc -c < "$file")" \
    --arg hash "$(openssl dgst -sha256 -binary "$file" | base64 -w0)" '
    {VersionId:$v, ETag:"\"etag\"", ChecksumSHA256:$hash, ChecksumType:"FULL_OBJECT",
     ContentLength:$size, ContentType:"application/json", CacheControl:"private, no-store",
     ServerSideEncryption:"AES256", Metadata:$metadata}'
}
aws() {
  case "$1 $2" in
    's3api get-bucket-versioning') echo Enabled ;;
    's3api head-object')
      [[ $SCENARIO != initial ]] || return 1
      metadata "$@" ;;
    's3api get-object')
      if [[ "$*" == *--version-id=before+/=* && ! -f written ]]; then
        cp before.json "${!#}"
      elif [[ "$*" == *--version-id=after* ]]; then
        cp roster-candidate.json "${!#}"
        if [[ $SCENARIO == corrupt ]]; then echo invalid > "${!#}"; fi
      else return 2; fi
      metadata "$@" ;;
    's3api put-object')
      [[ "$*" == *'--if-match "etag"'* && $AWS_MAX_ATTEMPTS == 1 ]] || exit 2
      [[ "${*: -2:1}" == --metadata ]] || exit 2
      echo "${!#}" >> written
      if [[ $SCENARIO == reconciled ]]; then return 1; fi
      metadata "$@" ;;
    'lambda invoke')
      [[ "$*" == *'--function-name shittim-chest-production-records-roster-announcement'* &&
         "$*" == *'--invocation-type RequestResponse'* && "$*" == *'--cli-read-timeout 210'* &&
         $AWS_MAX_ATTEMPTS == 1 && "${*: -3:1}" == --payload ]] || exit 2
      local payload="${*: -2:1}"
      cat "${payload#fileb://}" >> invoked
      echo "$RESPONSE" > "${!#}"
      if [[ $SCENARIO == function-error ]]; then
        echo '{"StatusCode":200,"FunctionError":"Unhandled"}'
      elif [[ $SCENARIO == timeout ]]; then
        return 1
      else
        echo '{"StatusCode":200}'
      fi ;;
    *) return 2 ;;
  esac
}
source "$1"
"""


def _publish(
    tmp_path: Path, scenario: str, response: str = '{"state":"posted_and_verified"}'
) -> subprocess.CompletedProcess[str]:
    candidate = roster._serialize([*_BASE, _student("追加生徒", "北校", 3)])
    (tmp_path / "roster-candidate.json").write_bytes(candidate)
    before = roster._serialize(_BASE)
    if scenario == "rejected":
        before = roster._serialize([*_BASE, _student("無断削除", "北校", 3)])
    elif scenario == "legacy":
        before = b'{"legacy":true}'
    (tmp_path / "before.json").write_bytes(before)
    digest = hashlib.sha256(candidate).hexdigest()
    result = subprocess.run(  # noqa: S603 - local fixtures replace AWS and GitHub.
        ["/usr/bin/bash", "-c", _STUB, "test", str(_PUBLISH)],
        cwd=tmp_path,
        env={
            "PATH": os.environ["PATH"],
            "PYTHONPATH": str(_PUBLISH.parents[1]),
            "GITHUB_REF": "refs/heads/main",
            "GITHUB_REPOSITORY": "pitekusu/shittim-chest",
            "GITHUB_SHA": "a" * 40,
            "ROSTER_COMMIT": "b" * 40,
            "ORIGINAL_COMMIT": "c" * 40,
            "ROSTER_DIGEST": digest if scenario != "mismatch" else "0" * 64,
            "GITHUB_STEP_SUMMARY": str(tmp_path / "summary"),
            "ROSTER_ACCOUNT": "000000000000",
            "RUNNER_TEMP": str(tmp_path),
            "AWS_REGION": "ap-northeast-1",
            "AWS_DEFAULT_REGION": "ap-northeast-1",
            "SCENARIO": scenario,
            "RESPONSE": response,
        },
        timeout=10,
        capture_output=True,
        text=True,
        check=False,
    )
    assert not list(tmp_path.glob("student-gacha-roster.*"))
    if (tmp_path / "written").exists():
        assert json.loads((tmp_path / "written").read_text()) == {
            "source-commit": "b" * 40,
            "previous-version": base64.b64encode(b"before+/=").decode(),
            "renames": "W10=",
        }
    if (tmp_path / "invoked").exists():
        assert json.loads((tmp_path / "invoked").read_text()) == {
            "version": "after",
            "commit": ("c" if scenario in {"current", "retry"} else "b") * 40,
            "sha256": digest,
        }
    return result


@pytest.mark.parametrize(
    ("scenario", "state", "expected"),
    [
        ("published", "posted_and_verified", "追加生徒"),
        ("reconciled", "posted_and_verified", "Student Gacha roster: reconciled"),
        ("current", "unchanged", "変更なし"),
        ("retry", "already_posted", "変更なし"),
    ],
)
def test_publish_invokes_announcement_for_verified_version(
    tmp_path: Path, scenario: str, state: str, expected: str
) -> None:
    result = _publish(tmp_path, scenario, json.dumps({"state": state}))
    assert result.returncode == 0, result.stderr
    assert (tmp_path / "invoked").exists()
    assert (tmp_path / "written").exists() == (scenario not in {"current", "retry"})
    summary = (tmp_path / "summary").read_text()
    assert expected in summary and state in summary


@pytest.mark.parametrize(
    "scenario",
    [
        "mismatch",
        "stale-main",
        "stale-roster",
        "initial",
        "wrong-version",
        "rejected",
        "legacy",
        "corrupt",
        "wrong-metadata",
    ],
)
def test_unverified_publication_never_announces(tmp_path: Path, scenario: str) -> None:
    assert _publish(tmp_path, scenario).returncode != 0
    assert (tmp_path / "written").exists() == (scenario in {"corrupt", "wrong-metadata"})
    assert not (tmp_path / "invoked").exists()
    assert not (tmp_path / "summary").exists()


@pytest.mark.parametrize(
    ("scenario", "response"),
    [
        ("function-error", '{"state":"unchanged"}'),
        ("timeout", '{"state":"unchanged"}'),
        ("published", '{"state":"unexpected"}'),
        ("published", '{"state":"posted_and_verified","extra":true}'),
        ("published", '{"state":"unchanged"} {"state":"unchanged"}'),
        ("published", "invalid"),
    ],
)
def test_unverified_notification_fails_after_only_one_attempt(
    tmp_path: Path, scenario: str, response: str
) -> None:
    assert _publish(tmp_path, scenario, response).returncode != 0
    assert (tmp_path / "written").exists()
    assert (tmp_path / "invoked").exists()
    assert "通知結果を確認できませんでした" in (tmp_path / "summary").read_text()


def test_summary_reports_confirmed_rename_once(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(roster, "confirmed_renames", lambda: {"旧名": "新名"})
    summary = roster_report(
        roster._serialize([*_BASE, _student("旧名", "東校", 0)]),
        roster._serialize([*_BASE, _student("新名", "西校", 3)]),
    )
    assert "追加0件、削除0件、変更0件" in summary
    assert "改名1件" in summary
    assert "| 改名 | `旧名` → `新名` | `東校` ★0 | `西校` ★3 |" in summary
