"""Authenticated Records read model and signed pagination cursors."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
from collections.abc import Callable
from dataclasses import asdict, dataclass
from datetime import UTC, datetime, timedelta
from time import monotonic
from typing import Any, Literal, Protocol, cast

from pydantic import AwareDatetime, TypeAdapter, ValidationError
from shittim_chest.adapters.dynamodb.composite_ballot import decode_composite_ballot
from shittim_chest.adapters.dynamodb.serializer import DynamoItem, deserialize_debate_image
from shittim_chest.domain.attachments import DebateImage, validate_images

from shittim_records.contracts import (
    AffectionRankingEntry,
    AffectionRankingsResponse,
    CostBreakdown,
    CostConversion,
    CostPeriod,
    CostsResponse,
    ImageAvatarRef,
    NextOpenAISubscriptionCredit,
    ParticipantAffectionRanking,
    ParticipantSlot,
    PlaceholderAvatarRef,
    RankingEntry,
    RankingsResponse,
    RecordDetailResponse,
    RecordFollowUpItem,
    RecordFollowUpsResponse,
    RecordListItem,
    RecordListResponse,
    RecordRequestersResponse,
    RecordSearchRequest,
    RecordSyncIndexResponse,
    RecordSyncReference,
    RequesterAffectionParticipant,
    RequesterAffectionRanking,
    RequesterAffectionRankingsResponse,
    RequesterSummary,
)
from shittim_records.costs import (
    CostDataInvalid,
    OpenAISubscription,
    StoredDailyCost,
    StoredDailyRate,
    build_cost_view,
)
from shittim_records.ogp import RecordPreview
from shittim_records.winner_art_metadata import SEXUAL_MODERATION_FALLBACK, winner_art_size

CURSOR_TTL = timedelta(hours=1)
RECORD_ID_LENGTH = 43
SEARCH_MAX_EVALUATED = 250
SEARCH_MAX_QUERY_PAGES = 5
SEARCH_WORK_SECONDS = 5.0
PARTICIPANT_SLOTS: tuple[ParticipantSlot, ...] = (
    "participant-a",
    "participant-b",
    "participant-c",
)
PARTICIPANT_AVATAR_ASSET_KEYS: dict[ParticipantSlot, str] = {
    slot: f"participants/{slot}/avatar.webp" for slot in PARTICIPANT_SLOTS
}
FallbackVariant = Literal["cyan", "pink", "lavender"]
SortOrder = Literal["newest", "oldest"]


class ReadFailure(RuntimeError):
    """Stable public read failure with an HTTP status mapping."""

    def __init__(self, code: str, status: int) -> None:
        self.code = code
        self.status = status
        super().__init__(code)


@dataclass(frozen=True, slots=True)
class ListQuery:
    limit: int = 12
    sort: SortOrder = "newest"
    winner: ParticipantSlot | None = None
    cursor: str | None = None
    sync_index: bool = False


@dataclass(frozen=True, slots=True)
class AffectionRankingQuery:
    limit: int = 50
    cursor: str | None = None
    view: Literal["participants", "requesters"] = "participants"


@dataclass(frozen=True, slots=True)
class ArchivePage:
    items: tuple[DynamoItem, ...]
    last_evaluated_key: DynamoItem | None
    index_name: Literal["gsi1", "gsi2"]


@dataclass(frozen=True, slots=True)
class RequesterProfile:
    display_name: str
    avatar_asset_key: str | None
    updated_at: str | None = None


class RecordsReader(Protocol):
    def list_meta(
        self,
        *,
        limit: int,
        sort: SortOrder,
        winner: ParticipantSlot | None,
        exclusive_start_key: DynamoItem | None,
    ) -> ArchivePage: ...

    def load_record(self, *, record_id: str) -> tuple[DynamoItem, ...]: ...

    def follow_up_parents(self, record_ids: tuple[str, ...]) -> frozenset[str]: ...

    def load_follow_ups(
        self, record_id: str, *, after: str | None
    ) -> tuple[tuple[DynamoItem, ...], str | None]: ...

    def load_record_meta(self, record_id: str) -> DynamoItem | None: ...

    def has_follow_up_source(self, record_id: str) -> bool: ...

    def load_ranking_snapshots(self) -> tuple[DynamoItem, ...]: ...

    def load_affection_ranking_pointer(self) -> DynamoItem | None: ...

    def load_affection_ranking_generation(
        self, *, generation_id: str, view: Literal["participants", "requesters"] = "participants"
    ) -> DynamoItem | None: ...

    def load_affection_ranking_pages(
        self,
        *,
        generation_id: str,
        page_indices: tuple[int, ...],
        view: Literal["participants", "requesters"] = "participants",
    ) -> tuple[DynamoItem, ...]: ...

    def load_cost_ledger(
        self,
    ) -> tuple[tuple[StoredDailyCost, ...], tuple[StoredDailyRate, ...]]: ...

    def load_openai_subscription(self) -> OpenAISubscription | None: ...

    def load_profiles(self, *, requester_keys: tuple[str, ...]) -> dict[str, RequesterProfile]: ...

    def avatar_url(self, *, asset_key: str) -> str: ...

    def attachment_url(self, image: DebateImage, *, thumbnail: bool = False) -> str: ...

    def winner_illustration_url(self, *, record_id: str, version: str) -> str: ...


class CursorCodec:
    """HMAC-bind a cursor to its complete list query."""

    def __init__(self, key: bytes) -> None:
        if len(key) < 32:
            raise ValueError("cursor key must contain at least 32 bytes")
        self._key = key

    def encode(
        self,
        *,
        query: ListQuery,
        index_name: str,
        last_evaluated_key: DynamoItem,
        now: datetime,
    ) -> str:
        expected_index = "gsi2" if query.winner else "gsi1"
        if index_name != expected_index:
            raise ReadFailure("CURSOR_INVALID", 400)
        try:
            cursor_key = _validate_cursor_key(last_evaluated_key, index_name=index_name)
        except ValueError:
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503) from None
        payload = {
            "version": 2,
            "index": index_name,
            "limit": query.limit,
            "sort": query.sort,
            "winner": query.winner,
            "expires_at": int((_utc(now) + CURSOR_TTL).timestamp()),
            "last_evaluated_key": cursor_key,
        }
        if query.sync_index:
            payload["version"] = 3
            payload["kind"] = "sync-index"
        return self._encode_payload(payload, scope="cursor")

    def decode(self, *, query: ListQuery, now: datetime) -> tuple[str, DynamoItem]:
        payload = self._decode_payload(query.cursor, scope="cursor")
        expected_fields = {
            "version",
            "index",
            "limit",
            "sort",
            "winner",
            "expires_at",
            "last_evaluated_key",
        }
        if query.sync_index:
            expected_fields.add("kind")
        if not isinstance(payload, dict) or set(payload) != expected_fields:
            raise ReadFailure("CURSOR_INVALID", 400)
        expected_index = "gsi2" if query.winner else "gsi1"
        if (
            payload["version"] != (3 if query.sync_index else 2)
            or (query.sync_index and payload["kind"] != "sync-index")
            or payload["index"] != expected_index
            or payload["limit"] != query.limit
            or payload["sort"] != query.sort
            or payload["winner"] != query.winner
            or isinstance(payload["expires_at"], bool)
            or not isinstance(payload["expires_at"], int)
            or payload["expires_at"] <= int(_utc(now).timestamp())
        ):
            raise ReadFailure("CURSOR_INVALID", 400)
        try:
            key = _validate_cursor_key(
                payload["last_evaluated_key"],
                index_name=expected_index,
            )
        except ValueError:
            raise ReadFailure("CURSOR_INVALID", 400) from None
        return expected_index, key

    def encode_position(self, position: str, *, scope: str, now: datetime) -> str:
        """Sign a position with a server-selected scope kept outside the public payload."""
        return self._encode_payload(
            {"position": position, "expires_at": int((_utc(now) + CURSOR_TTL).timestamp())},
            scope=f"position:{scope}",
        )

    def decode_position(self, cursor: str, *, scope: str, now: datetime) -> str:
        payload = self._decode_payload(cursor, scope=f"position:{scope}")
        if (
            set(payload) != {"position", "expires_at"}
            or not isinstance(payload["position"], str)
            or type(payload["expires_at"]) is not int
            or payload["expires_at"] <= int(_utc(now).timestamp())
        ):
            raise ReadFailure("CURSOR_INVALID", 400)
        return payload["position"]

    def _encode_payload(self, payload: dict[str, Any], *, scope: str) -> str:
        encoded = _base64url(_canonical(payload))
        return f"{encoded}.{self._signature(encoded, scope=scope)}"

    def _decode_payload(self, cursor: str | None, *, scope: str) -> dict[str, Any]:
        if not cursor or len(cursor) > 4096:
            raise ReadFailure("CURSOR_INVALID", 400)
        try:
            encoded, signature = cursor.split(".", 1)
            if not hmac.compare_digest(signature, self._signature(encoded, scope=scope)):
                raise ValueError
            payload = json.loads(_decode_base64url(encoded))
            if not isinstance(payload, dict):
                raise ValueError
        except ValueError:
            raise ReadFailure("CURSOR_INVALID", 400) from None
        return payload

    def _signature(self, encoded: str, *, scope: str) -> str:
        return self.sign_message(domain=scope, value=encoded)

    def sign_message(self, *, domain: str, value: str) -> str:
        """Sign a domain-separated Records message with the cursor key."""
        from cryptography.hazmat.primitives import hashes
        from cryptography.hazmat.primitives.hmac import HMAC

        signature = HMAC(self._key, hashes.SHA256())
        signature.update(f"records:{domain}:{value}".encode())
        return _base64url(signature.finalize())

    def encode_filtered(
        self,
        *,
        kind: Literal["search", "requesters"],
        criteria: dict[str, Any],
        index_name: str,
        last_evaluated_key: DynamoItem,
        now: datetime,
    ) -> str:
        try:
            key = _validate_cursor_key(last_evaluated_key, index_name=index_name)
        except ValueError:
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503) from None
        payload = {
            "version": 1,
            "kind": kind,
            "index": index_name,
            "criteria": self._criteria_fingerprint(criteria),
            "expires_at": int((_utc(now) + CURSOR_TTL).timestamp()),
            "last_evaluated_key": key,
        }
        encoded = _base64url(_canonical(payload))
        signature = _base64url(
            hmac.new(
                self._key, f"records:filtered-cursor:{encoded}".encode(), hashlib.sha256
            ).digest()
        )
        return f"{encoded}.{signature}"

    def decode_filtered(
        self,
        *,
        kind: Literal["search", "requesters"],
        criteria: dict[str, Any],
        index_name: str,
        cursor: str,
        now: datetime,
    ) -> DynamoItem:
        if not cursor or len(cursor) > 4096:
            raise ReadFailure("CURSOR_INVALID", 400)
        try:
            encoded, signature = cursor.split(".", 1)
            expected = _base64url(
                hmac.new(
                    self._key, f"records:filtered-cursor:{encoded}".encode(), hashlib.sha256
                ).digest()
            )
            if not hmac.compare_digest(signature, expected):
                raise ValueError
            payload = json.loads(_decode_base64url(encoded))
            if (
                not isinstance(payload, dict)
                or set(payload)
                != {"version", "kind", "index", "criteria", "expires_at", "last_evaluated_key"}
                or payload["version"] != 1
                or payload["kind"] != kind
                or payload["index"] != index_name
                or payload["criteria"] != self._criteria_fingerprint(criteria)
                or isinstance(payload["expires_at"], bool)
                or not isinstance(payload["expires_at"], int)
                or payload["expires_at"] <= int(_utc(now).timestamp())
            ):
                raise ValueError
            return _validate_cursor_key(payload["last_evaluated_key"], index_name=index_name)
        except UnicodeDecodeError, ValueError, json.JSONDecodeError:
            raise ReadFailure("CURSOR_INVALID", 400) from None

    def _criteria_fingerprint(self, criteria: dict[str, Any]) -> str:
        # A keyed fingerprint prevents readable cursors exposing names or low-entropy terms.
        return _base64url(
            hmac.new(
                self._key, b"records:search-criteria:" + _canonical(criteria), hashlib.sha256
            ).digest()
        )

    def encode_affection(
        self,
        *,
        generation_id: str,
        offset: int,
        limit: int,
        now: datetime,
        expires_at: int | None = None,
        view: Literal["participants", "requesters"] = "participants",
    ) -> str:
        if not _is_generation_id(generation_id) or offset < 0 or not 1 <= limit <= 50:
            raise ReadFailure("CURSOR_INVALID", 400)
        current_timestamp = int(_utc(now).timestamp())
        effective_expiry = (
            int((_utc(now) + CURSOR_TTL).timestamp()) if expires_at is None else expires_at
        )
        if (
            isinstance(effective_expiry, bool)
            or not isinstance(effective_expiry, int)
            or effective_expiry <= current_timestamp
        ):
            raise ReadFailure("CURSOR_INVALID", 400)
        payload = {
            "version": 1,
            "kind": "affection-requesters" if view == "requesters" else "affection",
            "generation": generation_id,
            "offset": offset,
            "limit": limit,
            "expires_at": effective_expiry,
        }
        encoded = _base64url(_canonical(payload))
        signature = _base64url(
            hmac.new(
                self._key,
                f"records:affection-cursor:{encoded}".encode(),
                hashlib.sha256,
            ).digest()
        )
        return f"{encoded}.{signature}"

    def decode_affection(
        self,
        *,
        cursor: str,
        limit: int,
        now: datetime,
        view: Literal["participants", "requesters"] = "participants",
    ) -> tuple[str, int, int]:
        if not cursor or len(cursor) > 4096:
            raise ReadFailure("CURSOR_INVALID", 400)
        try:
            encoded, signature = cursor.split(".", 1)
            expected = _base64url(
                hmac.new(
                    self._key,
                    f"records:affection-cursor:{encoded}".encode(),
                    hashlib.sha256,
                ).digest()
            )
            if not hmac.compare_digest(signature, expected):
                raise ValueError
            payload = json.loads(_decode_base64url(encoded))
        except UnicodeDecodeError, ValueError, json.JSONDecodeError:
            raise ReadFailure("CURSOR_INVALID", 400) from None
        if (
            not isinstance(payload, dict)
            or set(payload) != {"version", "kind", "generation", "offset", "limit", "expires_at"}
            or payload["version"] != 1
            or payload["kind"] != ("affection-requesters" if view == "requesters" else "affection")
            or not _is_generation_id(payload["generation"])
            or isinstance(payload["offset"], bool)
            or not isinstance(payload["offset"], int)
            or payload["offset"] < 0
            or payload["limit"] != limit
            or isinstance(payload["expires_at"], bool)
            or not isinstance(payload["expires_at"], int)
            or payload["expires_at"] <= int(_utc(now).timestamp())
        ):
            raise ReadFailure("CURSOR_INVALID", 400)
        return payload["generation"], payload["offset"], payload["expires_at"]


class RecordsReadService:
    """Map immutable Archive v1 items to the public Records API."""

    def __init__(
        self,
        *,
        reader: RecordsReader,
        cursor_codec: CursorCodec,
        public_origin: str | None = None,
        search_clock: Callable[[], float] = monotonic,
        follow_ups_enabled: bool = False,
    ) -> None:
        self._reader = reader
        self._cursor_codec = cursor_codec
        self._public_origin = public_origin
        self._search_clock = search_clock
        self._follow_ups_enabled = follow_ups_enabled

    def list_records(
        self, *, query: ListQuery, now: datetime, include_follow_ups: bool = False
    ) -> RecordListResponse:
        query = validate_list_query(query)
        expected_index = "gsi2" if query.winner else "gsi1"
        start_key: DynamoItem | None = None
        if query.cursor:
            cursor_index, start_key = self._cursor_codec.decode(query=query, now=now)
            if cursor_index != expected_index:
                raise ReadFailure("CURSOR_INVALID", 400)
        page = self._reader.list_meta(
            limit=query.limit,
            sort=query.sort,
            winner=query.winner,
            exclusive_start_key=start_key,
        )
        if page.index_name != expected_index:
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        for item in page.items:
            _validate_list_projection(
                item,
                index_name=page.index_name,
                winner=query.winner,
            )
        requester_keys = tuple(
            cast(str, item.get("requester_key"))
            for item in page.items
            if isinstance(item.get("requester_key"), str)
        )
        profiles = self._reader.load_profiles(requester_keys=tuple(dict.fromkeys(requester_keys)))
        items = tuple(self._list_item(item, profiles) for item in page.items)
        if include_follow_ups:
            items = self._with_follow_up_parents(items)
        next_cursor = None
        if page.last_evaluated_key is not None:
            next_cursor = self._cursor_codec.encode(
                query=query,
                index_name=page.index_name,
                last_evaluated_key=page.last_evaluated_key,
                now=now,
            )
        return RecordListResponse(schema_version=1, items=items, next_cursor=next_cursor)

    def search_records(
        self, *, query: RecordSearchRequest, now: datetime, include_follow_ups: bool = False
    ) -> RecordListResponse:
        query = query.model_copy(update={"search": query.search.strip().lower()})
        criteria = query.model_dump(exclude={"cursor"})
        index_name = "gsi2" if query.winner else "gsi1"
        start_key = (
            self._cursor_codec.decode_filtered(
                kind="search",
                criteria=criteria,
                index_name=index_name,
                cursor=query.cursor,
                now=now,
            )
            if query.cursor
            else None
        )
        began = self._search_clock()
        items: list[RecordListItem] = []
        profiles: dict[str, RequesterProfile] = {}
        loaded_keys: set[str] = set()
        evaluated = 0
        batch_limit = query.limit
        for _page_index in range(SEARCH_MAX_QUERY_PAGES):
            page = self._reader.list_meta(
                limit=min(batch_limit, SEARCH_MAX_EVALUATED - evaluated),
                sort=query.sort,
                winner=query.winner,
                exclusive_start_key=start_key,
            )
            if page.index_name != index_name:
                raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
            candidates: list[DynamoItem] = []
            for item in page.items:
                _validate_list_projection(item, index_name=index_name, winner=query.winner)
                participants = item.get("participants")
                winner = _required_text(item, "winner")
                if not isinstance(participants, dict) or not isinstance(
                    participants.get(winner), dict
                ):
                    raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
                winner_name = _required_text(cast(DynamoItem, participants[winner]), "display_name")
                question = " ".join(_required_text(item, "question").split()).lower()
                if not query.search or any(
                    query.search in text for text in (question, winner_name.lower())
                ):
                    candidates.append(item)
            missing_keys = tuple(
                dict.fromkeys(
                    _required_text(item, "requester_key")
                    for item in candidates
                    if _required_text(item, "requester_key") not in loaded_keys
                )
            )
            profiles.update(self._reader.load_profiles(requester_keys=missing_keys))
            loaded_keys.update(missing_keys)
            matching_ids = {_required_text(item, "record_id") for item in candidates}
            for position, item in enumerate(page.items):
                evaluated += 1
                if _required_text(item, "record_id") in matching_ids:
                    profile = profiles.get(_required_text(item, "requester_key"))
                    name = (
                        profile.display_name
                        if profile
                        else _required_text(item, "requester_display_name")
                    )
                    if query.requester is None or query.requester == name:
                        items.append(self._list_item(item, profiles))
                if len(items) == query.limit:
                    # Resume at the consumed item, not the fetched batch's end: its tail is unread.
                    start_key = (
                        _meta_cursor_key(item, index_name=index_name)
                        if position < len(page.items) - 1
                        else page.last_evaluated_key
                    )
                    break
            else:
                start_key = page.last_evaluated_key
            if (
                start_key is None
                or len(items) == query.limit
                or evaluated >= SEARCH_MAX_EVALUATED
                or self._search_clock() - began >= SEARCH_WORK_SECONDS
            ):
                break
            batch_limit = min(50, batch_limit * 2)
        return RecordListResponse(
            schema_version=1,
            items=self._with_follow_up_parents(tuple(items))
            if include_follow_ups
            else tuple(items),
            next_cursor=self._cursor_codec.encode_filtered(
                kind="search",
                criteria=criteria,
                index_name=index_name,
                last_evaluated_key=start_key,
                now=now,
            )
            if start_key is not None
            else None,
        )

    def list_requesters(self, *, cursor: str | None, now: datetime) -> RecordRequestersResponse:
        start_key = (
            self._cursor_codec.decode_filtered(
                kind="requesters", criteria={}, index_name="gsi1", cursor=cursor, now=now
            )
            if cursor
            else None
        )
        page = self._reader.list_meta(
            limit=250, sort="newest", winner=None, exclusive_start_key=start_key
        )
        if page.index_name != "gsi1":
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        for item in page.items:
            _validate_list_projection(item, index_name="gsi1", winner=None)
        keys = tuple(dict.fromkeys(_required_text(item, "requester_key") for item in page.items))
        profiles = self._reader.load_profiles(requester_keys=keys)
        requesters: dict[str, RequesterSummary] = {}
        for item in page.items:
            requester = RequesterSummary.model_validate(
                self._requester(item, profiles.get(_required_text(item, "requester_key")))
            )
            requesters.setdefault(requester.display_name, requester)
        return RecordRequestersResponse(
            schema_version=1,
            items=tuple(requesters.values()),
            next_cursor=self._cursor_codec.encode_filtered(
                kind="requesters",
                criteria={},
                index_name="gsi1",
                last_evaluated_key=page.last_evaluated_key,
                now=now,
            )
            if page.last_evaluated_key is not None
            else None,
        )

    def get_sync_index(
        self,
        *,
        cursor: str | None,
        now: datetime,
        include_follow_ups: bool = False,
        include_illustration: bool = False,
    ) -> RecordSyncIndexResponse:
        # Enumerate the complete index, not "completed_at > last_sync": late Archive
        # projections and deletions must also converge. No question/profile text is sent.
        query = ListQuery(limit=50, cursor=cursor, sync_index=True)
        start_key = self._cursor_codec.decode(query=query, now=now)[1] if cursor else None
        page = self._reader.list_meta(
            limit=50, sort="newest", winner=None, exclusive_start_key=start_key
        )
        if page.index_name != "gsi1":
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        for item in page.items:
            _validate_list_projection(item, index_name="gsi1", winner=None)
            _validate_meta_item(item)
        keys = tuple(dict.fromkeys(_required_text(item, "requester_key") for item in page.items))
        profiles = self._reader.load_profiles(requester_keys=keys)
        parents = (
            self._reader.follow_up_parents(
                tuple(_required_text(item, "record_id") for item in page.items)
            )
            if include_follow_ups and page.items
            else frozenset()
        )
        references = []
        for item in page.items:
            profile = profiles.get(_required_text(item, "requester_key"))
            # Archive bodies are immutable. Include mutable profile information, but
            # never expiring signed URLs, so unchanged icons/results are not re-fetched.
            version = {
                "template": 1,
                "schema": int(cast(int, item["schema_version"])),
                "id": _required_text(item, "record_id"),
                "question": _required_text(item, "question"),
                "completed": _required_text(item, "completed_at"),
                "winner": _required_text(item, "winner"),
                "names": {
                    slot: _required_text(
                        cast(DynamoItem, cast(DynamoItem, item["participants"])[slot]),
                        "display_name",
                    )
                    for slot in PARTICIPANT_SLOTS
                },
                "requester": asdict(profile)
                if profile is not None
                else _required_text(item, "requester_display_name"),
            }
            if include_follow_ups:
                version.update(_follow_up_parent(item))
                if version["id"] in parents:
                    version["has_follow_ups"] = True
            if include_illustration and "illustration_sha256" in item:
                version["illustration_sha256"] = _required_text(item, "illustration_sha256")
            references.append(
                RecordSyncReference(
                    record_id=version["id"],
                    revision=_base64url(hashlib.sha256(_canonical(version)).digest()),
                    avatar_revision=_base64url(
                        hashlib.sha256(_canonical(asdict(profile) if profile else None)).digest()
                    ),
                )
            )
        return RecordSyncIndexResponse(
            schema_version=1,
            items=tuple(references),
            next_cursor=self._cursor_codec.encode(
                query=query, index_name="gsi1", last_evaluated_key=page.last_evaluated_key, now=now
            )
            if page.last_evaluated_key is not None
            else None,
        )

    def get_record(
        self,
        *,
        record_id: str,
        now: datetime,
        include_follow_ups: bool = False,
        include_illustration: bool = False,
    ) -> RecordDetailResponse:
        if not _is_record_id(record_id):
            raise ReadFailure("REQUEST_INVALID", 400)
        items = self._reader.load_record(record_id=record_id)
        if not items:
            raise ReadFailure("RECORD_NOT_FOUND", 404)
        by_key: dict[str, DynamoItem] = {}
        for item in items:
            sk = item.get("SK")
            if not isinstance(sk, str) or sk in by_key:
                raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
            by_key[sk] = item
        meta = by_key.get("META")
        archive_version = meta.get("schema_version") if isinstance(meta, dict) else None
        if archive_version not in {1, 2, 3, 4}:
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        expected = {
            "META",
            "DECISION",
            f"PROJECTION#V{archive_version}",
            *(f"INITIAL#{slot}" for slot in PARTICIPANT_SLOTS),
            *(f"FINAL#{slot}" for slot in PARTICIPANT_SLOTS),
            *(f"VOTE#{slot}" for slot in PARTICIPANT_SLOTS),
        }
        if set(by_key) != expected:
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        _validate_archive_items(by_key, record_id=record_id)
        meta = by_key["META"]
        requester_key = _required_text(meta, "requester_key")
        profiles = self._reader.load_profiles(requester_keys=(requester_key,))
        requester = self._requester(
            meta,
            profiles.get(requester_key),
        )
        stored_winner = _required_text(meta, "winner")
        decision_winner = _required_text(by_key["DECISION"], "winner")
        if stored_winner != decision_winner:
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        relation = _follow_up_parent(meta) if include_follow_ups else {}
        if include_follow_ups:
            relation["has_follow_ups"] = record_id in self._reader.follow_up_parents((record_id,))
        payload: dict[str, Any] = {
            **relation,
            "schemaVersion": 2,
            "recordId": _required_text(meta, "record_id"),
            "completedAt": _required_text(meta, "completed_at"),
            "question": _required_text(meta, "question"),
            "requester": requester,
            "ogImageUrl": self._public_origin
            + RecordPreview(
                record_id=record_id,
                question=_required_text(meta, "question"),
                requester_name=requester["displayName"],
                completed_at=datetime.fromisoformat(_required_text(meta, "completed_at")),
                avatar_key=profiles[requester_key].avatar_asset_key
                if requester_key in profiles
                else None,
                profile_version=profiles[requester_key].updated_at
                if requester_key in profiles
                else None,
            ).image_path
            if self._public_origin
            else None,
            "participants": self._participants(meta),
            "initialOpinions": tuple(
                {
                    "participant": slot,
                    "summary": _required_text(by_key[f"INITIAL#{slot}"], "summary"),
                    "proposal": _required_text(by_key[f"INITIAL#{slot}"], "proposal"),
                }
                for slot in PARTICIPANT_SLOTS
            ),
            "finalProposals": tuple(
                {
                    "participant": slot,
                    "title": _required_text(by_key[f"FINAL#{slot}"], "title"),
                    "proposal": _required_text(by_key[f"FINAL#{slot}"], "proposal"),
                }
                for slot in PARTICIPANT_SLOTS
            ),
            "votes": tuple(
                {
                    "voter": slot,
                    "candidate": _required_text(by_key[f"VOTE#{slot}"], "candidate"),
                    "reason": _required_text(by_key[f"VOTE#{slot}"], "reason"),
                    "assessments": _composite_assessments(by_key[f"VOTE#{slot}"])
                    if "voting_rules_version" in meta
                    else None,
                }
                for slot in PARTICIPANT_SLOTS
            ),
            "result": self._result(meta),
            "finalDecision": {
                "winner": decision_winner,
                "victoryMessage": by_key["DECISION"].get("victory_message"),
                "decision": _required_text(by_key["DECISION"], "decision"),
                "actions": _required_text_list(by_key["DECISION"], "actions"),
                "caveats": _required_text_list(by_key["DECISION"], "caveats"),
            },
            "affection": self._affection(meta) if "affection" in meta else None,
            "voting": {
                "rulesVersion": _required_text(meta, "voting_rules_version"),
                "decidedBy": _required_text(meta, "voting_decided_by"),
            }
            if "voting_rules_version" in meta
            else None,
        }
        images = _archive_images(meta)
        if include_illustration and "illustration" in by_key["DECISION"]:
            art = by_key["DECISION"]["illustration"]
            if (
                not isinstance(art, dict)
                or art.get("key") != f"winner-illustrations/{record_id}.webp"
                or not isinstance(art.get("sha256"), str)
                or art["sha256"] != meta.get("illustration_sha256")
                or art.get("kind") not in (None, SEXUAL_MODERATION_FALLBACK)
                or (art.get("width"), art.get("height"))
                != winner_art_size(cast(ParticipantSlot, decision_winner))
            ):
                raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
            version = _required_text(art, "version_id")
            if version == "null":
                raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
            payload["winnerIllustration"] = {
                "url": self._reader.winner_illustration_url(record_id=record_id, version=version),
                "urlExpiresAt": (_utc(now) + timedelta(seconds=300)).isoformat(),
                "width": art.get("width"),
                "height": art.get("height"),
                "sizeBytes": art.get("size_bytes"),
                "sha256": art["sha256"],
            }
        payload["attachments"] = tuple(
            {
                "attachmentId": image.attachment_id,
                "contentType": image.content_type,
                "sizeBytes": image.size_bytes,
                "sha256": image.sha256,
                "width": image.width,
                "height": image.height,
                "url": self._reader.attachment_url(image),
                "thumbnailUrl": self._reader.attachment_url(image, thumbnail=True),
                "urlExpiresAt": (_utc(now) + timedelta(seconds=300)).isoformat(),
            }
            for image in images
        )
        try:
            result = RecordDetailResponse.model_validate(payload)
        except ValidationError as error:
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503) from error
        if result.record_id != record_id:
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        return result

    def get_affection_rankings(
        self,
        *,
        query: AffectionRankingQuery,
        now: datetime,
    ) -> AffectionRankingsResponse:
        if query.view != "participants":
            raise ReadFailure("REQUEST_INVALID", 400)
        page = self._affection_ranking_page(query=query, now=now)
        meta, page_entries = page.generation, page.entries
        requester_keys = tuple(
            dict.fromkeys(
                _required_text(entry, "requester_key")
                for entries in page_entries.values()
                for entry in entries
            )
        )
        profiles = self._reader.load_profiles(requester_keys=requester_keys)
        rankings: list[ParticipantAffectionRanking] = []
        for slot, participant_name in meta.participants:
            public_entries: list[AffectionRankingEntry] = []
            for item in page_entries[slot]:
                requester_key = _required_text(item, "requester_key")
                profile = profiles.get(requester_key)
                # Snapshot names preserve the pagination sort order and ranks.
                display_name = _required_text(item, "display_name")
                public_entries.append(
                    AffectionRankingEntry(
                        rank=cast(int, item["rank"]),
                        display_name=display_name,
                        avatar=self._avatar(
                            asset_key=(profile.avatar_asset_key if profile is not None else None),
                            alt=f"{display_name}のアバター",
                            fallback_variant=_requester_variant(requester_key),
                            prefix="requesters/",
                        ),
                        score=cast(int, item["score"]),
                        reset_count=cast(int, item.get("reset_count", 0)),
                    )
                )
            rankings.append(
                ParticipantAffectionRanking(
                    participant=slot,
                    display_name=participant_name,
                    entries=tuple(public_entries),
                )
            )
        return AffectionRankingsResponse(
            schema_version=1,
            generated_at=meta.generated_at,
            default_score=500,
            max_score=1000,
            rankings=(rankings[0], rankings[1], rankings[2]),
            next_cursor=page.next_cursor,
        )

    def get_requester_affection_rankings(
        self,
        *,
        query: AffectionRankingQuery,
        now: datetime,
    ) -> RequesterAffectionRankingsResponse:
        if query.view != "requesters":
            raise ReadFailure("REQUEST_INVALID", 400)
        page = self._affection_ranking_page(query=query, now=now)
        requester_keys = tuple(_required_text(item, "requester_key") for item in page.requesters)
        profiles = self._reader.load_profiles(requester_keys=requester_keys)
        names = dict(page.generation.participants)
        requesters: list[RequesterAffectionRanking] = []
        for item in page.requesters:
            key = _required_text(item, "requester_key")
            name = _required_text(item, "display_name")
            profile = profiles.get(key)
            participants = tuple(
                RequesterAffectionParticipant(
                    participant=cast(ParticipantSlot, participant["participant"]),
                    display_name=names[cast(ParticipantSlot, participant["participant"])],
                    score=cast(int, participant["score"]),
                    reset_count=cast(int, participant["reset_count"]),
                )
                for participant in cast(list[DynamoItem], item["participants"])
            )
            requesters.append(
                RequesterAffectionRanking(
                    display_name=name,
                    avatar=self._avatar(
                        asset_key=profile.avatar_asset_key if profile is not None else None,
                        alt=f"{name}のアバター",
                        fallback_variant=_requester_variant(key),
                        prefix="requesters/",
                    ),
                    participants=(participants[0], participants[1], participants[2]),
                )
            )
        return RequesterAffectionRankingsResponse(
            schema_version=1,
            generated_at=page.generation.generated_at,
            default_score=500,
            max_score=1000,
            requesters=tuple(requesters),
            next_cursor=page.next_cursor,
        )

    def _affection_ranking_page(
        self, *, query: AffectionRankingQuery, now: datetime
    ) -> _AffectionPage:
        query = validate_affection_ranking_query(query)
        if now.tzinfo is None or now.utcoffset() is None:
            raise ReadFailure("REQUEST_INVALID", 400)
        pointer: DynamoItem | None = None
        cursor_expires_at: int | None = None
        if query.cursor is None:
            pointer = self._reader.load_affection_ranking_pointer()
            if pointer is None:
                raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
            generation_id = _validate_affection_pointer(pointer)
            offset = 0
        else:
            generation_id, offset, cursor_expires_at = self._cursor_codec.decode_affection(
                cursor=query.cursor,
                limit=query.limit,
                now=now,
                view=query.view,
            )
        raw_meta = self._reader.load_affection_ranking_generation(
            generation_id=generation_id, view=query.view
        )
        if raw_meta is None:
            raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
        meta = _validate_affection_generation(
            raw_meta, generation_id=generation_id, view=query.view
        )
        if pointer is not None:
            _require_pointer_matches_generation(pointer, raw_meta)
        if offset > meta.profile_count or (offset == meta.profile_count and offset != 0):
            raise ReadFailure("CURSOR_INVALID", 400)
        end = min(offset + query.limit, meta.profile_count)
        page_indices = _page_indices(offset, end, page_size=meta.page_size)
        if page_indices and page_indices[0] > 0:
            # Read the preceding page as validation context. Without it, a cursor
            # aligned to a page boundary could not verify the first global rank.
            page_indices = (page_indices[0] - 1, *page_indices)
        raw_pages = self._reader.load_affection_ranking_pages(
            generation_id=generation_id,
            page_indices=page_indices,
            view=query.view,
        )
        page_entries = (
            _validate_affection_pages(
                raw_pages, generation=meta, page_indices=page_indices, offset=offset, end=end
            )
            if query.view == "participants"
            else {slot: [] for slot in PARTICIPANT_SLOTS}
        )
        requesters = (
            _validate_requester_affection_pages(
                raw_pages, generation=meta, page_indices=page_indices, offset=offset, end=end
            )
            if query.view == "requesters"
            else ()
        )
        next_cursor = None
        if end < meta.profile_count:
            next_cursor = self._cursor_codec.encode_affection(
                generation_id=generation_id,
                offset=end,
                limit=query.limit,
                now=now,
                expires_at=cursor_expires_at,
                view=query.view,
            )
        return _AffectionPage(
            generation=meta,
            entries=page_entries,
            requesters=requesters,
            next_cursor=next_cursor,
        )

    def get_rankings(self, *, now: datetime) -> RankingsResponse:
        if now.tzinfo is None or now.utcoffset() is None:
            raise ReadFailure("REQUEST_INVALID", 400)
        raw_items = self._reader.load_ranking_snapshots()
        by_kind: dict[str, DynamoItem] = {}
        for item in raw_items:
            kind = item.get("ranking_kind")
            if not isinstance(kind, str) or kind in by_kind:
                raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
            by_kind[kind] = item
        if set(by_kind) != {"wins", "requests"}:
            raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
        wins_item = by_kind["wins"]
        requests_item = by_kind["requests"]
        generated_at = _validate_ranking_snapshot(wins_item, kind="wins")
        requests_generated_at = _validate_ranking_snapshot(requests_item, kind="requests")
        if generated_at != requests_generated_at:
            raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)

        wins_raw = cast(list[DynamoItem], wins_item["entries"])
        requests_raw = cast(list[DynamoItem], requests_item["entries"])
        requester_keys = tuple(_required_text(item, "requester_key") for item in requests_raw)
        profiles = self._reader.load_profiles(requester_keys=requester_keys)
        variants: dict[ParticipantSlot, FallbackVariant] = {
            "participant-a": "cyan",
            "participant-b": "pink",
            "participant-c": "lavender",
        }
        wins = tuple(
            RankingEntry(
                rank=cast(int, item["rank"]),
                display_name=_required_text(item, "display_name"),
                avatar=self._avatar(
                    asset_key=PARTICIPANT_AVATAR_ASSET_KEYS[
                        cast(ParticipantSlot, item["participant"])
                    ],
                    alt=f"{_required_text(item, 'display_name')}のアバター",
                    fallback_variant=variants[cast(ParticipantSlot, item["participant"])],
                    prefix="participants/",
                ),
                count=cast(int, item["count"]),
            )
            for item in wins_raw
        )
        requests: list[RankingEntry] = []
        for item in requests_raw:
            requester_key = _required_text(item, "requester_key")
            profile = profiles.get(requester_key)
            display_name = (
                profile.display_name
                if profile is not None
                else _required_text(item, "display_name")
            )
            requests.append(
                RankingEntry(
                    rank=cast(int, item["rank"]),
                    display_name=display_name,
                    avatar=self._avatar(
                        asset_key=profile.avatar_asset_key if profile is not None else None,
                        alt=f"{display_name}のアバター",
                        fallback_variant=_requester_variant(requester_key),
                        prefix="requesters/",
                    ),
                    count=cast(int, item["count"]),
                )
            )
        return RankingsResponse(
            schema_version=1,
            wins=wins,
            requests=tuple(requests),
            generated_at=generated_at,
        )

    def get_costs(
        self,
        *,
        period: CostPeriod,
        now: datetime,
        include_subscription_credits: bool = False,
        include_openai_breakdown: bool = False,
    ) -> CostsResponse:
        if now.tzinfo is None or now.utcoffset() is None:
            raise ReadFailure("REQUEST_INVALID", 400)
        try:
            costs, rates = self._reader.load_cost_ledger()
            view = build_cost_view(
                costs=costs,
                rates=rates,
                period=period,
                now=now,
                openai_subscription=self._reader.load_openai_subscription(),
            )
            next_credit = view.openai_next_subscription_credit
            return CostsResponse(
                schema_version=1,
                period=view.period,
                time_zone="Asia/Tokyo",
                start_date=view.start_date,
                end_date=view.end_date,
                currency="JPY",
                total=view.total_jpy,
                breakdown=CostBreakdown(
                    fargate=view.amounts_jpy["FARGATE"],
                    lambda_=view.amounts_jpy["LAMBDA"],
                    openai=view.amounts_jpy["OPENAI"],
                    other_aws=view.amounts_jpy["OTHER_AWS"],
                ),
                conversion=CostConversion(
                    source="frankfurter-v2",
                    method="daily-reference-rate",
                    base_currency="USD",
                    updated_at=view.conversion_updated_at,
                ),
                updated_at=view.updated_at,
                status=view.status,
                openai_breakdown=view.openai_breakdown if include_openai_breakdown else None,
                openai_subscription_credit=(
                    view.openai_subscription_credit_jpy if include_subscription_credits else None
                ),
                openai_next_subscription_credit=(
                    NextOpenAISubscriptionCredit(
                        date=next_credit.start_date,
                        amount_usd=f"{next_credit.amount_usd:.2f}",
                    )
                    if include_subscription_credits and next_credit is not None
                    else None
                ),
            )
        except (CostDataInvalid, ValidationError) as error:
            raise ReadFailure("INSIGHTS_UNAVAILABLE", 503) from error

    def get_follow_ups(
        self, *, record_id: str, cursor: str | None, now: datetime, mobile: bool
    ) -> RecordFollowUpsResponse:
        if not _is_record_id(record_id):
            raise ReadFailure("REQUEST_INVALID", 400)
        scope = f"record-follow-ups:{record_id}"
        after = self._cursor_codec.decode_position(cursor, scope=scope, now=now) if cursor else None
        if after is not None and not after.startswith("CHILD#"):
            raise ReadFailure("CURSOR_INVALID", 400)
        meta = self._reader.load_record_meta(record_id)
        if meta is None:
            raise ReadFailure("RECORD_NOT_FOUND", 404)
        _validate_meta_item(meta)
        rows, next_key = self._reader.load_follow_ups(record_id, after=after)
        try:
            items = tuple(
                RecordFollowUpItem(
                    record_id=_required_text(row, "record_id"),
                    question_preview=_required_text(row, "question_preview"),
                    completed_at=_canonical_timestamp(row, field="completed_at"),
                )
                for row in rows
            )
        except ValidationError:
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503) from None
        return RecordFollowUpsResponse(
            schema_version=1,
            items=items,
            next_cursor=self._cursor_codec.encode_position(next_key, scope=scope, now=now)
            if next_key
            else None,
            follow_up_available=(
                mobile and self._follow_ups_enabled and self._reader.has_follow_up_source(record_id)
            ),
        )

    def _with_follow_up_parents(
        self, items: tuple[RecordListItem, ...]
    ) -> tuple[RecordListItem, ...]:
        if not items:
            return items
        parents = self._reader.follow_up_parents(tuple(item.record_id for item in items))
        return tuple(
            item.model_copy(update={"has_follow_ups": item.record_id in parents}) for item in items
        )

    def _list_item(
        self,
        item: DynamoItem,
        profiles: dict[str, RequesterProfile],
    ) -> RecordListItem:
        _validate_meta_item(item)
        requester_key = _required_text(item, "requester_key")
        question = " ".join(_required_text(item, "question").split())[:160]
        if not question:
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        try:
            return RecordListItem.model_validate(
                {
                    "schemaVersion": 1,
                    "recordId": _required_text(item, "record_id"),
                    "completedAt": _required_text(item, "completed_at"),
                    "questionPreview": question,
                    "attachmentCount": len(_archive_images(item)),
                    **_follow_up_parent(item),
                    "requester": self._requester(
                        item,
                        profiles.get(requester_key),
                    ),
                    "participants": self._participants(item),
                    "result": self._result(item),
                }
            )
        except ValidationError as error:
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503) from error

    def _requester(
        self,
        meta: DynamoItem,
        profile: RequesterProfile | None,
    ) -> dict[str, Any]:
        requester_key = _required_text(meta, "requester_key")
        display_name = (
            profile.display_name
            if profile is not None
            else _required_text(meta, "requester_display_name")
        )
        variant = _requester_variant(requester_key)
        avatar = self._avatar(
            asset_key=profile.avatar_asset_key if profile is not None else None,
            alt=f"{display_name}のアバター",
            fallback_variant=variant,
            prefix="requesters/",
        )
        return {"displayName": display_name, "avatar": avatar.model_dump(by_alias=True)}

    def _participants(self, meta: DynamoItem) -> tuple[dict[str, Any], ...]:
        raw = meta.get("participants")
        if not isinstance(raw, dict) or set(raw) != set(PARTICIPANT_SLOTS):
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        variants: dict[ParticipantSlot, FallbackVariant] = {
            "participant-a": "cyan",
            "participant-b": "pink",
            "participant-c": "lavender",
        }
        result: list[dict[str, Any]] = []
        for slot in PARTICIPANT_SLOTS:
            profile = raw[slot]
            if not isinstance(profile, dict):
                raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
            display_name = _required_text(profile, "display_name")
            avatar = self._avatar(
                asset_key=PARTICIPANT_AVATAR_ASSET_KEYS[slot],
                alt=f"{display_name}のアバター",
                fallback_variant=variants[slot],
                prefix="participants/",
            )
            result.append(
                {
                    "slot": slot,
                    "displayName": display_name,
                    "avatar": avatar.model_dump(by_alias=True),
                }
            )
        return tuple(result)

    @staticmethod
    def _affection(meta: DynamoItem) -> dict[str, Any]:
        raw = meta.get("affection")
        if not isinstance(raw, dict) or set(raw) != {
            "status",
            "rubric_version",
            "participants",
        }:
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        participants = raw.get("participants")
        if not isinstance(participants, list):
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        legacy_fields = {"participant", "before", "question_score", "applied_delta", "after"}
        if any(
            not isinstance(item, dict)
            or set(item) not in (legacy_fields, legacy_fields | {"reason", "reason_status"})
            for item in participants
        ):
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        return {
            "status": raw.get("status"),
            "rubricVersion": raw.get("rubric_version"),
            "participants": tuple(
                {
                    "participant": item.get("participant"),
                    "before": item.get("before"),
                    "questionScore": item.get("question_score"),
                    "appliedDelta": item.get("applied_delta"),
                    "after": item.get("after"),
                    "reason": item.get("reason"),
                    "reasonStatus": item.get("reason_status", "not_recorded"),
                }
                for item in participants
                if isinstance(item, dict)
            ),
        }

    @staticmethod
    def _result(meta: DynamoItem) -> dict[str, Any]:
        raw_counts = meta.get("vote_counts")
        if not isinstance(raw_counts, dict) or set(raw_counts) != set(PARTICIPANT_SLOTS):
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        counts: list[dict[str, Any]] = []
        for slot in PARTICIPANT_SLOTS:
            count = raw_counts[slot]
            if isinstance(count, bool) or not isinstance(count, int):
                raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
            counts.append({"participant": slot, "count": count})
        tie = meta.get("tie_break_applied")
        if not isinstance(tie, bool):
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        return {
            "winner": _required_text(meta, "winner"),
            "voteCounts": tuple(counts),
            "tieBreakApplied": tie,
        }

    def _avatar(
        self,
        *,
        asset_key: str | None,
        alt: str,
        fallback_variant: FallbackVariant,
        prefix: str,
    ) -> ImageAvatarRef | PlaceholderAvatarRef:
        if asset_key is not None and _valid_asset_key(asset_key, prefix=prefix):
            return ImageAvatarRef(
                kind="image",
                url=self._reader.avatar_url(asset_key=asset_key),
                alt=alt,
                fallback_variant=fallback_variant,
            )
        return PlaceholderAvatarRef(
            kind="placeholder",
            alt=alt,
            fallback_variant=fallback_variant,
        )


def validate_list_query(query: ListQuery) -> ListQuery:
    if isinstance(query.limit, bool) or not 1 <= query.limit <= 50:
        raise ReadFailure("REQUEST_INVALID", 400)
    if query.sort not in {"newest", "oldest"}:
        raise ReadFailure("REQUEST_INVALID", 400)
    if query.winner is not None and query.winner not in PARTICIPANT_SLOTS:
        raise ReadFailure("REQUEST_INVALID", 400)
    return ListQuery(
        limit=query.limit,
        sort=query.sort,
        winner=query.winner,
        cursor=query.cursor,
        sync_index=query.sync_index,
    )


def validate_affection_ranking_query(
    query: AffectionRankingQuery,
) -> AffectionRankingQuery:
    if (
        isinstance(query.limit, bool)
        or not 1 <= query.limit <= 50
        or query.view not in {"participants", "requesters"}
    ):
        raise ReadFailure("REQUEST_INVALID", 400)
    if query.cursor is not None and (not query.cursor or len(query.cursor) > 4096):
        raise ReadFailure("CURSOR_INVALID", 400)
    return query


def _required_text(item: DynamoItem, field: str) -> str:
    value = item.get(field)
    if not isinstance(value, str) or not value.strip():
        raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
    return value


def _required_text_list(item: DynamoItem, field: str) -> tuple[str, ...]:
    value = item.get(field)
    if not isinstance(value, list) or any(
        not isinstance(entry, str) or not entry.strip() for entry in value
    ):
        raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
    return tuple(cast(str, entry) for entry in value)


def _requester_variant(requester_key: str) -> FallbackVariant:
    variants: tuple[FallbackVariant, ...] = ("cyan", "pink", "lavender")
    return variants[hashlib.sha256(requester_key.encode()).digest()[0] % len(variants)]


def _valid_asset_key(value: str, *, prefix: str) -> bool:
    return (
        value.startswith(prefix)
        and len(value) <= 256
        and ".." not in value
        and not value.startswith("/")
        and all(character.isalnum() or character in "/._-" for character in value)
    )


def _is_record_id(value: str) -> bool:
    return len(value) == RECORD_ID_LENGTH and all(
        character.isalnum() or character in "_-" for character in value
    )


def _is_generation_id(value: object) -> bool:
    return (
        isinstance(value, str)
        and len(value) == 32
        and all(character in "0123456789abcdef" for character in value)
    )


def _validate_cursor_key(value: Any, *, index_name: str) -> DynamoItem:
    expected_fields = {"PK", "SK", f"{index_name}pk", f"{index_name}sk"}
    if index_name not in {"gsi1", "gsi2"} or not isinstance(value, dict):
        raise ValueError("cursor key is invalid")
    if set(value) != expected_fields or any(
        not isinstance(key, str) or not isinstance(item, str) for key, item in value.items()
    ):
        raise ValueError("cursor key is invalid")
    return dict(value)


def _meta_cursor_key(item: DynamoItem, *, index_name: str) -> DynamoItem:
    return {field: item[field] for field in ("PK", "SK", f"{index_name}pk", f"{index_name}sk")}


def _validate_meta_item(item: DynamoItem) -> None:
    record_id = item.get("record_id")
    if (
        item.get("schema_version") not in {1, 2, 3, 4}
        or item.get("record_type") != "archive_meta"
        or not isinstance(record_id, str)
        or not _is_record_id(record_id)
        or item.get("PK") != f"RECORD#{record_id}"
        or item.get("SK") != "META"
    ):
        raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)


def _follow_up_parent(meta: DynamoItem) -> dict[str, str | bool]:
    parent = meta.get("parent_record_id")
    preview = meta.get("parent_question_preview")
    if parent is None and preview is None:
        return {}
    if (
        not isinstance(parent, str)
        or not _is_record_id(parent)
        or parent == meta.get("record_id")
        or not isinstance(preview, str)
        or not preview.strip()
        or len(preview) > 160
    ):
        raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
    return {"parent_record_id": parent, "parent_question_preview": preview}


def _archive_images(meta: DynamoItem) -> tuple[DebateImage, ...]:
    attachments = meta.get("attachments", [])
    if not isinstance(attachments, list) or any(not isinstance(item, dict) for item in attachments):
        raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
    try:
        images = tuple(
            deserialize_debate_image(item) for item in cast(list[DynamoItem], attachments)
        )
        validate_images(images)
    except ValueError, TypeError:
        raise ReadFailure("ARCHIVE_UNAVAILABLE", 503) from None
    if (meta.get("schema_version") == 4) != bool(images):
        raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
    return images


def _validate_list_projection(
    item: DynamoItem,
    *,
    index_name: str,
    winner: ParticipantSlot | None,
) -> None:
    _validate_meta_item(item)
    record_id = _required_text(item, "record_id")
    completed_text = _required_text(item, "completed_at")
    stored_winner = _required_text(item, "winner")
    if stored_winner not in PARTICIPANT_SLOTS:
        raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
    try:
        completed_at = TypeAdapter(AwareDatetime).validate_python(completed_text).astimezone(UTC)
    except OverflowError, ValidationError:
        raise ReadFailure("ARCHIVE_UNAVAILABLE", 503) from None
    if completed_at.isoformat() != completed_text:
        raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)

    expected_sort_key = f"{completed_text}#{record_id}"
    if index_name == "gsi1":
        if winner is not None or item.get("gsi1pk") != "ARCHIVE#COMPLETED":
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        if item.get("gsi1sk") != expected_sort_key:
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
    elif index_name == "gsi2":
        if winner is None or stored_winner != winner:
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        if item.get("gsi2pk") != f"WINNER#{stored_winner}":
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        if item.get("gsi2sk") != expected_sort_key:
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
    else:
        raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)


def _validate_archive_items(items: dict[str, DynamoItem], *, record_id: str) -> None:
    meta_version = items["META"].get("schema_version")
    if meta_version not in {1, 2, 3, 4}:
        raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
    if (meta_version == 4) != bool(items["META"].get("attachments")):
        raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
    expected_types = {
        "META": "archive_meta",
        "DECISION": "final_decision",
        f"PROJECTION#V{meta_version}": "projection_marker",
        **{f"INITIAL#{slot}": "initial_opinion" for slot in PARTICIPANT_SLOTS},
        **{f"FINAL#{slot}": "final_proposal" for slot in PARTICIPANT_SLOTS},
        **{f"VOTE#{slot}": "vote" for slot in PARTICIPANT_SLOTS},
    }
    for sk, item in items.items():
        if (
            item.get("schema_version") != meta_version
            or item.get("record_id") != record_id
            or item.get("PK") != f"RECORD#{record_id}"
            or item.get("record_type") != expected_types[sk]
        ):
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)


@dataclass(frozen=True, slots=True)
class _AffectionGeneration:
    generation_id: str
    generated_at: datetime
    profile_count: int
    page_count: int
    page_size: int
    checksum: str
    participants: tuple[tuple[ParticipantSlot, str], ...]


@dataclass(frozen=True, slots=True)
class _AffectionPage:
    generation: _AffectionGeneration
    entries: dict[ParticipantSlot, list[DynamoItem]]
    requesters: tuple[DynamoItem, ...]
    next_cursor: str | None


def _validate_affection_pointer(item: DynamoItem) -> str:
    expected = {
        "PK",
        "SK",
        "schema_version",
        "record_type",
        "generation_id",
        "generated_at",
        "profile_count",
        "page_count",
        "checksum",
    }
    generation_id = item.get("generation_id")
    profile_count = item.get("profile_count")
    page_count = item.get("page_count")
    checksum = item.get("checksum")
    if (
        set(item) != expected
        or item.get("PK") != "RANKING#AFFECTION"
        or item.get("SK") != "CURRENT"
        or item.get("schema_version") != 1
        or item.get("record_type") != "affection_ranking_pointer"
        or not _is_generation_id(generation_id)
        or isinstance(profile_count, bool)
        or not isinstance(profile_count, int)
        or profile_count < 0
        or isinstance(page_count, bool)
        or not isinstance(page_count, int)
        or page_count < 0
        or not isinstance(checksum, str)
        or len(checksum) != 64
        or not all(character in "0123456789abcdef" for character in checksum)
    ):
        raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
    _canonical_timestamp(item, field="generated_at")
    return cast(str, generation_id)


def _validate_affection_generation(
    item: DynamoItem,
    *,
    generation_id: str,
    view: Literal["participants", "requesters"] = "participants",
) -> _AffectionGeneration:
    expected = {
        "PK",
        "SK",
        "schema_version",
        "record_type",
        "generation_id",
        "generated_at",
        "profile_count",
        "page_count",
        "page_size",
        "checksum",
        "participants",
    }
    profile_count = item.get("profile_count")
    page_count = item.get("page_count")
    page_size = item.get("page_size")
    checksum = item.get("checksum")
    raw_participants = item.get("participants")
    if (
        set(item) != expected
        or item.get("PK") != f"RANKING#AFFECTION#GEN#{generation_id}"
        or item.get("SK") != ("REQUESTERS#META" if view == "requesters" else "META")
        or item.get("schema_version") != 1
        or item.get("record_type")
        != (
            "requester_affection_ranking_generation"
            if view == "requesters"
            else "affection_ranking_generation"
        )
        or item.get("generation_id") != generation_id
        or isinstance(profile_count, bool)
        or not isinstance(profile_count, int)
        or profile_count < 0
        or isinstance(page_count, bool)
        or not isinstance(page_count, int)
        or page_count < 0
        or isinstance(page_size, bool)
        or not isinstance(page_size, int)
        or page_size != 50
        or page_count != (profile_count + page_size - 1) // page_size
        or not isinstance(checksum, str)
        or len(checksum) != 64
        or not all(character in "0123456789abcdef" for character in checksum)
        or not isinstance(raw_participants, list)
        or len(raw_participants) != 3
    ):
        raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
    participants: list[tuple[ParticipantSlot, str]] = []
    for expected_slot, raw in zip(PARTICIPANT_SLOTS, raw_participants, strict=True):
        if (
            not isinstance(raw, dict)
            or set(raw) != {"participant", "display_name"}
            or raw.get("participant") != expected_slot
        ):
            raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
        participants.append((expected_slot, _required_text(raw, "display_name")))
    return _AffectionGeneration(
        generation_id=generation_id,
        generated_at=_canonical_timestamp(item, field="generated_at"),
        profile_count=profile_count,
        page_count=page_count,
        page_size=page_size,
        checksum=checksum,
        participants=tuple(participants),
    )


def _require_pointer_matches_generation(pointer: DynamoItem, generation: DynamoItem) -> None:
    for field in (
        "generation_id",
        "generated_at",
        "profile_count",
        "page_count",
        "checksum",
    ):
        if pointer.get(field) != generation.get(field):
            raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)


def _page_indices(offset: int, end: int, *, page_size: int) -> tuple[int, ...]:
    if end <= offset:
        return ()
    return tuple(range(offset // page_size, (end - 1) // page_size + 1))


def _validate_affection_pages(
    items: tuple[DynamoItem, ...],
    *,
    generation: _AffectionGeneration,
    page_indices: tuple[int, ...],
    offset: int,
    end: int,
) -> dict[ParticipantSlot, list[DynamoItem]]:
    by_index: dict[int, DynamoItem] = {}
    for item in items:
        index = item.get("page_index")
        if isinstance(index, bool) or not isinstance(index, int) or index in by_index:
            raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
        by_index[index] = item
    if set(by_index) != set(page_indices):
        raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
    collected: dict[ParticipantSlot, list[DynamoItem]] = {slot: [] for slot in PARTICIPANT_SLOTS}
    for page_index in page_indices:
        item = by_index[page_index]
        page_offset = page_index * generation.page_size
        expected_count = min(
            generation.page_size,
            generation.profile_count - page_offset,
        )
        rankings = item.get("rankings")
        if (
            set(item)
            != {
                "PK",
                "SK",
                "schema_version",
                "record_type",
                "generation_id",
                "page_index",
                "offset",
                "entry_count",
                "rankings",
            }
            or item.get("PK") != f"RANKING#AFFECTION#GEN#{generation.generation_id}"
            or item.get("SK") != f"PAGE#{page_index:06d}"
            or item.get("schema_version") != 1
            or item.get("record_type") != "affection_ranking_page"
            or item.get("generation_id") != generation.generation_id
            or item.get("offset") != page_offset
            or item.get("entry_count") != expected_count
            or not isinstance(rankings, list)
            or len(rankings) != 3
        ):
            raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
        for slot, raw_ranking in zip(PARTICIPANT_SLOTS, rankings, strict=True):
            if (
                not isinstance(raw_ranking, dict)
                or set(raw_ranking) != {"participant", "entries"}
                or raw_ranking.get("participant") != slot
                or not isinstance(raw_ranking.get("entries"), list)
                or len(cast(list[object], raw_ranking["entries"])) != expected_count
            ):
                raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
            entries = cast(list[DynamoItem], raw_ranking["entries"])
            _validate_affection_page_entries(entries, offset=page_offset)
            if collected[slot]:
                previous = collected[slot][-1]
                current = entries[0]
                previous_sort = (
                    -cast(int, previous["score"]),
                    _required_text(previous, "display_name"),
                    _required_text(previous, "requester_key"),
                )
                current_sort = (
                    -cast(int, current["score"]),
                    _required_text(current, "display_name"),
                    _required_text(current, "requester_key"),
                )
                expected_rank = (
                    cast(int, previous["rank"])
                    if previous["score"] == current["score"]
                    else page_offset + 1
                )
                if previous_sort > current_sort or current["rank"] != expected_rank:
                    raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
            collected[slot].extend(entries)
    for entries in collected.values():
        keys = tuple(_required_text(entry, "requester_key") for entry in entries)
        if len(set(keys)) != len(keys):
            raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
    if not page_indices:
        return collected
    base_offset = page_indices[0] * generation.page_size
    start_index = offset - base_offset
    stop_index = end - base_offset
    return {slot: entries[start_index:stop_index] for slot, entries in collected.items()}


def _validate_requester_affection_pages(
    items: tuple[DynamoItem, ...],
    *,
    generation: _AffectionGeneration,
    page_indices: tuple[int, ...],
    offset: int,
    end: int,
) -> tuple[DynamoItem, ...]:
    by_index: dict[int, DynamoItem] = {}
    for item in items:
        index = item.get("page_index")
        if isinstance(index, bool) or not isinstance(index, int) or index in by_index:
            raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
        by_index[index] = item
    if set(by_index) != set(page_indices):
        raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
    collected: list[DynamoItem] = []
    for page_index in page_indices:
        page = by_index[page_index]
        expected_count = min(
            generation.page_size, generation.profile_count - page_index * generation.page_size
        )
        if (
            set(page)
            != {
                "PK",
                "SK",
                "schema_version",
                "record_type",
                "generation_id",
                "page_index",
                "offset",
                "entry_count",
                "requesters",
            }
            or page.get("PK") != f"RANKING#AFFECTION#GEN#{generation.generation_id}"
            or page.get("SK") != f"REQUESTERS#PAGE#{page_index:06d}"
            or page.get("schema_version") != 1
            or page.get("record_type") != "requester_affection_ranking_page"
            or page.get("generation_id") != generation.generation_id
            or page.get("offset") != page_index * generation.page_size
            or page.get("entry_count") != expected_count
        ):
            raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
        requesters = page.get("requesters")
        if not isinstance(requesters, list) or len(requesters) != expected_count:
            raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
        for item in requesters:
            if not isinstance(item, dict) or set(item) != {
                "requester_key",
                "display_name",
                "participants",
            }:
                raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
            _required_text(item, "requester_key")
            _required_text(item, "display_name")
            participants = item["participants"]
            if not isinstance(participants, list) or len(participants) != 3:
                raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
            for slot, participant in zip(PARTICIPANT_SLOTS, participants, strict=True):
                if (
                    not isinstance(participant, dict)
                    or set(participant) != {"participant", "score", "reset_count"}
                    or participant.get("participant") != slot
                    or type(participant.get("score")) is not int
                    or not 0 <= cast(int, participant["score"]) <= 1000
                    or type(participant.get("reset_count")) is not int
                    or cast(int, participant["reset_count"]) < 0
                ):
                    raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
            collected.append(item)
    keys = [item["requester_key"] for item in collected]
    order = [(item["display_name"], item["requester_key"]) for item in collected]
    if len(set(keys)) != len(keys) or order != sorted(order):
        raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
    if not page_indices:
        return ()
    base_offset = page_indices[0] * generation.page_size
    return tuple(collected[offset - base_offset : end - base_offset])


def _validate_affection_page_entries(entries: list[DynamoItem], *, offset: int) -> None:
    keys: list[str] = []
    sortable: list[tuple[int, str, str]] = []
    previous_score: int | None = None
    previous_rank = 0
    for local_index, entry in enumerate(entries):
        if set(entry) not in (
            {"requester_key", "display_name", "score", "rank"},
            {"requester_key", "display_name", "score", "rank", "reset_count"},
        ):
            raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
        key = _required_text(entry, "requester_key")
        display_name = _required_text(entry, "display_name")
        score = entry.get("score")
        rank = entry.get("rank")
        reset_count = entry.get("reset_count", 0)
        if (
            isinstance(score, bool)
            or not isinstance(score, int)
            or not 0 <= score <= 1000
            or isinstance(rank, bool)
            or not isinstance(rank, int)
            or rank < 1
            or rank > offset + local_index + 1
            or isinstance(reset_count, bool)
            or not isinstance(reset_count, int)
            or reset_count < 0
        ):
            raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
        if local_index > 0:
            expected_rank = previous_rank if score == previous_score else offset + local_index + 1
            if rank != expected_rank:
                raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
        keys.append(key)
        sortable.append((-score, display_name, key))
        previous_score = score
        previous_rank = rank
    if len(set(keys)) != len(keys) or sortable != sorted(sortable):
        raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)


def _canonical_timestamp(item: DynamoItem, *, field: str) -> datetime:
    try:
        value = (
            TypeAdapter(AwareDatetime).validate_python(_required_text(item, field)).astimezone(UTC)
        )
    except OverflowError, ValidationError:
        raise ReadFailure("INSIGHTS_UNAVAILABLE", 503) from None
    if value.isoformat() != item[field]:
        raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
    return value


def _validate_ranking_snapshot(item: DynamoItem, *, kind: Literal["wins", "requests"]) -> datetime:
    expected_pk = "RANKING#WINS" if kind == "wins" else "RANKING#REQUESTS"
    expected_fields = {
        "PK",
        "SK",
        "schema_version",
        "record_type",
        "ranking_kind",
        "generated_at",
        "archive_count",
        "entries",
    }
    archive_count = item.get("archive_count")
    entries = item.get("entries")
    if (
        set(item) != expected_fields
        or item.get("PK") != expected_pk
        or item.get("SK") != "CURRENT"
        or item.get("schema_version") != 1
        or item.get("record_type") != "ranking_snapshot"
        or item.get("ranking_kind") != kind
        or isinstance(archive_count, bool)
        or not isinstance(archive_count, int)
        or archive_count < 0
        or not isinstance(entries, list)
    ):
        raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
    try:
        generated_at = (
            TypeAdapter(AwareDatetime)
            .validate_python(_required_text(item, "generated_at"))
            .astimezone(UTC)
        )
    except OverflowError, ValidationError:
        raise ReadFailure("INSIGHTS_UNAVAILABLE", 503) from None
    if generated_at.isoformat() != item["generated_at"]:
        raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
    if kind == "wins":
        _validate_win_entries(cast(list[DynamoItem], entries), archive_count=archive_count)
    else:
        _validate_request_entries(cast(list[DynamoItem], entries), archive_count=archive_count)
    return generated_at


def _validate_win_entries(entries: list[DynamoItem], *, archive_count: int) -> None:
    if (archive_count == 0 and entries) or (archive_count > 0 and len(entries) != 3):
        raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
    participants: list[str] = []
    sortable: list[tuple[int, str, str]] = []
    counts: list[int] = []
    for item in entries:
        if set(item) != {"participant", "display_name", "count", "rank"}:
            raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
        participant = _required_text(item, "participant")
        if participant not in PARTICIPANT_SLOTS:
            raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
        display_name = _required_text(item, "display_name")
        count, rank = _ranking_numbers(item)
        participants.append(participant)
        counts.append(count)
        sortable.append((-count, display_name, participant))
        if rank < 1:
            raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
    if (
        (entries and set(participants) != set(PARTICIPANT_SLOTS))
        or sum(counts) != archive_count
        or sortable != sorted(sortable)
        or not _valid_competition_ranks(entries)
    ):
        raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)


def _validate_request_entries(entries: list[DynamoItem], *, archive_count: int) -> None:
    if len(entries) > 10 or (archive_count == 0 and entries) or (archive_count > 0 and not entries):
        raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
    keys: list[str] = []
    sortable: list[tuple[int, str, str]] = []
    total = 0
    for item in entries:
        if set(item) != {"requester_key", "display_name", "count", "rank"}:
            raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
        key = _required_text(item, "requester_key")
        display_name = _required_text(item, "display_name")
        count, rank = _ranking_numbers(item)
        if count < 1 or rank < 1:
            raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
        keys.append(key)
        total += count
        sortable.append((-count, display_name, key))
    if (
        len(set(keys)) != len(keys)
        or total > archive_count
        or sortable != sorted(sortable)
        or not _valid_competition_ranks(entries)
    ):
        raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)


def _ranking_numbers(item: DynamoItem) -> tuple[int, int]:
    count = item.get("count")
    rank = item.get("rank")
    if (
        isinstance(count, bool)
        or not isinstance(count, int)
        or count < 0
        or isinstance(rank, bool)
        or not isinstance(rank, int)
    ):
        raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
    return count, rank


def _valid_competition_ranks(entries: list[DynamoItem]) -> bool:
    previous_count: int | None = None
    previous_rank = 0
    for index, item in enumerate(entries, start=1):
        count = cast(int, item["count"])
        expected_rank = previous_rank if count == previous_count else index
        if item["rank"] != expected_rank:
            return False
        previous_count = count
        previous_rank = expected_rank
    return True


def _canonical(value: object) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def _base64url(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).decode().rstrip("=")


def _decode_base64url(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def _utc(value: datetime) -> datetime:
    if value.tzinfo is None or value.utcoffset() is None:
        raise ReadFailure("REQUEST_INVALID", 400)
    return value.astimezone(UTC)


def _composite_assessments(item: DynamoItem) -> list[dict[str, Any]]:
    try:
        ballot = decode_composite_ballot(
            {
                "rules_version": item.get("rules_version"),
                "voter": item.get("voter"),
                "assessments": item.get("assessments"),
            }
        )
        selected = next(
            assessment
            for assessment in ballot.assessments
            if assessment.candidate == item.get("candidate")
        )
        # The private debate key used for tied draws is intentionally not archived.
        # Preserve valid tied choices; reject a lower score or mismatched public reason.
        if selected.total != max(assessment.total for assessment in ballot.assessments):
            raise ValueError("composite choice does not match scores")
        if selected.reason != item.get("reason"):
            raise ValueError("composite choice does not match reason")
    except ValueError, StopIteration:
        raise ReadFailure("ARCHIVE_UNAVAILABLE", 503) from None
    return [asdict(assessment) for assessment in ballot.assessments]
