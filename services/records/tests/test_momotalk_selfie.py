"""Weekly still selfie selection, generation and private media recovery."""

import base64
import io
from datetime import timedelta
from types import SimpleNamespace
from typing import Any, cast

import pytest
from PIL import Image
from tests.test_momotalk import snapshot

from shittim_records.momotalk import (
    ALL_PARTICIPANTS_SELFIE_FIRST_WEEK,
    SELFIE_SIZE,
    ImageChoice,
    MomotalkFailure,
    Room,
    SavedImage,
    image_key,
    image_targets,
)
from shittim_records.momotalk_adapters import MomotalkAssets
from shittim_records.momotalk_openai import OpenAIMomotalkGenerator


@pytest.mark.parametrize(
    "scores,expected",
    [
        ((800, 399, 400), ("happy", "unhappy", "neutral")),
        ((799, 600, 599), ("happy", "happy", "neutral")),
        ((201, 200, 0), ("unhappy", "unhappy", "unhappy")),
        ((500, 500, 500), ("neutral", "neutral", "neutral")),
    ],
)
def test_new_week_has_one_frozen_selfie_for_every_active_requester(scores, expected):
    requester = snapshot(scores=scores).requesters[0]
    (image,) = image_targets(requester, ALL_PARTICIPANTS_SELFIE_FIRST_WEEK)
    image = SavedImage.model_validate_json(image.model_dump_json())
    assert not image.animated and image.has_frozen_affection
    subjects = {subject.participant: subject for subject in image.image_subjects}
    assert len(subjects) == 3
    assert {
        slot: (subject.affection_score, subject.mood) for slot, subject in subjects.items()
    } == {
        slot: (score, mood)
        for (slot, score), mood in zip(requester.scores.items(), expected, strict=True)
    }
    requester.questions.clear()
    assert image_targets(requester, ALL_PARTICIPANTS_SELFIE_FIRST_WEEK) == []


def test_cutover_and_existing_snapshot_keep_static_assets():
    requester = snapshot(scores=(1000, 0, 500)).requesters[0]
    assert image_targets(requester, ALL_PARTICIPANTS_SELFIE_FIRST_WEEK - timedelta(weeks=1)) == []
    image = SavedImage.model_validate(
        {"participant": "participant-a", "mood": "happy", "state": "ready"}
    )
    assert not image.animated


@pytest.mark.parametrize(
    "scores,poses",
    [
        ((200, 201, 400), ("身を引いて", "控えめに距離を取る", "まっすぐ立つ")),
        ((599, 600, 800), ("まっすぐ立つ", "親しげに微笑み", "身を乗り出す")),
    ],
)
def test_generator_requests_static_webp_with_frozen_poses(scores, poses):
    weekly = snapshot(scores=scores)
    requester = weekly.requesters[0]
    (image,) = image_targets(requester, ALL_PARTICIPANTS_SELFIE_FIRST_WEEK)
    # A repair recollects current scores. The checkpoint still owns the original poses.
    requester.scores = dict.fromkeys(requester.scores, 500)
    calls = []
    raw = b"fictional-provider-webp"

    def edit(**kwargs):
        calls.append(kwargs)
        return SimpleNamespace(data=[SimpleNamespace(b64_json=base64.b64encode(raw).decode())])

    generator = OpenAIMomotalkGenerator(
        cast(Any, None),
        cast(Any, SimpleNamespace(load_participant_reference=lambda slot: slot.encode())),
        client=SimpleNamespace(images=SimpleNamespace(edit=edit)),
    )
    choice = ImageChoice(
        mood=image.mood, record_id=requester.questions[0].record_id, brief="紅葉の公園で撮影"
    )
    assert generator.selfie(weekly, requester, image, choice) == raw
    (call,) = calls
    assert call["output_format"] == "webp" and call["n"] == 1
    assert "frame_count" not in call and "frame_duration_ms" not in call
    assert call["size"] == "1024x1536" and call["quality"] == "max"
    assert len(call["image"]) == 3
    for slot, pose in zip(requester.scores, poses, strict=True):
        line = next(line for line in call["prompt"].splitlines() if f"({slot}.png)" in line)
        assert pose in line
    assert choice.brief in call["prompt"]
    assert requester.questions[0].text not in call["prompt"]


@pytest.mark.parametrize("legacy_gif", [False, True])
def test_store_and_recover_static_photo_or_legacy_gif_thumbnail(legacy_gif):
    requester = snapshot().requesters[0]
    (image,) = image_targets(requester, ALL_PARTICIPANTS_SELFIE_FIRST_WEEK)
    room = Room(
        week_id=ALL_PARTICIPANTS_SELFIE_FIRST_WEEK,
        room_id=requester.room_id,
        display_name=requester.display_name,
        question_count=len(requester.questions),
        images=[image],
    )
    image.animated = legacy_gif
    output_size = (480, 720) if legacy_gif else SELFIE_SIZE
    frame = Image.new("RGB", output_size, (20, 90, 180))
    second = Image.new("RGB", output_size, (200, 90, 180))
    source = io.BytesIO()
    frame.save(
        source,
        format="GIF" if legacy_gif else "WEBP",
        save_all=legacy_gif,
        append_images=[second] if legacy_gif else [],
    )
    stored = {}
    writes = []
    signed = []

    def put_object(**kwargs):
        writes.append(kwargs)
        stored[kwargs["Key"]] = kwargs["Body"]

    client = SimpleNamespace(
        list_objects_v2=lambda **kwargs: {
            "Contents": [{"Key": key} for key in stored if key.startswith(kwargs["Prefix"])]
        },
        put_object=put_object,
        get_object=lambda **kwargs: {"Body": io.BytesIO(stored[kwargs["Key"]])},
        generate_presigned_url=lambda _, **kwargs: signed.append(kwargs),
    )
    assets = MomotalkAssets(cast(Any, client), "private-media")
    original = image_key(room, image)
    thumbnail_key = image_key(room, image, thumbnail=True)
    assert thumbnail_key.endswith("/selfie-thumb.webp")
    if legacy_gif:
        assert original.endswith("/selfie.gif")
        stored[original] = source.getvalue()
    else:
        assert original.endswith("/selfie.webp")
        animated_webp = io.BytesIO()
        frame.save(animated_webp, "WEBP", save_all=True, append_images=[second], duration=150)
        for invalid in (b"not a WebP", animated_webp.getvalue()):
            with pytest.raises(MomotalkFailure, match="MOMOTALK_IMAGE_INVALID"):
                assets.store_image(room, image, invalid)
        assert not writes
        assets.store_image(room, image, source.getvalue())
        assert [entry["Key"] for entry in writes] == [original, thumbnail_key]
        stored.pop(thumbnail_key)
        writes.clear()
    assert assets.image_exists(room, image)
    assert [entry["Key"] for entry in writes] == [thumbnail_key]
    assert stored[original] == source.getvalue()
    assert writes[0]["ContentType"] == "image/webp"
    assert writes[0]["ServerSideEncryption"] == "AES256"
    with Image.open(io.BytesIO(stored[thumbnail_key])) as thumbnail:
        assert thumbnail.format == "WEBP" and thumbnail.size == (320, 480)
        assert getattr(thumbnail, "n_frames", 1) == 1
        pixel = thumbnail.getpixel((160, 240))
        assert isinstance(pixel, tuple) and pixel[0] < 40
    assets.image_url(room, image, thumbnail=legacy_gif, download=True)
    assert signed[0]["Params"]["Key"] == (thumbnail_key if legacy_gif else original)
    assert signed[0]["Params"]["ResponseContentDisposition"].endswith('-selfie.webp"')
