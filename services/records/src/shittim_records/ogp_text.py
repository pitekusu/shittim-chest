"""Measured Japanese line breaks for the bounded, four-line OGP question."""

from __future__ import annotations

from collections.abc import Iterator
from functools import cache
from itertools import accumulate
from math import inf

import budoux
import regex
from PIL import ImageFont

EMOJI = regex.compile(r"\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3")
GRAPHEME = regex.compile(r"\X")
_JAPANESE = regex.compile(r"[\p{Hiragana}\p{Katakana}\p{Han}ー々]")
_LATIN = regex.compile(r"[\p{Latin}\p{Nd}]")
_KANA = regex.compile(r"[\p{Hiragana}\p{Katakana}]")
_PAUSE = "、。，．！？!?："  # noqa: RUF001 - Japanese and ASCII punctuation.
_TRIM_END = "。、，．… "  # noqa: RUF001 - Remove punctuation before an ellipsis.
_WORD = regex.compile(r"[a-zA-Z0-9._%-]")
_NUMBER = regex.compile(
    r"第?\d+(?:[.：:,，／/年月時分]\d+)*"  # noqa: RUF001 - Full-width separators.
    r"(?:日(?:[（(][月火水木金土日](?:曜(?:日)?)?[）)])?|[年月時分秒回冊人頁円度週部巻倍％件台番組])?"  # noqa: RUF001
)
# Strict kinsoku includes small kana and prolonged sound marks (CJ).
_NO_START = regex.compile(r"[\p{lb=CL}\p{lb=CP}\p{lb=EX}\p{lb=IS}\p{lb=NS}\p{lb=CJ}\p{lb=IN}]")
_NO_END = regex.compile(r"\p{lb=OP}")


def metrics(parts: list[str], font: ImageFont.FreeTypeFont) -> Iterator[tuple[str, float, float]]:
    """Measure and paint with the same inter-script space and emoji advance."""
    previous = ""
    for part in parts:
        mixed = (_JAPANESE.match(previous) and _LATIN.match(part)) or (
            _LATIN.match(previous) and _JAPANESE.match(part)
        )
        width = font.size if EMOJI.search(part) else font.getlength(part)
        yield part, font.size / 10 if mixed else 0, width
        previous = part


class Paragraph:
    def __init__(self, text: str, parser: budoux.Parser) -> None:
        self.parts = GRAPHEME.findall(text)
        offsets = list(accumulate(map(len, self.parts), initial=0))
        phrases = set(accumulate(map(len, parser.parse(text))))
        self.boundaries = {i for i, pos in enumerate(offsets) if pos in phrases}
        numbers = {i for m in _NUMBER.finditer(text) for i in range(m.start() + 1, m.end())}
        self.breaks: dict[int, float] = {}
        for i in range(1, len(self.parts)):
            left, right = self.parts[i - 1], self.parts[i]
            if right.isspace() or _NO_END.match(left) or _NO_START.match(right):
                continue
            # Positive costs are emergency breaks, used only at the smallest size.
            repeated = (
                i >= 2
                and self.parts[i - 2 : i] == self.parts[i : i + 2]
                and _KANA.match(left)
                and _KANA.match(right)
            )
            if offsets[i] in numbers or repeated or (_WORD.match(left) and _WORD.match(right)):
                self.breaks[i] = 8
            elif left.isspace() or left in _PAUSE:
                self.breaks[i] = -0.075
            else:
                self.breaks[i] = 0 if i in self.boundaries else 0.8

    def fit(
        self, font: ImageFont.FreeTypeFont, width: int, max_lines: int, *, truncate: bool
    ) -> list[str]:
        """Return no lines if the caller should try the next step in the type scale."""
        parts = self.parts
        count = len(parts)
        if not count:
            return [""]
        measured = list(metrics(parts, font))
        advances = list(accumulate((gap + size for _, gap, size in measured), initial=0.0))
        dots = font.getlength("…")

        def length(start: int, end: int) -> float:
            trailing = measured[end - 1][2] if parts[end - 1].isspace() else 0
            return advances[end] - advances[start] - measured[start][1] - trailing

        def shortened(start: int, end: int) -> str:
            while end > start and length(start, end) + dots > width:
                end -= 1
            # Prefer a nearby phrase end over the first character of a new word.
            for cut in range(end, max(start + 3, end - 4), -1):
                if cut in self.boundaries:
                    end = cut
                    break
            while end > start and (parts[end - 1] in _TRIM_END or _NO_END.match(parts[end - 1])):
                end -= 1
            return "".join(parts[start:end]) + "…"

        @cache
        def best(start: int, remaining: int) -> tuple[float, tuple[str, ...]]:
            # At most four lines and 160 graphemes. Minimise uneven lines and
            # avoid an isolated final character, even if a longer line fits.
            last = length(start, count)
            if last <= width:
                orphan = 1.2 if start and last < 2.25 * font.size else 0.0
                return (1 - last / width) ** 2 + orphan, ("".join(parts[start:]),)
            score = inf
            lines: tuple[str, ...] = ()
            if remaining > 1:
                for end in range(start + 1, count):
                    used = length(start, end)
                    if used > width:
                        break
                    cost = self.breaks.get(end)
                    if cost is None or (cost > 0 and not truncate):
                        continue
                    rest, tail = best(end, remaining - 1)
                    candidate = (1 - used / width) ** 2 + cost + 0.06 + rest
                    if candidate < score:
                        score = candidate
                        if tail == ("…",):
                            lines = (shortened(start, end),)
                        else:
                            lines = ("".join(parts[start:end]).rstrip(), *tail)
            if not lines and truncate:
                line = shortened(start, count)
                return 3 + (advances[-1] - advances[start]) / width, (line,)
            return score, lines

        return list(best(0, max_lines)[1])
