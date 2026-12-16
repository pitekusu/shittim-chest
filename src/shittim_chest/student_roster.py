# SPDX-License-Identifier: MIT
"""Shared roster schema and Wiki affiliations for the updater and public notices."""

import unicodedata
from typing import TypedDict

NAME_PUNCTUATION = " （）()・＊.＆&'’‐-"  # noqa: RUF001 - preserve Wiki spelling.
MAX_ROSTER_BYTES = 256 * 1024
MAX_ROSTER_ROWS = 2_000
RARITIES = frozenset(range(5))
NPC_EXCLUSIONS = frozenset({("アロナ", "シッテムの箱"), ("プラナ", "シッテムの箱")})
SCHOOL_NAMES = {
    "SRT": "SRT特殊学園",
    "その他": "その他生徒",
    "アビドス": "アビドス高等学校",
    "アリウス": "アリウス分校",
    "オデュッセイア": "オデュッセイア海洋高等学校",
    "ゲヘナ": "ゲヘナ学園",
    "トリニティ": "トリニティ総合学園",
    "ハイランダー": "ハイランダー鉄道学園",
    "ミレニアム": "ミレニアムサイエンススクール",
    "レッドウィンター": "レッドウィンター連邦学園",
    "ワイルドハント": "ワイルドハント芸術学院",
    "ヴァルキューレ": "ヴァルキューレ警察学校",
    "山海経": "山海経高級中学校",
    "百鬼夜行": "百鬼夜行連合学院",
}


class StudentRow(TypedDict):
    name: str
    school: str
    rarity: int


def check_roster_text(text: str, maximum: int) -> None:
    if (
        not 1 <= len(text) <= maximum
        or text != text.strip()
        or not unicodedata.is_normalized("NFC", text)
        or not any(unicodedata.category(char).startswith("L") for char in text)
        or any(
            not (unicodedata.category(char)[0] in "LMN" or char in NAME_PUNCTUATION)
            for char in text
        )
    ):
        raise ValueError("名簿に使用できない名前または所属があります")


def validate_roster(value: object) -> list[StudentRow]:
    if not isinstance(value, list) or not 1 <= len(value) <= MAX_ROSTER_ROWS:
        raise ValueError("名簿の件数が範囲外です")
    rows: list[StudentRow] = []
    names: set[str] = set()
    for row in value:
        if not isinstance(row, dict) or row.keys() != {"name", "school", "rarity"}:
            raise ValueError("名簿の行は name、school、rarity の3項目が必要です")
        name, school, rarity = row["name"], row["school"], row["rarity"]
        if not isinstance(name, str) or not isinstance(school, str):
            raise ValueError("名簿の名前と所属は文字列が必要です")
        check_roster_text(name, maximum=60)
        check_roster_text(school, maximum=40)
        if type(rarity) is not int or rarity not in RARITIES:
            raise ValueError("名簿のレアリティは0〜4の整数が必要です")
        if name in names:
            raise ValueError("名簿に重複した名前があります")
        if rarity == 0 and (name, school) in NPC_EXCLUSIONS:
            raise ValueError("シッテムの箱のアロナとプラナはレアリティ0の対象外です")
        names.add(name)
        rows.append({"name": name, "school": school, "rarity": rarity})
    if {row["rarity"] for row in rows} != RARITIES:
        raise ValueError("名簿はすべてのレアリティに候補が必要です")
    return rows


def unique_roster_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("名簿の行に重複したキーがあります")
    return result
