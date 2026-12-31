# SPDX-License-Identifier: MIT
"""Recognize the Wiki's click-to-reveal NPC name in both list readers."""

from dataclasses import dataclass, field
from urllib.parse import quote


@dataclass(slots=True)
class NpcCard:
    """Keep tag boundaries so unrelated controls cannot supply a roster name."""

    _items: list[str | tuple[str, dict[str, str | None]]] = field(default_factory=list)
    has_spoiler: bool = False

    def start(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attributes = dict(attrs)
        if tag in {"input", "label"} or ("class", "plugin-spoiler") in attrs:
            self.has_spoiler = True
        # Duplicate attributes would make the browser and dict disagree on the target.
        self._items.append((tag if len(attributes) == len(attrs) else "invalid", attributes))

    def end(self, tag: str) -> None:
        if tag not in {"br", "img", "input"}:
            self._items.append((f"/{tag}", {}))

    def text(self, data: str) -> None:
        if data.strip():
            self._items.append(data.strip())

    def linked_name(self) -> str | None:
        # Require the icon, caption and concealed name to identify the same page.
        match self._items:
            case [
                "NPC",
                ("br", _),
                ("a", icon),
                ("img", _),
                ("/a", _),
                ("br", _),
                ("a", caption),
                ("span", _),
                str(),
                ("span", {"class": "plugin-spoiler", "data-mode": "click"}),
                ("input", {"class": "spoiler-check", "type": "checkbox", "id": str() as control}),
                ("label", {"class": "spoiler-overlay", "for": target}),
                ("/label", _),
                str() as hidden,
                ("/span", _),
                ("br", _),
                ("/span", _),
                ("/a", _),
            ]:
                name = caption.get("title")
                if (
                    name
                    and control
                    and control == target
                    and hidden == f"({name})"
                    and icon.get("title") == name
                    and icon.get("href") == caption.get("href") == "./?" + quote(name, safe="")
                ):
                    return name
        return None
