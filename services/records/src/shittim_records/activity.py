"""Server-authoritative WATCH_PARTY timeline. All times and positions are milliseconds."""

from __future__ import annotations

import hashlib
import secrets
import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Literal, Protocol, Self

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

LEASE_MS = 45_000
RECHECK_MS = 15_000
MAX_SESSION_MS = 3_600_000
MAX_VIEWERS = 50
Digest = Annotated[str, Field(pattern="^[a-f0-9]{64}$")]
Instance = Annotated[str, Field(pattern="^[A-Za-z0-9_-]{1,160}$")]
Position = Annotated[int, Field(ge=0, le=1_200_000)]


class Failure(Exception):
    def __init__(self, status: int, *, reason: Literal["auth", "voice"] | None = None) -> None:
        super().__init__("activity_unavailable")
        self.status = status
        self.reason = reason


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True, hide_input_in_errors=True)


class Episode(Strict):
    episodeId: str = Field(pattern="^[a-z0-9-]{1,64}$")
    version: int = Field(ge=1)
    title: str = Field(min_length=1, max_length=80)
    description: str = Field(min_length=1, max_length=160)
    videoObjectKey: str = Field(pattern=r"^assets/[\w-]+\.mp4$")
    subtitleObjectKey: str = Field(pattern=r"^assets/[\w-]+\.vtt$")
    posterObjectKey: str = Field(pattern=r"^assets/[\w-]+\.webp$")
    durationMs: int = Field(ge=1, le=1_200_000)
    publishedAt: AwareDatetime
    status: Literal["PUBLISHED"]
    contentType: Literal["video/mp4"]
    checksum: Digest


def load_episode() -> Episode:
    return Episode.model_validate_json(
        Path(__file__).with_name("assets").joinpath("activity.json").read_bytes()
    )


class Exchange(Strict):
    code: str = Field(pattern=r"^[A-Za-z0-9._~-]{1,512}$", repr=False)
    verifier: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$", repr=False)


class Join(Strict):
    instanceId: Instance
    accessToken: str = Field(pattern=r"^[A-Za-z0-9._~-]{1,512}$", repr=False)


class Session(Strict):
    instanceId: Instance
    token: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$", repr=False)


class Control(Session):
    revision: int = Field(ge=1)
    action: Literal["play", "pause", "seek", "restart"]
    positionMs: Position | None = None

    @model_validator(mode="after")
    def validate_target(self) -> Self:
        if (self.action == "seek") != (self.positionMs is not None):
            raise ValueError("invalid seek")
        return self


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def participant(instance: str, user: str) -> str:
    # Scope aliases to a single Discord launch. Never persist raw Discord IDs.
    return digest(f"{instance}:{user}")


@dataclass(frozen=True, slots=True)
class Presence:
    """Discord verifies both the Activity membership and the caller's current call."""

    members: frozenset[str]
    voice_digest: str

    @classmethod
    def in_voice(cls, instance: str, voice_id: str, members: frozenset[str]) -> Self:
        return cls(members, digest(f"voice:{instance}:{voice_id}"))


class Viewer(Strict):
    member: Digest
    token_hash: Digest
    seat: int = Field(ge=1)
    checked: int = Field(ge=0)
    deadline: int = Field(ge=0)

    def active(self, now: int) -> bool:
        return now < min(self.checked + LEASE_MS, self.deadline)


class Room(Strict):
    episode_id: str
    version: int
    voice_digest: Digest
    revision: int = Field(ge=1)
    viewers: tuple[Viewer, ...] = Field(min_length=1, max_length=MAX_VIEWERS)
    state: Literal["waiting", "paused", "playing", "ended"] = "waiting"
    anchor: Position = 0
    anchored_at: int = Field(ge=0)
    last_control: int = 0

    @model_validator(mode="after")
    def unique_viewers(self) -> Self:
        if any(
            len({getattr(v, key) for v in self.viewers}) != len(self.viewers)
            for key in ("seat", "member", "token_hash")
        ):
            raise ValueError("ambiguous viewer")
        return self

    def position(self, now: int, duration: int) -> int:
        elapsed = max(0, now - self.anchored_at) if self.state == "playing" else 0
        return min(self.anchor + elapsed, duration)

    def control(self, command: Control, now: int, duration: int) -> Room:
        if command.revision != self.revision:
            raise Failure(409)
        if now - self.last_control < 200:
            raise Failure(429)
        position = self.position(now, duration)
        running = self.state == "playing" and position < duration
        if command.action == "restart":
            position, running = 0, True
        elif command.action == "seek":
            if command.positionMs is None or command.positionMs > duration:
                raise Failure(400)
            position = command.positionMs
        elif command.action == "play":
            if running or position == duration:
                raise Failure(409)
            running = True
        else:
            if not running:
                raise Failure(409)
            running = False
        return self.model_copy(
            update={
                "revision": self.revision + 1,
                "last_control": now,
                "state": "ended" if position == duration else "playing" if running else "paused",
                "anchor": position,
                "anchored_at": now,
            }
        )


class Store(Protocol):
    def read(self, key: str) -> tuple[str | None, Room | None]: ...
    def replace(self, key: str, tag: str | None, room: Room | None) -> bool: ...


class Discord(Protocol):
    def exchange(self, request: Exchange) -> str: ...
    def identify(self, access_token: str) -> str: ...
    def connected(self, instance: str, member: str) -> Presence: ...


class WatchParty:
    def __init__(
        self, store: Store, discord: Discord, episode: Episode, clock: Callable[[], int]
    ) -> None:
        self.store = store
        self.discord = discord
        self.episode = episode
        self.clock = clock

    def _snapshots(self, key: str) -> Iterator[tuple[str | None, Room | None]]:
        # Only advance after a conditional write lost a race. Spread simultaneous
        # joins/heartbeats without repeating the Discord requests.
        for attempt in range(8):
            if attempt:
                time.sleep(secrets.randbelow(attempt * 5) / 1000)
            yield self.store.read(key)

    def join(self, request: Join) -> dict[str, object]:
        instance = request.instanceId
        member = participant(instance, self.discord.identify(request.accessToken))
        presence = self.discord.connected(instance, member)
        if member not in presence.members:
            raise Failure(403)
        token = secrets.token_urlsafe(32)
        key = digest(instance)
        for tag, room in self._snapshots(key):
            now = self.clock()
            # Other joiners may have arrived since Discord took this snapshot.
            viewers = self._current(room, now)
            if viewers and room:
                # One text channel can have people in different calls. The first
                # successful conditional join binds the room until everyone leaves.
                if room.voice_digest != presence.voice_digest:
                    raise Failure(403, reason="voice")
                self._check_episode(room)
            current = next((v for v in viewers if v.member == member), None)
            viewer = Viewer(
                member=member,
                token_hash=digest(token),
                seat=current.seat if current else max((v.seat for v in viewers), default=0) + 1,
                checked=now,
                deadline=now + MAX_SESSION_MS,
            )
            if not viewers or room is None:
                room = Room(
                    episode_id=self.episode.episodeId,
                    version=self.episode.version,
                    voice_digest=presence.voice_digest,
                    revision=1,
                    viewers=(viewer,),
                    anchored_at=now,
                )
            else:
                if current:
                    viewers = tuple(viewer if v == current else v for v in viewers)
                elif len(viewers) < MAX_VIEWERS:
                    viewers += (viewer,)
                else:
                    raise Failure(429)
                room = room.model_copy(update={"revision": room.revision + 1, "viewers": viewers})
            if self.store.replace(key, tag, room):
                return {
                    **self._snapshot(room, viewer),
                    "token": token,
                    "episode": self.episode.model_dump(mode="json"),
                }
        raise Failure(409)

    def sync(self, request: Session, *, leave: bool = False) -> dict[str, object]:
        key = digest(request.instanceId)
        token_hash = digest(request.token)
        departed: frozenset[Viewer] | None = None
        for tag, room in self._snapshots(key):
            now = self.clock()
            if room is None:
                raise Failure(401)
            self._check_episode(room)
            viewer = next(
                (v for v in room.viewers if secrets.compare_digest(v.token_hash, token_hash)), None
            )
            if viewer is None:
                raise Failure(403)
            if not viewer.active(now):
                raise Failure(401)
            command = isinstance(request, Control)
            if command and request.revision != room.revision:
                raise Failure(409)
            if command and viewer != self._current(room, now)[0]:
                raise Failure(403)
            if command and now - room.last_control < 200:
                raise Failure(429)
            if not leave and (command or now - viewer.checked >= RECHECK_MS):
                if departed is None:
                    try:
                        presence = self.discord.connected(request.instanceId, viewer.member)
                        if viewer.member not in presence.members:
                            raise Failure(403)
                        if presence.voice_digest != room.voice_digest:
                            raise Failure(403, reason="voice")
                    except Failure as error:
                        if error.status != 403:
                            raise
                        self._remove(key, viewer)
                        raise
                    # A retry may see a newer join or check for the same member.
                    # Only revoke the exact records observed before asking Discord.
                    departed = frozenset(
                        v for v in room.viewers if v.member not in presence.members
                    )
                now = self.clock()
                if not viewer.active(now):
                    raise Failure(401)
            viewers = self._current(room, now, departed)
            if leave:
                viewers = tuple(v for v in viewers if v != viewer)
            if departed is not None:
                viewers = tuple(
                    v.model_copy(update={"checked": now}) if v == viewer else v for v in viewers
                )
            updated = room.model_copy(update={"viewers": viewers})
            if command:
                if not viewers or viewers[0].member != viewer.member:
                    raise Failure(403)
                updated = updated.control(request, now, self.episode.durationMs)
            elif len(viewers) != len(room.viewers):
                updated = updated.model_copy(update={"revision": room.revision + 1})
            if room == updated or self.store.replace(key, tag, updated if viewers else None):
                return {} if leave else self._snapshot(updated, viewer)
        raise Failure(409)

    def _remove(self, key: str, viewer: Viewer) -> None:
        for tag, room in self._snapshots(key):
            if not room or viewer not in room.viewers:
                return
            remaining = tuple(v for v in room.viewers if v != viewer)
            updated = room.model_copy(update={"viewers": remaining, "revision": room.revision + 1})
            if self.store.replace(key, tag, updated if remaining else None):
                return

    def _check_episode(self, room: Room) -> None:
        if (room.episode_id, room.version) != (self.episode.episodeId, self.episode.version):
            raise Failure(410)

    @staticmethod
    def _current(
        room: Room | None, now: int, departed: frozenset[Viewer] | None = None
    ) -> tuple[Viewer, ...]:
        if not room:
            return ()
        return tuple(
            v for v in room.viewers if v.active(now) and (departed is None or v not in departed)
        )

    def _snapshot(self, room: Room, viewer: Viewer) -> dict[str, object]:
        now = self.clock()
        duration = self.episode.durationMs
        ended = room.position(now, duration) == duration
        return {
            "revision": room.revision,
            "serverTime": now,
            "playbackState": "ended" if ended else room.state,
            "anchorPosition": duration if ended else room.anchor,
            "anchorServerTime": room.anchored_at,
            "viewerCount": len(room.viewers),
            "hostSeat": room.viewers[0].seat,
            "seat": viewer.seat,
        }
