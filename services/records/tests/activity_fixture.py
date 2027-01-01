"""Offline provider for browser tests. Stdio only, with no test hooks in the bundle."""

from __future__ import annotations

import json
import sys
import time
from typing import Any

from shittim_records import activity_handler
from shittim_records.activity import (
    Exchange,
    Failure,
    Presence,
    Room,
    WatchParty,
    load_episode,
    participant,
)


class Rooms:
    def __init__(self) -> None:
        self.items: dict[str, tuple[str, Room]] = {}
        self.writes = 0

    def read(self, key: str) -> tuple[str | None, Room | None]:
        return self.items.get(key, (None, None))

    def replace(self, key: str, tag: str | None, room: Room | None) -> bool:
        if tag != self.read(key)[0]:
            return False
        self.writes += 1
        if room:
            self.items[key] = str(self.writes), Room.model_validate_json(room.model_dump_json())
        else:
            self.items.pop(key)
        return True


class Participants:
    def __init__(self) -> None:
        self.users = {f"viewer{i}" for i in range(12)}
        self.voices: dict[str, str] = {}

    def exchange(self, request: Exchange) -> str:
        return request.code

    def identify(self, access_token: str) -> str:
        return access_token

    def connected(self, instance: str, member: str) -> Presence:
        present = frozenset(participant(instance, u) for u in self.users)
        if member not in present or instance == "outside":
            raise Failure(403)
        return Presence.in_voice(instance, self.voices.get(member, "call"), present)


def event(path: str, body: dict[str, Any]) -> dict[str, Any]:
    return {
        "version": "2.0",
        "routeKey": f"POST /activity/api/{path}",
        "headers": {"content-type": "application/json"},
        "body": json.dumps(body),
    }


if __name__ == "__main__":
    from unittest.mock import patch

    participants = Participants()
    participants.voices[participant("main-chat", "viewer1")] = "other-call"
    party = WatchParty(Rooms(), participants, load_episode(), lambda: time.time_ns() // 1_000_000)
    with patch.object(activity_handler, "service", return_value=party):
        print("ready", flush=True)
        for line in sys.stdin:
            request = json.loads(line)
            response = activity_handler.handler(event(request["path"], request["body"]), None)
            print(json.dumps(response), flush=True)
