"""Offline provider for browser tests. Stdio only, with no test hooks in the bundle."""

from __future__ import annotations

import hashlib
import io
import json
import mmap
import os
import sys
import time
from contextlib import ExitStack
from datetime import UTC, datetime
from itertools import pairwise
from pathlib import Path
from typing import Any

from shittim_records import activity_handler
from shittim_records.activity import (
    Broadcast,
    Catalog,
    Episode,
    EpisodeRef,
    Failure,
    Join,
    Lease,
    Scheduled,
    load_catalog,
    participant,
)


class Sessions:
    def __init__(self) -> None:
        self.items: dict[str, Lease] = {}
        self.writes = 0

    def read(self, key: str) -> Lease | None:
        return self.items.get(key)

    def save(self, key: str, lease: Lease, *, previous: Lease | None = None) -> bool:
        if previous != self.read(key):
            return False
        self.writes += 1
        self.items[key] = Lease.model_validate_json(lease.model_dump_json())
        return True

    def delete(self, key: str) -> None:
        self.writes += 1
        self.items.pop(key, None)


class Participants:
    def __init__(self) -> None:
        self.users = {f"viewer{i}" for i in range(12)}

    def identify(self, request: Join) -> str:
        return request.code

    def require_connected(self, instance: str, member: str) -> None:
        if instance == "outside" or not any(participant(instance, u) == member for u in self.users):
            raise Failure(403)
        if instance == "wrong-voice":
            raise Failure(403, reason="voice")


def event(path: str, body: dict[str, Any]) -> dict[str, Any]:
    return {
        "version": "2.0",
        "routeKey": f"POST /activity/api/{path}",
        "headers": {"content-type": "application/json"},
        "body": json.dumps(body),
    }


def archive_only() -> Catalog:
    ref = EpisodeRef(episodeId="christmas", version=1)
    return Catalog(episodes=(load_catalog().episode(ref),), archives=(ref,), schedule=())


class MediaStore:
    """Serve local byte ranges over stdio without putting a film in the static site."""

    def __init__(self, movie: bytes | mmap.mmap, track: bytes, duration: int):
        offsets = [0]
        cursor = 0
        while cursor < len(movie):
            size = int.from_bytes(movie[cursor : cursor + 4], "big")
            if size < 8:
                raise ValueError("invalid MP4 box")
            if movie[cursor + 4 : cursor + 8] == b"moof":
                offsets.append(cursor)
            cursor += size
        offsets.append(cursor)
        checksum = hashlib.sha256(movie).hexdigest()
        video = f"activity-media/{checksum}.mp4"
        captions = f"activity-media/{hashlib.sha256(track).hexdigest()}.vtt"
        self.files: dict[str, bytes | mmap.mmap] = {video: movie, captions: track}
        ref = EpisodeRef(episodeId="sample", version=1)
        episode = Episode.model_validate(
            {
                **archive_only().episodes[0].model_dump(),
                **ref.model_dump(),
                "title": "映像試験",
                "videoObjectKey": video,
                "subtitleObjectKey": captions,
                "durationMs": duration,
                "checksum": checksum,
                "fragmentSizes": tuple(b - a for a, b in pairwise(offsets)),
            }
        )
        self.catalog = Catalog(episodes=(episode,), archives=(ref,), schedule=())

    def get_object(self, *, Bucket: str, Key: str, Range: str) -> dict[str, Any]:
        assert Bucket == "fixture"
        data = self.files[Key]
        a, b = map(int, Range.removeprefix("bytes=").split("-"))
        payload = data[a : b + 1]
        return {
            "Body": io.BytesIO(payload),
            "ContentRange": f"bytes {a}-{a + len(payload) - 1}/{len(data)}",
            "ContentLength": len(payload),
        }


def rehearsal(folder: Path, slot: Scheduled, stack: ExitStack) -> MediaStore:
    """Use the shipping edition only after checking both hashes and every range."""
    episode = load_catalog().episode(slot)
    if not episode.fragmentSizes:
        raise ValueError("Choose a private slot for the local rehearsal")
    movie = stack.enter_context((folder / f"{episode.episodeId}.mp4").open("rb"))
    if os.fstat(movie.fileno()).st_size != sum(episode.fragmentSizes):
        raise ValueError("Unexpected movie length")
    data = stack.enter_context(mmap.mmap(movie.fileno(), 0, access=mmap.ACCESS_READ))
    captions = (folder / f"{episode.episodeId}.vtt").read_bytes()
    store = MediaStore(data, captions, episode.durationMs)
    if (
        set(store.files) != {episode.videoObjectKey, episode.subtitleObjectKey}
        or store.catalog.episodes[0].fragmentSizes != episode.fragmentSizes
    ):
        raise ValueError("The local edition differs from the timetable")
    store.catalog = Catalog(episodes=(episode,), archives=(), schedule=(slot,))
    return store


def schedule_repeat(broadcast: Broadcast, delay: int | None, lead: int = 0) -> None:
    # Only tests can put a boundary at an arbitrary millisecond. Keep the real
    # clock and session deadlines running when jumping between scenes.
    schedule = ()
    if delay is not None:
        ref = broadcast.catalog.episodes[0]
        slot = Scheduled(
            episodeId=ref.episodeId,
            version=ref.version,
            scheduledAt=datetime.fromtimestamp((broadcast.clock() + delay) / 1000, UTC),
            leadInMs=lead,
        )
        schedule = (slot,)
    broadcast.catalog = broadcast.catalog.model_copy(update={"schedule": schedule})


def serve(stack: ExitStack) -> None:
    from unittest.mock import patch

    store = None
    premiere = None
    if "--fragments" in sys.argv:
        path = Path("../../apps/records-web/e2e/fixtures/range.mp4")
        store = MediaStore(
            path.read_bytes(), b"WEBVTT\n\n00:00.000 --> 00:36.000\nTest CC\n", 36_000
        )
    elif "--rehearsal" in sys.argv:
        if os.environ.get("CI") or os.environ.get("ACTIVITY_BENCHMARK") != "1":
            raise ValueError("Private playback measurement is local only")
        premiere = load_catalog().schedule[int(os.environ.get("ACTIVITY_SLOT", "0"))]
        store = rehearsal(Path(os.environ["ACTIVITY_MEDIA_DIR"]), premiere, stack)
    broadcast = Broadcast(
        Sessions(),
        Participants(),
        store.catalog if store else archive_only(),
        lambda: time.time_ns() // 1_000_000,
    )
    with (
        patch.object(activity_handler, "service", return_value=broadcast),
        patch.object(activity_handler, "_s3", return_value=store),
        patch.dict(os.environ, MEDIA_BUCKET_NAME="fixture"),
    ):
        print("ready", flush=True)
        for line in sys.stdin:
            request = json.loads(line)
            if request["path"] == "fixture":
                body = request["body"]
                lead = premiere.leadInMs if premiere else body.get("leadInMs", 0)
                schedule_repeat(broadcast, body["startsInMs"], lead)
                episode = broadcast.catalog.episodes[0]
                timing = {
                    "leadInMs": lead,
                    "durationMs": episode.durationMs,
                    "fragments": max(0, len(episode.fragmentSizes) - 1),
                }
                response = {"statusCode": 200, "headers": {}, "body": json.dumps(timing)}
            else:
                response = activity_handler.handler(event(request["path"], request["body"]), None)
            print(json.dumps(response), flush=True)


if __name__ == "__main__":
    with ExitStack() as resources:
        serve(resources)
