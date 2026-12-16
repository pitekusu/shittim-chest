# SPDX-License-Identifier: MIT
"""Public notices reflect actual changes and never reveal secret student details."""

import json

import pytest

from shittim_chest.application.roster_announcement import roster_announcement

_BASE = tuple((f"生徒{rank}", "共通校", rank) for rank in range(5))


def _roster(*extra: tuple[str, str, int]) -> bytes:
    return json.dumps(
        [
            {"name": name, "school": school, "rarity": rarity}
            for name, school, rarity in (*_BASE, *extra)
        ],
        ensure_ascii=False,
    ).encode()


def test_no_announcement_for_identical_or_reordered_students() -> None:
    data = _roster()
    assert roster_announcement(data, data) is None
    assert roster_announcement(data, json.dumps(json.loads(data)[::-1]).encode()) is None


def test_changes_are_grouped_by_category_with_names_first() -> None:
    before = _roster(("旧名", "南校", 0), ("転校生", "西校", 1), ("旧生徒", "東校", 2))
    after = _roster(
        ("新名", "東校", 3),
        ("転校生", "北校", 1),
        ("イロハ", "南校", 3),
        ("アスカ", "南校", 0),
    )
    assert roster_announcement(before, after, renames=(("旧名", "新名"),)) == (
        "**生徒募集の名簿を更新しました。**\n\n"
        "**新規追加**　アスカ、イロハ\n"
        "**改名**　旧名 → 新名\n"
        "**レアリティ変更**　新名★0 → ★3\n"
        "**所属変更**　転校生 → 北校\n"
        "**削除**　旧生徒"
    )


def test_wiki_short_name_does_not_announce_a_school_transfer() -> None:
    before = _roster(("候補生", "トリニティ総合学園", 0))
    after = _roster(("候補生", "トリニティ", 0))
    assert roster_announcement(before, after) is None
    promoted = _roster(("候補生", "トリニティ", 3))
    message = roster_announcement(before, promoted)
    assert message and "候補生★0 → ★3" in message and "所属変更" not in message


def test_similar_names_are_not_automatically_matched() -> None:
    message = roster_announcement(_roster(("カナ", "北校", 2)), _roster(("カナエ", "北校", 2)))
    assert message and "改名" not in message
    assert "**新規追加**　カナエ" in message
    assert "**削除**　カナ" in message


@pytest.mark.parametrize(
    "pairs",
    [
        (("旧名", "未知"),),
        (("生徒0", "新名"),),
        (("旧名", "生徒0"),),
        (("旧名", "新名"), ("旧名", "新名二")),
        (("旧名", "新名"), ("旧名二", "新名")),
    ],
)
def test_invalid_or_ambiguous_rename_is_rejected(pairs: tuple[tuple[str, str], ...]) -> None:
    before = _roster(("旧名", "南校", 1), ("旧名二", "南校", 1))
    after = _roster(("新名", "南校", 1), ("新名二", "南校", 1))
    with pytest.raises(ValueError, match="invalid_roster_rename"):
        roster_announcement(before, after, renames=pairs)


def test_secret_on_either_side_hides_both_sides_of_every_change() -> None:
    before = _roster(
        ("秘密甲", "秘密校", 4),
        ("秘密乙", "秘密校", 4),
        ("秘密丙", "南校", 1),
        ("秘密丁", "南校", 1),
    )
    after = _roster(
        ("秘密乙", "北校", 2),
        ("秘密丙", "秘密校", 4),
        ("秘密戊", "秘密校", 4),
        ("秘密己", "秘密校", 4),
    )
    message = roster_announcement(before, after, renames=(("秘密丁", "秘密戊"),))
    assert message == "**生徒募集の名簿を更新しました。**\n\n★4の生徒に関する変更内容は非公開です。"


@pytest.mark.parametrize(
    "invalid",
    [
        b"[]",
        b"[null]",
        b"\xff",
        b"[" * 5000,
        _roster(("生徒0", "同名校", 1)),
        _roster(("A", "@everyone", 1)),
        _roster(("<@123>", "北校", 1)),
        _roster(("A\n改名", "北校", 1)),
        _roster(("A", "**リンク**", 1)),
        _roster(("A", "北校", True)),
        _roster().replace(b'"rarity": 0', b'"rarity": 4, "rarity": 0'),
    ],
    ids=[
        "empty",
        "null",
        "encoding",
        "nested",
        "duplicate-name",
        "mention",
        "user-id",
        "newline",
        "markup",
        "boolean",
        "duplicate-key",
    ],
)
def test_bad_data_is_rejected_without_echoing_untrusted_text(invalid: bytes) -> None:
    with pytest.raises(ValueError, match=r"^invalid_roster_data$"):
        roster_announcement(_roster(), invalid)


def test_large_notice_keeps_whole_entries_and_counts_utf16_units() -> None:
    names = [f"生徒{index:03d}" + "𠮷" * 45 for index in range(100)]
    data = _roster(*[(name, "北校", 1) for name in names], ("非公開", "秘密校", 4))
    message = roster_announcement(_roster(), data)
    assert message and len(message.encode("utf-16-le")) <= 4000
    entries = message.splitlines()[2].removeprefix("**新規追加**　").split("、")
    assert entries == names[: len(entries)]
    assert f"ほか{len(names) - len(entries)}件" in message
    assert message.endswith("★4の生徒に関する変更内容は非公開です。")
