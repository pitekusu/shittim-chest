"""The Discord player can fetch one authorized fragment but cannot choose S3 ranges."""

import base64
import json
from contextlib import ExitStack
from unittest.mock import Mock

import pytest
from pydantic import ValidationError
from tests import activity_fixture
from tests.activity_fixture import MediaStore, Participants, Sessions, event

from shittim_records import activity_handler
from shittim_records.activity import (
    LEASE_MS,
    MAX_FRAGMENT_BYTES,
    RECHECK_MS,
    Broadcast,
    Catalog,
    Episode,
    Failure,
    Join,
    Scheduled,
)

SLOT = Scheduled(episodeId="sample", version=1, scheduledAt="2027-01-15T17:00:00+09:00")
START = SLOT.starts_at_ms
DURATION = 35_800
EDITION = {"episodeId": "sample", "version": 1}
TRACK = "WEBVTT\n\n00:00.000 --> 00:04.000\n試験\n".encode()


def box(kind: bytes, payload: bytes = b"") -> bytes:
    return (8 + len(payload)).to_bytes(4, "big") + kind + payload


HEADER = box(b"ftyp") + box(b"moov")
PARTS = [box(b"moof") + box(b"mdat", bytes([i]) * (i + 1)) for i in range(18)]
MOVIE = HEADER + b"".join(PARTS)


def test_local_rehearsal_accepts_only_the_exact_edition(monkeypatch, tmp_path):
    store = MediaStore(MOVIE, TRACK, DURATION)
    catalog = Catalog(
        episodes=(*activity_fixture.archive_only().episodes, *store.catalog.episodes),
        archives=(),
        schedule=(SLOT,),
    )
    monkeypatch.setattr(activity_fixture, "load_catalog", lambda: catalog)
    movie, track = tmp_path / "sample.mp4", tmp_path / "sample.vtt"
    movie.write_bytes(MOVIE)
    track.write_bytes(TRACK)
    with ExitStack() as resources:
        trial = activity_fixture.rehearsal(tmp_path, SLOT, resources)
        assert trial.catalog.archives == () and trial.catalog.schedule == (SLOT,)
        assert trial.catalog.episode(SLOT) == store.catalog.episode(SLOT)
    for picture, captions in [
        (MOVIE[:-1], TRACK),
        (MOVIE[:-1] + b"x", TRACK),
        (MOVIE, TRACK + b"x"),
    ]:
        movie.write_bytes(picture)
        track.write_bytes(captions)
        with ExitStack() as resources, pytest.raises(ValueError):
            activity_fixture.rehearsal(tmp_path, SLOT, resources)


@pytest.fixture
def playback(monkeypatch):
    store = MediaStore(MOVIE, TRACK, DURATION)
    clock = Mock(return_value=START - 1)
    catalogue = Catalog(episodes=store.catalog.episodes, archives=(), schedule=(SLOT,))
    broadcast = Broadcast(Sessions(), Participants(), catalogue, clock)
    client = Mock(wraps=store)
    monkeypatch.setattr(activity_handler, "service", lambda: broadcast)
    monkeypatch.setattr(activity_handler, "_s3", lambda: client)
    monkeypatch.setenv("MEDIA_BUCKET_NAME", "fixture")
    instance = "tv-instance"
    grant = broadcast.join(Join(instanceId=instance, code="viewer1", verifier="v" * 43))
    session = {"instanceId": instance, "token": grant.pop("token")}
    assert grant["archives"] == [] and grant["live"] is None
    upcoming = grant["next"]
    assert isinstance(upcoming, dict) and upcoming["startsAt"] == START
    assert "episodeId" not in upcoming

    def call(part, status=200, **extra):
        data = {**session, "edition": EDITION, "part": part, **extra}
        result = activity_handler.handler(event("media", data), None)
        assert result["statusCode"] == status
        assert result["headers"]["cache-control"] == "private, no-store"
        assert result["headers"]["x-content-type-options"] == "nosniff"
        if status != 200:
            assert not result.get("isBase64Encoded")
            assert json.loads(result["body"]) == {}
            return None
        assert result["isBase64Encoded"]
        mime = result["headers"]["content-type"]
        assert mime == ("text/vtt; charset=utf-8" if part == "captions" else "video/mp4")
        return base64.b64decode(result["body"], validate=True)

    return clock, client, broadcast, session, call


def test_premiere_media_uses_same_window_as_programme_and_never_discloses_s3_keys(playback):
    clock, client, broadcast, _, call = playback
    for part in ["init", "captions", 0]:
        call(part, 404)
    client.get_object.assert_not_called()

    clock.return_value = START
    state = broadcast.catalog.snapshot(START)
    episode = state["live"]["episode"]
    assert episode["delivery"] == "fmp4-v1"
    assert state["archives"] == []
    assert set(episode) == {
        "title",
        "description",
        "posterObjectKey",
        "delivery",
        "episodeId",
        "version",
        "durationMs",
    }
    assert "activity-media" not in json.dumps(state)
    assert call("init") == HEADER
    assert call("captions") == TRACK
    assert call(0) == PARTS[0]
    assert call(12) == PARTS[12]
    call(13, 404)
    clock.return_value += 2_000
    assert call(13) == PARTS[13]
    clock.return_value = START + DURATION
    past = broadcast.catalog.snapshot(clock.return_value)
    assert past["live"] is None and past["archives"] == [episode]
    for i in [17, 0, 6, 7, 1, 17]:
        assert call(i) == PARTS[i]
    assert client.get_object.call_args.kwargs["Range"] == (
        f"bytes={len(MOVIE) - len(PARTS[-1])}-{len(MOVIE) - 1}"
    )
    call(18, 404)


def test_title_card_is_inside_the_broadcast_and_only_live_playback_waits(playback):
    clock, client, broadcast, _, call = playback
    first = SLOT.model_copy(update={"leadInMs": 4000})
    broadcast.catalog = Catalog(episodes=broadcast.catalog.episodes, archives=(), schedule=(first,))
    state = broadcast.catalog.snapshot
    upcoming = state(START - 1)["next"]
    assert isinstance(upcoming, dict) and upcoming["durationMs"] == DURATION + 4000
    assert state(START - 1)["live"] is None
    call(0, 404)
    call("captions", 404)
    client.get_object.assert_not_called()
    clock.return_value = START
    episode = broadcast.catalog.episode(first).playback()
    assert episode["durationMs"] == DURATION
    playing = {"startsAt": START + 4000, "episode": episode}
    assert state(START)["live"] == playing
    assert call("init") == HEADER
    assert call(0) == PARTS[0]
    clock.return_value = START + 4000
    call(13, 404)
    clock.return_value += 2000
    assert call(13) == PARTS[13]
    end = START + DURATION + 4000
    assert state(end - 1)["live"] == playing
    assert state(end - 1)["archives"] == []
    assert state(end)["archives"] == [episode]
    with pytest.raises(ValidationError):
        Scheduled.model_validate({**SLOT.model_dump(), "leadInMs": 4001})


def test_media_rejects_unsupported_parts_and_client_selected_keys(playback):
    clock, client, _, _, call = playback
    clock.return_value = START
    for item in [False, True, "0", 0.0, -1, 600, None, "whole", "bytes=0-1", [], {}]:
        call(item, 400)
    call(0, 400, key="other.mp4")
    call(0, 400, range="0-10")
    call(0, 400, edition={**EDITION, "fragmentSizes": [1, 2]})
    call(0, 404, edition={**EDITION, "version": 2})
    call(0, 404, edition={**EDITION, "episodeId": "unknown"})
    call(0, 401, token="x" * 43)
    call(0, 401, instanceId="other")
    client.get_object.assert_not_called()


@pytest.mark.parametrize("reason", ["left", "expired", "departed"])
def test_revoked_or_expired_viewers_cannot_read_even_the_header(playback, reason):
    clock, client, broadcast, session, call = playback
    clock.return_value = START
    if reason == "left":
        assert activity_handler.handler(event("leave", session), None)["statusCode"] == 200
    elif reason == "expired":
        clock.return_value += LEASE_MS
    else:
        broadcast.discord.require_connected = Mock(side_effect=Failure(403))
        clock.return_value += RECHECK_MS
        call("init", 403)
    call("init", 401)
    call("captions", 401)
    client.get_object.assert_not_called()


def test_corrupt_or_truncated_objects_never_reach_the_viewer(playback):
    clock, client, broadcast, _, call = playback
    clock.return_value = START
    entry = broadcast.catalog.episode(SLOT)
    readable = MediaStore(MOVIE, TRACK, DURATION)
    client.get_object.side_effect = readable.get_object
    readable.files[entry.subtitleObjectKey] = TRACK + b"tampered"
    call("captions", 503)
    readable.files[entry.videoObjectKey] = MOVIE[:-1]
    call(0, 503)
    readable.files[entry.videoObjectKey] = b"X" * len(MOVIE)
    call("init", 503)
    call(1, 503)
    client.get_object.side_effect = OSError()
    call("init", 503)


def test_cannot_mix_public_and_private_delivery_or_index_out_of_bounds(playback):
    _, _, broadcast, _, _ = playback
    fields = broadcast.catalog.episode(SLOT).model_dump()
    index = fields["fragmentSizes"]
    for replacements in (
        {"checksum": "a" * 64},
        {"videoObjectKey": "assets/test.mp4"},
        {"subtitleObjectKey": "assets/test.vtt"},
        {"subtitleObjectKey": "activity-media/../file.vtt"},
        {"fragmentSizes": ()},
        {"fragmentSizes": index[:-1]},
        {"fragmentSizes": (0, *index[1:])},
        {"fragmentSizes": (MAX_FRAGMENT_BYTES + 1, *index[1:])},
    ):
        with pytest.raises(ValidationError):
            Episode.model_validate({**fields, **replacements})
