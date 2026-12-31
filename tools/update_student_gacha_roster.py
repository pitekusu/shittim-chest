# SPDX-License-Identifier: MIT
"""Refresh the student gacha roster from the two Blue Archive Wiki lists."""

from __future__ import annotations

import argparse
import json
import sys
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from html.parser import HTMLParser
from http.client import HTTPException
from pathlib import Path
from typing import Literal, override

# The roster workflow runs with system Python before installing the application.
if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src.shittim_chest.adapters.assets.wiki_npc import NpcCard
from src.shittim_chest.student_roster import (
    MAX_ROSTER_BYTES,
    NPC_EXCLUSIONS,
    SCHOOL_NAMES,
    StudentRow,
)
from src.shittim_chest.student_roster import check_roster_text as _check_text
from src.shittim_chest.student_roster import unique_roster_object as _unique_object
from src.shittim_chest.student_roster import validate_roster as _validate_roster

ROSTER_PATH = (
    Path(__file__).resolve().parents[1]
    / "data/student-gacha/blue_archive_characters_with_npcs.json"
)
WIKI_URL = "https://bluearchive.wikiru.jp/"
MAX_HTML_BYTES = 4 * 1024 * 1024
PLAYABLE_RARITY = {"★1": 1, "★2": 2, "★3": 3}


def _read_limited(path: Path, maximum: int) -> bytes:
    with path.open("rb") as stream:
        content = stream.read(maximum + 1)
    if len(content) > maximum:
        raise ValueError(f"サイズの上限を超えています ({path.name})")
    return content


@dataclass
class _Cell:
    parts: list[str] = field(default_factory=list)
    tags: set[str] = field(default_factory=set)
    npc: NpcCard | None = None

    def text(self) -> str:
        return "".join(self.parts).replace("\n", "").strip()


class _WikiTables(HTMLParser):
    """Read only the student table or the one-cell NPC cards in the page body."""

    def __init__(self, page: Literal["players", "npc"]) -> None:
        super().__init__()
        self.page = page
        self.player_rows: list[list[_Cell]] = []
        self.npc_cards: list[tuple[str, str, _Cell]] = []
        self.sections: list[str] = []
        self.body_depth = 0
        self.body_closed = False
        self.table: list[list[_Cell]] | None = None
        self.row: list[_Cell] | None = None
        self.cell: _Cell | None = None
        self.heading: list[str] | None = None
        self.heading_ended = False
        self.section = ""
        self.affiliation = ""
        self.player_table_found = False

    @override
    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attributes = dict(attrs)
        if tag == "div":
            if self.body_depth:
                self.body_depth += 1
            elif attributes.get("id") == "body":
                if self.body_closed:
                    raise ValueError("Wiki本文が重複しています")
                self.body_depth = 1
        if not self.body_depth:
            return

        if self.cell is not None and tag not in {"td", "th"}:
            self.cell.tags.add(tag)
            if self.cell.npc is not None:
                self.cell.npc.start(tag, attrs)
            if tag == "br":
                self.cell.parts.append("\n")
        if self.page == "npc":
            if tag in {"h2", "h3"}:
                self.heading = []
                self.heading_ended = False
            if tag == "a" and attributes.get("class") == "anchor_super":
                self.heading_ended = True

        if tag == "table":
            if self.table is not None:
                raise ValueError("Wikiの名簿表が入れ子になっています")
            if self.page == "players" and attributes.get("id") == "sortabletable1":
                if self.player_table_found:
                    raise ValueError("Wikiのキャラクター一覧表が重複しています")
                self.player_table_found = True
                self.table = []
            elif (
                self.page == "npc"
                and self.section in {"NPC一覧", "衣装替え一覧"}
                and attributes.get("class") == "style_table"
            ):
                self.table = []
        elif self.table is not None:
            if tag == "tr":
                if self.row is not None:
                    raise ValueError("Wikiの名簿表に閉じられていない行があります")
                self.row = []
            if tag in {"td", "th"}:
                if self.row is None or self.cell is not None:
                    raise ValueError("Wikiの名簿表に無効なセルがあります")
                self.cell = _Cell(npc=NpcCard() if self.section == "NPC一覧" else None)

    @override
    def handle_endtag(self, tag: str) -> None:
        if not self.body_depth:
            return
        if tag == "div":
            self.body_depth -= 1
            if self.body_depth == 0:
                self.body_closed = True
        if tag in {"h2", "h3"} and self.heading is not None:
            title = "".join(self.heading).strip()
            if tag == "h2":
                self.section = title
                self.affiliation = ""
                self.sections.append(title)
            else:
                self.affiliation = title
            self.heading = None
        if self.table is None:
            return
        if self.cell is not None and self.cell.npc is not None and tag not in {"td", "th"}:
            self.cell.npc.end(tag)
        if tag in {"td", "th"} and self.cell is not None and self.row is not None:
            self.row.append(self.cell)
            self.cell = None
        if tag == "tr" and self.row is not None and self.cell is None:
            self.table.append(self.row)
            self.row = None
        if tag == "table":
            self._close_table()

    def _close_table(self) -> None:
        if self.table is None or self.row is not None or self.cell is not None:
            raise ValueError("Wikiの名簿表が閉じられていません")
        if self.page == "players":
            self.player_rows = self.table
        else:
            if len(self.table) != 1 or len(self.table[0]) != 1 or not self.affiliation:
                raise ValueError("WikiのNPCカードの構造が変わりました")
            self.npc_cards.append((self.section, self.affiliation, self.table[0][0]))
        self.table = None

    @override
    def handle_data(self, data: str) -> None:
        if self.cell is not None:
            self.cell.parts.append(data)
            if self.cell.npc is not None:
                self.cell.npc.text(data)
        if self.heading is not None and not self.heading_ended:
            self.heading.append(data)


def _parse_wiki(html: str, page: Literal["players", "npc"]) -> _WikiTables:
    parser = _WikiTables(page)
    parser.feed(html)
    parser.close()
    if not parser.body_closed or parser.table is not None:
        raise ValueError("Wiki本文を最後まで取得できませんでした")
    return parser


def _parse_players(html: str) -> dict[str, StudentRow]:
    rows = _parse_wiki(html, "players").player_rows
    if not rows:
        raise ValueError("Wikiにキャラクター一覧表がありません")
    header = [cell.text() for cell in rows[0]]
    columns = ("レア", "名前", "学校", "入手")
    if any(header.count(column) != 1 for column in columns):
        raise ValueError("Wikiのキャラクター一覧表の見出しが変わりました")
    rarity_index, name_index, school_index, acquire_index = map(header.index, columns)

    players: dict[str, StudentRow] = {}
    for row in rows[1:]:
        if len(row) != len(header):
            raise ValueError("Wikiのキャラクター一覧表の列数が一致しません")
        if row[-1].text() == "編集" and not any(cell.text() for cell in row[:-1]):
            continue  # Empty template row supplied by the Wiki's table editor.
        rarity_cell, name_cell, school_cell, acquire_cell = (
            row[index] for index in (rarity_index, name_index, school_index, acquire_index)
        )
        if any(
            cell.tags - {"a", "br"} for cell in (rarity_cell, name_cell, school_cell, acquire_cell)
        ):
            raise ValueError("Wikiのキャラクター一覧に未対応の書式があります")
        name, school = name_cell.text(), school_cell.text()
        _check_text(name, maximum=60)
        _check_text(school, maximum=40)
        rarity = PLAYABLE_RARITY.get(rarity_cell.text())
        if rarity is None:
            raise ValueError("Wikiのキャラクター一覧に無効なレアリティがあります")
        if rarity == 1 and "◇" in acquire_cell.text():
            rarity = 3
        player: StudentRow = {"name": name, "school": school, "rarity": rarity}
        if players.get(name, player) != player:
            raise ValueError("Wikiのキャラクター一覧で同じ名前の行が一致しません")
        players[name] = player
    if {row["rarity"] for row in players.values()} != set(PLAYABLE_RARITY.values()):
        raise ValueError("Wikiのキャラクター一覧にレアリティ1〜3がそろっていません")
    return players


def _npc_name(cell: _Cell, affiliation: str, known: set[tuple[str, str]]) -> str:
    if cell.npc is not None and cell.npc.has_spoiler:
        name = cell.npc.linked_name()
        if not name or (name, affiliation) not in known:
            raise ValueError("WikiのNPCカードの伏せ字と既存名簿を照合できません")
        return name
    lines = [line.strip() for line in "".join(cell.parts).split("\n") if line.strip()]
    if not 2 <= len(lines) <= 3 or lines[0] != "NPC" or cell.tags - {"a", "br", "img", "span"}:
        raise ValueError("WikiのNPCカードに未対応の書式があります")
    return "".join(lines[1:])


def _parse_npcs(html: str, previous: list[StudentRow]) -> tuple[dict[str, StudentRow], set[str]]:
    parsed = _parse_wiki(html, "npc")
    if parsed.sections.count("NPC一覧") != 1 or parsed.sections.count("衣装替え一覧") != 1:
        raise ValueError("WikiのNPC一覧・衣装替え一覧の見出しが変わりました")
    npcs: dict[str, StudentRow] = {}
    costumes: set[str] = set()
    known = {(row["name"], row["school"]) for row in previous if row["rarity"] == 0}
    for section, affiliation, cell in parsed.npc_cards:
        name = _npc_name(cell, affiliation, known)
        _check_text(name, maximum=60)
        if section == "衣装替え一覧":
            costumes.add(name)
        elif (name, affiliation) not in NPC_EXCLUSIONS:
            _check_text(affiliation, maximum=40)
            npc: StudentRow = {"name": name, "school": affiliation, "rarity": 0}
            if npcs.get(name, npc) != npc:
                raise ValueError("WikiのNPC一覧で同じ名前に複数の所属があります")
            npcs[name] = npc
    if not npcs or not costumes:
        raise ValueError("WikiのNPC一覧または衣装替え一覧が空です")
    return npcs, costumes


def _costume_school(name: str, affiliations: dict[str, set[str]]) -> str:
    base_name = name.partition("（")[0].partition("＊")[0]  # noqa: RUF001
    schools = affiliations.get(base_name, set())
    if base_name == name or len(schools) != 1:
        raise ValueError(f"Wikiの衣装替え「{name}」の所属を特定できません")
    return next(iter(schools))


def confirmed_renames() -> dict[str, str]:
    """Only mappings reviewed on main after checking the live exclusion list are trusted."""
    path = ROSTER_PATH.with_name("confirmed-renames.json")
    pairs = json.loads(_read_limited(path, MAX_ROSTER_BYTES), object_pairs_hook=_unique_object)
    if not isinstance(pairs, dict):
        raise ValueError("改名対応表の形式が不正です")
    for name, target in pairs.items():
        if not isinstance(target, str):
            raise ValueError("改名先が不正です")
        _check_text(name, 60)
        _check_text(target, 60)
    if set(pairs) & set(pairs.values()) or len(set(pairs.values())) != len(pairs):
        raise ValueError("改名は重複のない一対一の対応が必要です")
    return pairs


def update_roster(previous: list[StudentRow], players_html: str, npc_html: str) -> list[StudentRow]:
    players = _parse_players(players_html)
    npcs, costumes = _parse_npcs(npc_html, previous)
    affiliations: dict[str, set[str]] = {}
    for row in (*players.values(), *npcs.values()):
        school = SCHOOL_NAMES.get(row["school"], row["school"])
        affiliations.setdefault(row["name"], set()).add(school)

    for name in sorted(costumes - players.keys() - npcs.keys()):
        if "水着" in name:
            continue
        school = _costume_school(name, affiliations)
        if (name, school) not in NPC_EXCLUSIONS:
            npcs[name] = {"name": name, "school": school, "rarity": 0}

    custom = {row["name"]: row for row in previous if row["rarity"] == 4}
    current = {name: row for name, row in (npcs | players | custom).items() if "水着" not in name}
    eligible_previous = [row for row in previous if "水着" not in row["name"]]
    previous_names = {row["name"] for row in eligible_previous}
    approved = confirmed_renames()
    replaced = {
        name: target
        for name, target in approved.items()
        if name in previous_names - current.keys() and target in current.keys() - previous_names
    }
    missing_names = sorted(previous_names - current.keys() - replaced.keys())
    if missing_names:
        raise ValueError(
            f"Wikiの一覧から既存の{len(missing_names)}件を確認できません: "
            + "、".join(missing_names[:5])
        )
    updated = [current[replaced.get(row["name"], row["name"])] for row in eligible_previous]
    if any(
        row["rarity"] > 0 and next_row["rarity"] == 0
        for row, next_row in zip(eligible_previous, updated, strict=True)
    ):
        raise ValueError("Wikiで既存のプレイアブルキャラクターがNPCとしてのみ見つかりました")
    updated.extend(
        current[name] for name in sorted(current.keys() - previous_names - set(replaced.values()))
    )
    return _validate_roster(updated)


class _RejectRedirect(urllib.request.HTTPRedirectHandler):
    @override
    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: object,
        code: int,
        msg: str,
        headers: object,
        newurl: str,
    ) -> None:
        raise ValueError("Wikiが一覧を別のURLへ転送しました")


def _fetch(page: Literal["キャラクター一覧", "NPC一覧"]) -> str:
    query = urllib.parse.urlencode({"cmd": "read", "page": page})
    request = urllib.request.Request(  # noqa: S310 - fixed HTTPS host and encoded page.
        f"{WIKI_URL}?{query}",
        headers={"User-Agent": "shittim-chest student roster maintenance"},
    )
    opener = urllib.request.build_opener(_RejectRedirect())
    with opener.open(request, timeout=25) as response:
        if response.headers.get_content_type() != "text/html":
            raise ValueError("Wikiの応答がHTMLではありません")
        content = response.read(MAX_HTML_BYTES + 1)
    if len(content) > MAX_HTML_BYTES:
        raise ValueError("WikiのHTMLがサイズの上限を超えています")
    return content.decode("utf-8")


def _serialize(rows: list[StudentRow]) -> bytes:
    content = (json.dumps(rows, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    if len(content) > MAX_ROSTER_BYTES:
        raise ValueError("名簿がサイズの上限を超えています")
    return content


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--roster", type=Path, default=ROSTER_PATH, help="JSON roster path")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--check", action="store_true", help="validate the roster offline")
    source.add_argument("--players-html", type=Path, help="saved character list HTML")
    parser.add_argument("--npc-html", type=Path, help="saved NPC list HTML")
    args = parser.parse_args()
    if bool(args.players_html) != bool(args.npc_html):
        parser.error("--players-html and --npc-html must be used together")

    try:
        original = _read_limited(args.roster, MAX_ROSTER_BYTES)
        previous = _validate_roster(json.loads(original, object_pairs_hook=_unique_object))
        if args.check:
            if original != _serialize(previous):
                raise ValueError("名簿のJSON形式が正規化されていません")
            print(f"名簿は有効です ({len(previous)}件)")
            return 0

        if args.players_html is None:
            players_html = _fetch("キャラクター一覧")
            npc_html = _fetch("NPC一覧")
        else:
            players_html = _read_limited(args.players_html, MAX_HTML_BYTES).decode("utf-8")
            npc_html = _read_limited(args.npc_html, MAX_HTML_BYTES).decode("utf-8")
        current = update_roster(previous, players_html, npc_html)
        updated = _serialize(current)
        if original == updated:
            print(f"名簿に差分はありません ({len(current)}件)")
            return 0
        args.roster.write_bytes(updated)
        old_rows = {row["name"]: row for row in previous}
        new_rows = {row["name"]: row for row in current}
        added = len(new_rows.keys() - old_rows.keys())
        removed = len(old_rows.keys() - new_rows.keys())
        changed = sum(
            old_rows[name] != new_rows[name] for name in old_rows.keys() & new_rows.keys()
        )
        print(f"名簿を更新しました (追加{added}件、変更{changed}件、削除{removed}件)")
    except (OSError, ValueError, RecursionError, HTTPException) as error:
        print(f"名簿の確認に失敗しました: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
