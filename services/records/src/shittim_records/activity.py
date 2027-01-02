"""A single broadcast clock for every Discord Activity. All wire times are milliseconds."""

from __future__ import annotations

import hashlib
import re
import secrets
from collections.abc import Callable
from datetime import datetime
from functools import cached_property
from pathlib import Path
from typing import Annotated, Literal, NamedTuple, Protocol, Self

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator

LEASE_MS = 45_000
RECHECK_MS = 15_000
MAX_SESSION_MS = 3_600_000
NOTICE_MS = 180_000
THANKS_MS = 300_000
FRAGMENT_MS = 2_000
MAX_FRAGMENT_BYTES = 3_500_000  # Also fits the synchronous Lambda response after base64.
CAPTION_LIMIT = 256_000
Digest = Annotated[str, Field(pattern="^[a-f0-9]{64}$")]
Instance = Annotated[str, Field(pattern="^[A-Za-z0-9_-]{1,160}$")]


class Failure(Exception):
    def __init__(self, status: int, *, reason: Literal["auth", "voice"] | None = None) -> None:
        super().__init__("activity_unavailable")
        self.status = status
        self.reason = reason


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True, hide_input_in_errors=True)


class EpisodeRef(Strict):
    episodeId: str = Field(pattern="^[a-z0-9-]{1,64}$")
    version: int = Field(ge=1)

    @property
    def key(self) -> tuple[str, int]:
        return self.episodeId, self.version


class Episode(EpisodeRef):
    title: str = Field(min_length=1, max_length=80)
    description: str = Field(min_length=1, max_length=160)
    videoObjectKey: str = Field(
        pattern=r"^(assets/[a-zA-Z0-9_-]+|activity-media/[a-f0-9]{64})\.mp4$"
    )
    subtitleObjectKey: str = Field(
        pattern=r"^(assets/[a-zA-Z0-9_-]+|activity-media/[a-f0-9]{64})\.vtt$"
    )
    posterObjectKey: str = Field(pattern=r"^assets/[a-zA-Z0-9_-]+\.webp$")
    durationMs: int = Field(ge=1, le=1_200_000)
    publishedAt: AwareDatetime
    status: Literal["PUBLISHED"]
    contentType: Literal["video/mp4"]
    checksum: Digest
    # Server-side byte index of a single, immutable fragmented MP4. First element
    # is the initialization segment, then one independent fragment every 2 s.
    fragmentSizes: tuple[Annotated[int, Field(ge=1, le=MAX_FRAGMENT_BYTES)], ...] = Field(
        default=(), max_length=601, exclude_if=lambda sizes: not sizes
    )

    @model_validator(mode="after")
    def check_delivery(self) -> Self:
        if self.fragmentSizes:
            count = (self.durationMs + FRAGMENT_MS - 1) // FRAGMENT_MS
            if (
                self.videoObjectKey != f"activity-media/{self.checksum}.mp4"
                or not self.subtitleObjectKey.startswith("activity-media/")
                or len(self.fragmentSizes) != count + 1
            ):
                raise ValueError("invalid private edition or fragment index")
        elif not all(
            key.startswith("assets/") for key in (self.videoObjectKey, self.subtitleObjectKey)
        ):
            raise ValueError("missing private fragment index")
        return self

    def playback(self) -> dict[str, object]:
        if not self.fragmentSizes:
            return self.model_dump(mode="json")
        return {
            **self.model_dump(
                mode="json",
                include={
                    "episodeId",
                    "version",
                    "title",
                    "description",
                    "durationMs",
                    "posterObjectKey",
                },
            ),
            "delivery": "fmp4-v1",
        }


class Scheduled(EpisodeRef):
    scheduledAt: AwareDatetime = Field(strict=False)
    # The poster is on air while authenticated clients fetch their first GOPs.
    # No early access and no extra wait during archive playback.
    leadInMs: int = Field(default=0, ge=0, le=4_000, exclude_if=lambda ms: ms == 0)

    @field_validator("scheduledAt", mode="before")
    @classmethod
    def require_iso_time(cls, value: object) -> object:
        # Numeric strings can otherwise be parsed as Unix seconds or milliseconds.
        if not isinstance(value, datetime) and not (
            isinstance(value, str)
            and re.fullmatch(
                r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::00(?:\.000)?)?(?:Z|[+-]\d{2}:\d{2})",
                value,
            )
        ):
            raise ValueError("expected ISO date, time and offset at a minute boundary")
        return value

    @property
    def starts_at_ms(self) -> int:
        return round(self.scheduledAt.timestamp() * 1000)

    @property
    def playback_at_ms(self) -> int:
        return self.starts_at_ms + self.leadInMs


class Catalog(Strict):
    episodes: tuple[Episode, ...]
    archives: tuple[EpisodeRef, ...]
    schedule: tuple[Scheduled, ...]

    @cached_property
    def _index(self) -> dict[tuple[str, int], Episode]:
        return {episode.key: episode for episode in self.episodes}

    def episode(self, ref: EpisodeRef) -> Episode:
        return self._index[ref.key]

    @model_validator(mode="after")
    def valid_programs(self) -> Self:
        if len(self._index) != len(self.episodes) or len(set(self.archives)) != len(self.archives):
            raise ValueError("duplicate episode or archive")
        if any(ref.key not in self._index for ref in (*self.archives, *self.schedule)):
            raise ValueError("unknown episode or version")
        available_from = 0
        for slot in self.schedule:
            episode = self.episode(slot)
            start = slot.starts_at_ms
            duration = slot.leadInMs + episode.durationMs
            # A notice opens the same TV screen as /tv. Reserve the entire previous
            # closing card before that notice becomes actionable.
            if (
                slot.scheduledAt < episode.publishedAt
                or slot.scheduledAt.microsecond
                or start % 60_000
                or start - NOTICE_MS < available_from
                or (slot.leadInMs and not episode.fragmentSizes)
                or duration > 1_200_000
                or not 10**12 <= start < 10**13 - duration
            ):
                raise ValueError("invalid, unordered or overlapping broadcast window")
            available_from = start + duration + THANKS_MS
        return self

    def _airtime(
        self, now: int
    ) -> tuple[Scheduled | None, Scheduled | None, int | None, dict[tuple[str, int], Episode]]:
        live = upcoming = None
        thanks_until = None
        # Merge completed broadcasts with explicitly published archives. A repeat
        # moves the same edition to the front without exposing a future premiere.
        archives = {
            ref.key: self.episode(ref)
            for ref in self.archives
            if self.episode(ref).publishedAt.timestamp() * 1000 <= now
        }
        for slot in self.schedule:
            episode = self.episode(slot)
            start = slot.starts_at_ms
            end = slot.playback_at_ms + episode.durationMs
            if now < start:
                upcoming = slot
                break
            if now < end:
                live = slot
            else:
                archives.pop(slot.key, None)
                archives[slot.key] = episode
                if now < end + THANKS_MS:
                    thanks_until = end + THANKS_MS
        return live, upcoming, thanks_until, archives

    def snapshot(self, now: int) -> dict[str, object]:
        live, upcoming, thanks_until, archives = self._airtime(now)
        preview = None
        if upcoming:
            episode = self.episode(upcoming)
            preview = {
                "startsAt": upcoming.starts_at_ms,
                "title": episode.title,
                "description": episode.description,
                "durationMs": upcoming.leadInMs + episode.durationMs,
                "posterObjectKey": episode.posterObjectKey,
            }
        return {
            "serverTime": now,
            "live": (
                {"startsAt": live.playback_at_ms, "episode": self.episode(live).playback()}
                if live
                else None
            ),
            "next": preview,
            "thanksUntil": thanks_until,
            "archives": [item.playback() for item in reversed(archives.values())],
        }

    def resolve(self, request: Media, now: int) -> Slice:
        live, _, _, archives = self._airtime(now)
        edition = request.edition
        episode = archives.get(edition.key)
        part = request.part
        if episode is None and live and edition.key == live.key:
            # Allow bounded prebuffering during a first run. Once archived, viewers
            # can seek anywhere, including while the episode is being repeated.
            cursor = max(0, now - live.playback_at_ms)
            if isinstance(part, int) and part * FRAGMENT_MS > cursor + 24_000:
                raise Failure(404)
            episode = self.episode(live)
        if not episode or not episode.fragmentSizes:
            raise Failure(404)
        if part == "captions":
            return Slice(episode.subtitleObjectKey, 0, CAPTION_LIMIT)
        index = 0 if part == "init" else part + 1
        sizes = episode.fragmentSizes
        if index >= len(sizes):
            raise Failure(404)
        return Slice(episode.videoObjectKey, sum(sizes[:index]), sizes[index], sum(sizes))


def load_catalog() -> Catalog:
    return Catalog.model_validate_json(
        Path(__file__).with_name("assets").joinpath("activity.json").read_bytes()
    )


class Join(Strict):
    instanceId: Instance
    code: str = Field(pattern=r"^[A-Za-z0-9._~-]{1,512}$", repr=False)
    verifier: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$", repr=False)


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def participant(instance: str, user: str) -> str:
    # Scope aliases to a single Discord launch. Never persist raw Discord IDs.
    return digest(f"{instance}:{user}")


class Session(Strict):
    instanceId: Instance
    token: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$", repr=False)

    @property
    def key(self) -> str:
        return digest(f"{self.instanceId}:{self.token}")


class Media(Session):
    edition: EpisodeRef
    part: Literal["init", "captions"] | Annotated[int, Field(ge=0, lt=600)]


class Slice(NamedTuple):
    object_key: str
    offset: int
    length: int
    total: int | None = None


class Lease(Strict):
    member: Digest
    checked: int = Field(ge=0)
    deadline: int = Field(ge=0)

    @property
    def expires(self) -> int:
        return min(self.checked + LEASE_MS, self.deadline)

    def require_active(self, now: int) -> None:
        if now >= self.expires:
            raise Failure(401)


class Store(Protocol):
    def read(self, key: str) -> Lease | None: ...
    def save(self, key: str, lease: Lease, *, previous: Lease | None = None) -> bool: ...
    def delete(self, key: str) -> None: ...


class Discord(Protocol):
    def identify(self, request: Join) -> str: ...
    def require_connected(self, instance: str, member: str) -> None: ...


class Broadcast:
    def __init__(
        self, store: Store, discord: Discord, catalog: Catalog, clock: Callable[[], int]
    ) -> None:
        self.store = store
        self.discord = discord
        self.catalog = catalog
        self.clock = clock

    def join(self, request: Join) -> dict[str, object]:
        instance = request.instanceId
        member = participant(instance, self.discord.identify(request))
        self.discord.require_connected(instance, member)
        session = Session(instanceId=instance, token=secrets.token_urlsafe(32))
        now = self.clock()
        lease = Lease(member=member, checked=now, deadline=now + MAX_SESSION_MS)
        if not self.store.save(session.key, lease):
            raise Failure(409)
        return {**self.catalog.snapshot(self.clock()), "token": session.token}

    def media(self, request: Media) -> Slice:
        return self.catalog.resolve(request, self._authorize(request, leave=False))

    def sync(self, request: Session, *, leave: bool = False) -> dict[str, object]:
        now = self._authorize(request, leave=leave)
        return {} if leave else self.catalog.snapshot(now)

    def _authorize(self, request: Session, *, leave: bool) -> int:
        key = request.key
        lease = self.store.read(key)
        if lease is None:
            raise Failure(401)
        now = self.clock()
        lease.require_active(now)
        if leave:
            self.store.delete(key)
            return now
        if now - lease.checked >= RECHECK_MS:
            try:
                self.discord.require_connected(request.instanceId, lease.member)
            except Failure as error:
                if error.status == 403:
                    self.store.delete(key)
                raise
            now = self.clock()
            lease.require_active(now)
            # A concurrent departure must never be undone by a slow Discord check.
            renewed = lease.model_copy(update={"checked": now})
            if not self.store.save(key, renewed, previous=lease):
                renewed = self.store.read(key)
                if renewed is None:
                    raise Failure(401)
            now = self.clock()
            renewed.require_active(now)
        return now
