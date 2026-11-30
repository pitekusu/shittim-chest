"""Announce Web preparation and post a durable link after Archive publication."""

from __future__ import annotations

import asyncio
import base64
import hashlib
import logging
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum
from typing import Protocol

from shittim_chest.application import DebateSnapshot
from shittim_chest.application.discord_http import FollowUpCustomId
from shittim_chest.application.models import FollowUpParent
from shittim_chest.application.status_publication import (
    DiscordStatusButton,
    DiscordStatusGateway,
    DiscordStatusMessage,
    StatusHistoryProgress,
    StatusMessageMissing,
)

from shittim_records.ogp import PREVIEW_PREPARATION_TIMEOUT_SECONDS

RECORD_LINK_NOTIFICATION_PK = "RECORD_LINK_NOTIFICATION"
RECORD_LINK_NOTIFICATION_SCHEMA_VERSION = 1
_PREPARATION_MESSAGE = "Web公開の準備中です。1分程度かかります。"

_OPAQUE_RECORD_ID = re.compile(r"[A-Za-z0-9_-]{43}\Z")
_PUBLIC_HOSTNAME = re.compile(
    r"(?=.{1,253}\Z)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))+\Z"
)


class RecordLinkNotificationState(StrEnum):
    """Persisted delivery state for one content-free record-link receipt."""

    PENDING = "pending"
    SENT = "sent"


@dataclass(frozen=True, slots=True)
class RecordLinkNotificationReceipt:
    """Validated content-free delivery receipt."""

    record_id: str
    source_fingerprint: str
    state: RecordLinkNotificationState
    attempted: bool


class RecordLinkNotificationStore(Protocol):
    """Keep delivery state and the temporary preparation reply ID in private storage."""

    def load(
        self,
        *,
        record_id: str,
        source_fingerprint: str,
    ) -> RecordLinkNotificationReceipt | None: ...

    def mark_sent(
        self,
        *,
        record_id: str,
        source_fingerprint: str,
        at: datetime,
    ) -> None: ...

    def mark_attempted(
        self,
        *,
        record_id: str,
        source_fingerprint: str,
        at: datetime,
    ) -> None: ...

    def load_preparation_message(
        self, *, record_id: str, source_fingerprint: str
    ) -> str | None: ...

    def remember_preparation_message(
        self, *, record_id: str, source_fingerprint: str, message_id: str
    ) -> None: ...

    def clear_preparation_message(
        self, *, record_id: str, source_fingerprint: str, message_id: str
    ) -> None: ...


class RecordLinkDiscordGateway(DiscordStatusGateway, Protocol):
    async def create_reply(
        self, *, channel_id: str, reply_to_message_id: str, content: str, nonce: str
    ) -> DiscordStatusMessage: ...

    async def find_reply(
        self, *, channel_id: str, author_id: str, reply_to_message_id: str, content: str
    ) -> DiscordStatusMessage | None: ...

    async def delete_own_message(self, *, channel_id: str, message_id: str) -> None: ...


class RecordLinkGatewayFactory(Protocol):
    """Create a moderator gateway after validating the source Discord boundary."""

    async def create(self, snapshot: DebateSnapshot) -> RecordLinkDiscordGateway: ...


class RecordPreviewPreparer(Protocol):
    async def prepare(self, record_id: str) -> None: ...


class RecordLinkNotificationService:
    """Converge one post-projection link message in the original chat channel."""

    def __init__(
        self,
        *,
        store: RecordLinkNotificationStore,
        gateway_factory: RecordLinkGatewayFactory,
        public_hostname: str,
        preview_preparer: RecordPreviewPreparer | None = None,
        follow_ups_enabled: bool = False,
    ) -> None:
        if _PUBLIC_HOSTNAME.fullmatch(public_hostname) is None:
            raise ValueError("Records public hostname is invalid")
        self._store = store
        self._gateway_factory = gateway_factory
        self._public_hostname = public_hostname
        self._preview_preparer = preview_preparer
        self._follow_ups_enabled = follow_ups_enabled

    def announce_preparation(
        self, *, snapshot: DebateSnapshot, record_id: str, source_fingerprint: str
    ) -> None:
        """Post a reply in the original channel before the paid image request."""

        _require_record_id(record_id)
        starter_message_id = snapshot.starter_message_id
        if starter_message_id is not None:
            message = asyncio.run(
                self._announce_preparation(snapshot, record_id, starter_message_id)
            )
            self._store.remember_preparation_message(
                record_id=record_id,
                source_fingerprint=source_fingerprint,
                message_id=message.message_id,
            )

    async def _announce_preparation(
        self, snapshot: DebateSnapshot, record_id: str, starter_message_id: str
    ) -> DiscordStatusMessage:
        gateway = await self._gateway_factory.create(snapshot)
        return await gateway.create_reply(
            channel_id=snapshot.channel_id,
            reply_to_message_id=starter_message_id,
            content=_PREPARATION_MESSAGE,
            nonce=_preparation_nonce(record_id),
        )

    def publish(
        self,
        *,
        snapshot: DebateSnapshot,
        record_id: str,
        source_fingerprint: str,
        now: datetime,
        clear_preparation: bool = False,
    ) -> None:
        """Synchronously publish from the synchronous Lambda stream handler."""

        asyncio.run(
            self._publish(
                snapshot=snapshot,
                record_id=record_id,
                source_fingerprint=source_fingerprint,
                now=now,
                clear_preparation=clear_preparation,
            )
        )

    async def _publish(
        self,
        *,
        snapshot: DebateSnapshot,
        record_id: str,
        source_fingerprint: str,
        now: datetime,
        clear_preparation: bool,
    ) -> None:
        receipt = self._store.load(
            record_id=record_id,
            source_fingerprint=source_fingerprint,
        )
        if receipt is None or receipt.state is RecordLinkNotificationState.SENT:
            return
        if snapshot.starter_message_id is None:
            raise ValueError("completed debate has no starter message")
        _require_record_id(record_id)
        if len(source_fingerprint) != 64:
            raise ValueError("source fingerprint is invalid")

        gateway = await self._gateway_factory.create(snapshot)
        expected_author = await gateway.current_bot_user_id()
        button = None
        if self._follow_ups_enabled:
            parent = FollowUpParent(snapshot.state.debate_id, snapshot.state.attempt_id)
            button = DiscordStatusButton(
                custom_id=FollowUpCustomId(parent, expected_author).encode(),
                label="更問する",
            )
        nonce = _notification_nonce(record_id)
        content = record_link_message(self._public_hostname, record_id)
        message = None
        if receipt.attempted:
            message = await gateway.find_by_nonce(
                channel_id=snapshot.channel_id,
                author_id=expected_author,
                nonce=nonce,
                operation_marker=record_id,
                after_message_id=snapshot.starter_message_id,
                checkpoint=None,
            )
            # Recover pre-change posts without editing or reposting them.
            if message is not None and message.content == f"{content}\n識別子: {record_id}":
                content = message.content
        if message is None and self._preview_preparer is not None:
            try:
                await asyncio.wait_for(
                    self._preview_preparer.prepare(record_id),
                    timeout=PREVIEW_PREPARATION_TIMEOUT_SECONDS,
                )
            except Exception:
                # Optional preview failure must not affect Archive or link delivery.
                logging.getLogger(__name__).warning("preview_preparation_unavailable")
        if clear_preparation:
            await self._remove_preparation(
                gateway,
                record_id=record_id,
                source_fingerprint=source_fingerprint,
                channel_id=snapshot.channel_id,
                author_id=expected_author,
                starter_message_id=snapshot.starter_message_id,
            )
        if message is None:
            self._store.mark_attempted(
                record_id=record_id,
                source_fingerprint=source_fingerprint,
                at=now,
            )
            message = await gateway.create_message(
                channel_id=snapshot.channel_id,
                content=content,
                nonce=nonce,
                button=button,
            )
        _validate_message(
            message,
            channel_id=snapshot.channel_id,
            author_id=expected_author,
            content=content,
            nonce=nonce,
        )
        if button is not None and message.buttons != (button,):
            if message.buttons:
                raise ValueError("Discord record-link components are inconsistent")
            edited = await gateway.edit_message(
                channel_id=snapshot.channel_id,
                message_id=message.message_id,
                content=content,
                button=button,
            )
            _validate_message(
                edited,
                channel_id=snapshot.channel_id,
                author_id=expected_author,
                content=content,
                nonce=nonce,
            )
            if edited.message_id != message.message_id or edited.buttons != (button,):
                raise ValueError("Discord record-link components did not converge")
        self._store.mark_sent(
            record_id=record_id,
            source_fingerprint=source_fingerprint,
            at=now,
        )

    async def _remove_preparation(
        self,
        gateway: RecordLinkDiscordGateway,
        *,
        record_id: str,
        source_fingerprint: str,
        channel_id: str,
        author_id: str,
        starter_message_id: str,
    ) -> None:
        message_id = self._store.load_preparation_message(
            record_id=record_id, source_fingerprint=source_fingerprint
        )
        if message_id is None:
            try:
                message = await gateway.find_reply(
                    channel_id=channel_id,
                    author_id=author_id,
                    reply_to_message_id=starter_message_id,
                    content=_PREPARATION_MESSAGE,
                )
            except StatusHistoryProgress:
                # An ambiguous POST has no retained ID. A bounded scan may be
                # inconclusive, but must not strand a published result in the DLQ.
                logging.getLogger(__name__).warning("record_preparation_history_incomplete")
                return
        else:
            try:
                message = await gateway.fetch_message(channel_id=channel_id, message_id=message_id)
            except StatusMessageMissing:
                message = None
            if message is not None and message.message_id != message_id:
                raise ValueError("Discord preparation message ID is inconsistent")
        if message is not None:
            _validate_message(
                message,
                channel_id=channel_id,
                author_id=author_id,
                content=_PREPARATION_MESSAGE,
                nonce=_preparation_nonce(record_id),
            )
            if message.reply_to_message_id != starter_message_id:
                raise ValueError("Discord preparation reply is inconsistent")
            await gateway.delete_own_message(channel_id=channel_id, message_id=message.message_id)
        if message_id is not None:
            self._store.clear_preparation_message(
                record_id=record_id,
                source_fingerprint=source_fingerprint,
                message_id=message_id,
            )


def pending_record_link_notification(
    *,
    record_id: str,
    source_fingerprint: str,
    created_at: datetime,
) -> dict[str, object]:
    """Build the content-free item written atomically with the Archive rows."""

    _require_record_id(record_id)
    if len(source_fingerprint) != 64:
        raise ValueError("source fingerprint is invalid")
    return {
        "PK": RECORD_LINK_NOTIFICATION_PK,
        "SK": record_id,
        "record_type": "record_link_notification",
        "schema_version": RECORD_LINK_NOTIFICATION_SCHEMA_VERSION,
        "source_fingerprint": source_fingerprint,
        "state": RecordLinkNotificationState.PENDING.value,
        "attempted": False,
        "created_at": _timestamp(created_at),
    }


def record_link_message(public_hostname: str, record_id: str) -> str:
    """Render fixed prose without question text, mentions, or private identifiers."""

    if _PUBLIC_HOSTNAME.fullmatch(public_hostname) is None:
        raise ValueError("Records public hostname is invalid")
    _require_record_id(record_id)
    url = f"https://{public_hostname}/records/{record_id}"
    return f"議論結果はこちらからも確認できます。\n[Webで議論結果を見る]({url})"


def _notification_nonce(record_id: str) -> str:
    digest = hashlib.sha256(f"record-link:{record_id}".encode()).digest()
    encoded = base64.urlsafe_b64encode(digest).decode().rstrip("=")
    return f"record-{encoded[:18]}"


def _preparation_nonce(record_id: str) -> str:
    digest = hashlib.sha256(f"record-preparation:{record_id}".encode()).digest()
    encoded = base64.urlsafe_b64encode(digest).decode().rstrip("=")
    return f"prep-{encoded[:18]}"


def _validate_message(
    message: DiscordStatusMessage,
    *,
    channel_id: str,
    author_id: str,
    content: str,
    nonce: str,
) -> None:
    if (
        message.channel_id != channel_id
        or message.author_id != author_id
        or message.content != content
        or (message.nonce is not None and message.nonce != nonce)
    ):
        raise ValueError("Discord record-link response is inconsistent")


def _timestamp(value: datetime) -> str:
    if value.tzinfo is None or value.utcoffset() is None:
        raise ValueError("record-link timestamp must be timezone-aware")
    return value.astimezone(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")


def _require_record_id(record_id: str) -> None:
    if _OPAQUE_RECORD_ID.fullmatch(record_id) is None:
        raise ValueError("record ID is invalid")


__all__ = (
    "RECORD_LINK_NOTIFICATION_PK",
    "RECORD_LINK_NOTIFICATION_SCHEMA_VERSION",
    "RecordLinkDiscordGateway",
    "RecordLinkGatewayFactory",
    "RecordLinkNotificationReceipt",
    "RecordLinkNotificationService",
    "RecordLinkNotificationState",
    "RecordLinkNotificationStore",
    "pending_record_link_notification",
    "record_link_message",
)
