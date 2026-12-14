"""The real image adapter must send the winning proposal and accept only usable stills."""

import base64
import io
import json
from types import SimpleNamespace
from unittest.mock import Mock, call

import httpx2
import pytest
from openai import APIStatusError
from PIL import Image, UnidentifiedImageError
from shittim_chest.domain import ParticipantSlot

from shittim_records.memorial import MemorialFailure
from shittim_records.winner_art import WinnerArt, render_winner_art


def image_result(size, *, animated=False, image_format="WEBP"):
    buffer = io.BytesIO()
    with Image.new("RGB", size, "white") as first, Image.new("RGB", size, "black") as second:
        first.save(
            buffer,
            image_format,
            **({"save_all": True, "append_images": [second], "duration": 100} if animated else {}),
        )
    return buffer.getvalue()


def provider(raw):
    return Mock(
        images=Mock(
            edit=Mock(
                return_value=SimpleNamespace(
                    data=[SimpleNamespace(b64_json=base64.b64encode(raw).decode("ascii"))]
                )
            )
        )
    )


@pytest.mark.parametrize(
    ("slot", "size", "style"),
    [
        ("participant-a", (1536, 1024), "クレヨン"),
        ("participant-b", (1536, 1024), "キュビスム"),
        ("participant-c", (1024, 1536), "選挙ポスター"),
    ],
)
def test_winner_and_canvas_follow_the_selected_proposal(slot, size, style):
    art = image_result(size)
    client = provider(art)
    references = Mock()
    portraits = {
        "participant-a": b"arona-portrait",
        "participant-b": b"plana-portrait",
        "participant-c": b"abe-portrait",
    }
    references.load_participant_reference.side_effect = portraits.__getitem__
    assert render_winner_art(
        slot,
        "先生と灯台を探す",
        "先生が示した海辺の道を灯台まで歩く",
        "先生が朝の出発を提案する",
        ["先生から地図を受け取る"],
        references=references,
        client=client,
    ) == WinnerArt(art)
    client.images.edit.assert_called_once()
    request = client.images.edit.call_args.kwargs
    expected_calls = [call(slot)]
    expected_images = [("winner.png", portraits[slot], "image/png")]
    portrait_number = 1
    portrait_filename = "winner.png"
    if slot != "participant-c":
        expected_calls.append(call("participant-c"))
        expected_images.append(("shinzo-abe.png", portraits["participant-c"], "image/png"))
        portrait_number = 2
        portrait_filename = "shinzo-abe.png"
    assert references.load_participant_reference.call_args_list == expected_calls
    assert request["image"] == expected_images
    assert request["moderation"] == "low"
    assert "extra_body" not in request
    assert request["background"] == "opaque"
    assert request["size"] == f"{size[0]}x{size[1]}"
    assert (request["n"], request["quality"], request["complexity"], request["output_format"]) == (
        1,
        "xhigh",
        "high",
        "webp",
    )
    instructions, material = request["prompt"].rsplit("\n", 1)
    assert "参照画像1 (winner.png) の勝者が主役" in instructions
    assert "背景を画面の端まで不透明に描く" in instructions
    assert "ブルーアーカイブの先生 (Sensei) と討論の依頼者は画面外に置く" in instructions
    assert "代理の人物も描かない" in instructions
    assert "勝者の行動や道具、場面の変化で伝える" in instructions
    assert f"参照画像{portrait_number} ({portrait_filename}) は安倍晋三本人の肖像" in instructions
    assert "顔の輪郭、目元、鼻、口元、髪の生え際を保つ" in instructions
    if slot != "participant-c":
        assert "登場が自然な場合だけ安倍晋三AIを脇役として描き" in instructions
        assert "勝者の行動で題材が伝わる場面では安倍晋三の登場を省く" in instructions
    assert style in instructions
    assert json.loads(material) == {
        "title": "先生と灯台を探す",
        "proposal": "先生が示した海辺の道を灯台まで歩く",
        "decision": "先生が朝の出発を提案する",
        "actions": ["先生から地図を受け取る"],
    }


def test_optional_abe_portrait_failure_still_renders_plana(caplog):
    art = image_result((1536, 1024))
    client = provider(art)
    references = Mock()
    references.load_participant_reference.side_effect = [
        b"plana-portrait",
        MemorialFailure("MEMORIAL_STORAGE_UNAVAILABLE", 503),
    ]

    assert render_winner_art(
        "participant-b",
        "実験を見せる",
        "プラナが安倍晋三に実験の結果を見せる",
        None,
        [],
        references=references,
        client=client,
    ) == WinnerArt(art)

    client.images.edit.assert_called_once()
    request = client.images.edit.call_args.kwargs
    assert request["image"] == [("winner.png", b"plana-portrait", "image/png")]
    assert "安倍晋三の登場は省き" in request["prompt"].rsplit("\n", 1)[0]
    assert "winner_illustration_supporting_reference_unavailable" in caplog.text


@pytest.mark.parametrize("invalid", ["portrait", "animated", "png"])
def test_incompatible_result_is_not_published(invalid, caplog):
    art = image_result(
        (1024, 1536) if invalid == "portrait" else (1536, 1024),
        animated=invalid == "animated",
        image_format="PNG" if invalid == "png" else "WEBP",
    )
    with pytest.raises((ValueError, UnidentifiedImageError)):
        render_winner_art(
            "participant-a", "案", "行動", None, [], references=Mock(), client=provider(art)
        )

    assert "stage=response_validation" in caplog.text


@pytest.mark.parametrize("alpha", [0, 128])
def test_webp_with_transparent_pixels_is_not_published(alpha, caplog):
    buffer = io.BytesIO()
    with Image.new("RGBA", (1536, 1024), "white") as image:
        image.putpixel((0, 0), (255, 255, 255, alpha))
        image.save(buffer, "WEBP", lossless=True)
    client = provider(buffer.getvalue())

    with pytest.raises(ValueError, match="winner illustration contains transparent pixels"):
        render_winner_art("participant-a", "案", "行動", None, [], references=Mock(), client=client)

    client.images.edit.assert_called_once()
    assert "stage=response_validation" in caplog.text


def moderation_response(categories):
    return APIStatusError(
        "private provider message",
        response=httpx2.Response(
            400, request=httpx2.Request("POST", "https://example.com/images/edits")
        ),
        body={
            "code": "moderation_blocked",
            "param": "private_parameter",
            "moderation_details": {
                "moderation_stage": "output",
                "categories": categories,
            },
        },
    )


@pytest.mark.parametrize("categories", [["private_category", "violence"], "sexual", None])
def test_provider_failure_logs_only_known_diagnostics(categories, monkeypatch, caplog):
    load_image = Mock()
    monkeypatch.setattr("shittim_records.winner_art.load_sexual_moderation_image", load_image)
    client = Mock()
    client.images.edit.side_effect = moderation_response(categories)
    with pytest.raises(APIStatusError):
        render_winner_art(
            "participant-a",
            "private title",
            "private proposal",
            None,
            [],
            references=Mock(),
            client=client,
        )
    assert "stage=provider category=api_status status=400 code=moderation_blocked" in caplog.text
    expected_categories = "violence" if isinstance(categories, list) else "unknown"
    assert f"moderation_stage=output moderation_categories={expected_categories}" in caplog.text
    assert "private" not in caplog.text
    load_image.assert_not_called()


@pytest.mark.parametrize(
    ("slot", "size"),
    [
        (ParticipantSlot.PARTICIPANT_A, (1536, 1024)),
        (ParticipantSlot.PARTICIPANT_B, (1536, 1024)),
        (ParticipantSlot.PARTICIPANT_C, (1024, 1536)),
    ],
)
def test_sexual_moderation_inserts_the_winners_image_at_the_expected_size(
    slot, size, monkeypatch, caplog
):
    load_image = Mock(return_value=image_result((1792, 828), image_format="PNG"))
    monkeypatch.setattr("shittim_records.winner_art.load_sexual_moderation_image", load_image)
    client = Mock()
    client.images.edit.side_effect = moderation_response(["sexual", "private_category"])

    art = render_winner_art(slot.value, "案", "行動", None, [], references=Mock(), client=client)

    assert art.fallback
    load_image.assert_called_once_with(slot)
    client.images.edit.assert_called_once()
    assert "moderation_categories=sexual" in caplog.text and "private" not in caplog.text
    with Image.open(io.BytesIO(art.content), formats=["WEBP"]) as image:
        assert image.size == size
        assert getattr(image, "n_frames", 1) == 1
        assert image.getpixel((0, 0)) == (16, 54, 92)
        assert image.getpixel((0, image.height // 2)) == (255, 255, 255)
