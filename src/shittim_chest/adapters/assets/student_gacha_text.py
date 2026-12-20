"""Fixed lettering shared by animated and still recruitment cards."""

import io
from functools import cache
from importlib.resources import files

from PIL import Image, ImageDraw, ImageFont


@cache
def font_bytes(bold: bool) -> bytes:
    weight = "Bold" if bold else "Regular"
    return files(__package__).joinpath(f"fonts/LINESeedJP-{weight}.woff2").read_bytes()


@cache
def new_badge() -> Image.Image:
    """Draw the rounded outline before slanting the whole word, including its border."""
    badge = Image.new("RGBA", (300, 124))
    draw = ImageDraw.Draw(badge)
    font = ImageFont.truetype(io.BytesIO(font_bytes(False)), 100)
    for color, width in (("#203351", 15), ("#ffeb32", 3)):
        draw.text((30, 21), "New", font=font, fill=color, anchor="lt", stroke_width=width)
    badge = badge.transform(
        badge.size, Image.Transform.AFFINE, (1, 0.18, -11, 0, 1, 0), Image.Resampling.BICUBIC
    )
    return badge.crop(badge.getbbox()).resize((208, 88), Image.Resampling.LANCZOS)
