"""Offline provider for browser tests. Stdio only, with no test hooks in the bundle."""

from __future__ import annotations

import json
import sys
import time
from datetime import UTC, datetime
from typing import Any

from shittim_records import activity_handler
from shittim_records.activity import (
    Broadcast,
    Catalog,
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


def schedule_repeat(broadcast: Broadcast, delay: int | None) -> None:
    # Only tests can put a boundary at an arbitrary millisecond. Keep the real
    # clock and session deadlines running when jumping between scenes.
    schedule = ()
    if delay is not None:
        ref = broadcast.catalog.archives[0]
        slot = Scheduled(
            episodeId=ref.episodeId,
            version=ref.version,
            scheduledAt=datetime.fromtimestamp((broadcast.clock() + delay) / 1000, UTC),
        )
        schedule = (slot,)
    broadcast.catalog = broadcast.catalog.model_copy(update={"schedule": schedule})


if __name__ == "__main__":
    from unittest.mock import patch

    broadcast = Broadcast(
        Sessions(), Participants(), archive_only(), lambda: time.time_ns() // 1_000_000
    )
    with patch.object(activity_handler, "service", return_value=broadcast):
        print("ready", flush=True)
        for line in sys.stdin:
            request = json.loads(line)
            if request["path"] == "fixture":
                schedule_repeat(broadcast, request["body"]["startsInMs"])
                response = {"statusCode": 200, "headers": {}, "body": "{}"}
            else:
                response = activity_handler.handler(event(request["path"], request["body"]), None)
            print(json.dumps(response), flush=True)
