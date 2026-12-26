"""Publish fenced DynamoDB outbox operations through discord.py."""

from __future__ import annotations

import asyncio
import hashlib
import io
import json
import logging
import math
from collections.abc import Mapping
from datetime import timedelta
from typing import Literal, TypedDict

import discord

from shittim_chest.adapters.discord.errors import (
    DiscordAdapterError,
    DiscordDeliveryConflict,
    DiscordDeliveryRejected,
    DiscordIdentityUnavailable,
    DiscordOutboxNotFound,
    DiscordPermissionDenied,
    DiscordRateLimited,
    DiscordThreadLocked,
    DiscordThreadUnavailable,
    DiscordUnavailable,
)
from shittim_chest.application.discord import (
    DISCORD_BOT_SLOTS,
    OUTBOX_CLAIM_SECONDS,
    DiscordBotSlot,
    DiscordDeliveryTarget,
    OutboxOperation,
    OutboxStatus,
    content_sha256,
)
from shittim_chest.application.errors import OutboxRecoveryAbandoned
from shittim_chest.application.models import DebateSnapshot, DeliveryAbandonReason
from shittim_chest.application.ports import (
    Clock,
    DebateImageStore,
    DiscordOutboxRepository,
    RepositoryTransactionConflict,
    RepositoryUnavailable,
)
from shittim_chest.domain.attachments import DebateImage

DEFAULT_HISTORY_LIMIT = 500
DEFAULT_RETRY_DELAY_SECONDS = 30.0
DISCORD_MAX_RATELIMIT_TIMEOUT_SECONDS = 300.0
DEFAULT_DELIVERY_TIMEOUT_SECONDS = 45.0
DEFAULT_COMPLETION_RETRIES = 3
DEFAULT_COMPLETION_RETRY_SECONDS = 0.1
_LOGGER = logging.getLogger("shittim_chest")

type _DeliveryConflictStage = Literal[
    "outbox_state", "source_image", "send_response", "history_reconciliation"
]
type _DeliveryConflictReason = Literal[
    "operation_abandoned",
    "source_size_mismatch",
    "source_hash_mismatch",
    "attachment_count_mismatch",
    "attachment_filename_mismatch",
    "attachment_size_invalid",
    "attachment_content_type_mismatch",
    "message_target_mismatch",
    "message_author_mismatch",
    "message_nonce_mismatch",
    "message_body_mismatch",
    "message_hash_mismatch",
    "history_duplicate_match",
    "history_limit_reached",
]


class _AttachmentSendKwargs(TypedDict, total=False):
    files: list[discord.File]


class DiscordPyPublisher:
    """Claim, reconcile, publish, and complete persisted Discord message chunks."""

    def __init__(
        self,
        *,
        clients: Mapping[DiscordBotSlot, discord.Client],
        outbox: DiscordOutboxRepository,
        clock: Clock,
        claim_owner: str,
        records_memorial_url: str | None = None,
        image_store: DebateImageStore | None = None,
        history_limit: int = DEFAULT_HISTORY_LIMIT,
        retry_delay_seconds: float = DEFAULT_RETRY_DELAY_SECONDS,
        delivery_timeout_seconds: float = DEFAULT_DELIVERY_TIMEOUT_SECONDS,
        completion_retries: int = DEFAULT_COMPLETION_RETRIES,
        completion_retry_seconds: float = DEFAULT_COMPLETION_RETRY_SECONDS,
    ) -> None:
        if set(clients) != set(DISCORD_BOT_SLOTS):
            raise ValueError("publisher requires exactly one client for each Discord Bot slot")
        if len({id(client) for client in clients.values()}) != len(DISCORD_BOT_SLOTS):
            raise ValueError("publisher Discord clients must be distinct")
        if any(
            client.http.max_ratelimit_timeout != DISCORD_MAX_RATELIMIT_TIMEOUT_SECONDS
            for client in clients.values()
        ):
            raise ValueError("publisher clients must set max_ratelimit_timeout to 300 seconds")
        if not claim_owner.strip():
            raise ValueError("claim owner must not be empty")
        if isinstance(history_limit, bool) or not isinstance(history_limit, int):
            raise TypeError("history limit must be an integer")
        if history_limit < 1:
            raise ValueError("history limit must be positive")
        if retry_delay_seconds <= 0:
            raise ValueError("retry delay must be positive")
        if not 0 < delivery_timeout_seconds < OUTBOX_CLAIM_SECONDS:
            raise ValueError("delivery timeout must be positive and shorter than the outbox claim")
        if (
            isinstance(completion_retries, bool)
            or not isinstance(completion_retries, int)
            or not 1 <= completion_retries <= 10
        ):
            raise ValueError("completion retries must be an integer between 1 and 10")
        if completion_retry_seconds < 0:
            raise ValueError("completion retry delay must not be negative")
        self._image_store = image_store
        self._clients = dict(clients)
        self._outbox = outbox
        self._clock = clock
        self._claim_owner = claim_owner
        self._records_memorial_url = records_memorial_url
        self._history_limit = history_limit
        self._retry_delay_seconds = retry_delay_seconds
        self._delivery_timeout_seconds = delivery_timeout_seconds
        self._completion_retries = completion_retries
        self._completion_retry_seconds = completion_retry_seconds

    async def publish_persisted(
        self,
        *,
        expected: DebateSnapshot,
        operation_id: str,
    ) -> OutboxOperation | None:
        """Publish one persisted operation, or return None when it is not claimable yet."""

        current = await self._outbox.get(
            debate_id=expected.state.debate_id,
            attempt_id=expected.state.attempt_id,
            operation_id=operation_id,
        )
        if current is None:
            raise DiscordOutboxNotFound
        if current.status is OutboxStatus.SENT:
            return current
        if current.status is OutboxStatus.ABANDONED:
            raise _delivery_conflict(current, stage="outbox_state", reason="operation_abandoned")

        claimed = await self._outbox.claim(
            expected=expected,
            operation_id=operation_id,
            claim_owner=self._claim_owner,
            at=self._clock.now(),
        )
        if claimed is None:
            return None

        delivery_timeout = self._delivery_timeout_seconds
        deadline_limited = False
        if claimed.deadline_at is not None:
            remaining = (claimed.deadline_at - self._clock.now()).total_seconds()
            if remaining <= 0:
                raise OutboxRecoveryAbandoned(DeliveryAbandonReason.DEADLINE_EXCEEDED.value)
            if remaining < delivery_timeout:
                delivery_timeout = remaining
                deadline_limited = True

        try:
            async with asyncio.timeout(delivery_timeout):
                client = self._ready_client(claimed.bot_slot)
                target = await self._resolve_target(client, expected, claimed)
                if isinstance(target, discord.Thread) and target.locked:
                    raise DiscordThreadLocked

                if claimed.delivery_attempt > 1:
                    reconciled = await self._find_existing(client, target, claimed)
                    if reconciled is not None:
                        message_id = reconciled.id
                    else:
                        message_id = await self._send(client, target, claimed)
                else:
                    message_id = await self._send(client, target, claimed)
            return await self._complete(expected, claimed, message_id)
        except asyncio.CancelledError:
            raise
        except TimeoutError as error:
            if deadline_limited:
                raise OutboxRecoveryAbandoned(
                    DeliveryAbandonReason.DEADLINE_EXCEEDED.value
                ) from error
            await self._reschedule(expected, claimed, self._retry_delay_seconds)
            raise DiscordUnavailable from error
        except DiscordAdapterError:
            raise
        except discord.RateLimited as error:
            await self._reschedule(expected, claimed, max(1.0, error.retry_after))
            raise DiscordRateLimited from error
        except discord.Forbidden as error:
            raise DiscordPermissionDenied from error
        except discord.NotFound as error:
            raise DiscordThreadUnavailable from error
        except discord.HTTPException as error:
            mapped = self._map_http_error(error)
            if mapped.retryable:
                await self._reschedule(expected, claimed, self._retry_after(error))
            raise mapped from error
        except OSError as error:
            await self._reschedule(expected, claimed, self._retry_delay_seconds)
            raise DiscordUnavailable from error

    async def reconcile_persisted(
        self,
        *,
        expected: DebateSnapshot,
        operation_id: str,
    ) -> OutboxOperation | None:
        """Inspect history without POSTing while a plan is terminating."""

        operation = await self._outbox.get(
            debate_id=expected.state.debate_id,
            attempt_id=expected.state.attempt_id,
            operation_id=operation_id,
        )
        if operation is None:
            raise DiscordOutboxNotFound
        if operation.status is OutboxStatus.SENT:
            return operation
        if operation.status is OutboxStatus.ABANDONED:
            return None
        if operation.delivery_attempt == 0:
            return None
        try:
            async with asyncio.timeout(self._delivery_timeout_seconds):
                client = self._ready_client(operation.bot_slot)
                target = await self._resolve_target(client, expected, operation)
                existing = await self._find_existing(client, target, operation)
            if existing is None:
                return None
            return await self._outbox.mark_reconciled_sent(
                expected=expected,
                operation=operation,
                message_id=str(existing.id),
                at=self._clock.now(),
            )
        except asyncio.CancelledError:
            raise
        except TimeoutError as error:
            raise DiscordUnavailable from error
        except DiscordAdapterError:
            raise
        except discord.Forbidden as error:
            raise DiscordPermissionDenied from error
        except discord.NotFound as error:
            raise DiscordThreadUnavailable from error
        except discord.HTTPException as error:
            raise self._map_http_error(error) from error
        except OSError as error:
            raise DiscordUnavailable from error

    def _ready_client(self, slot: DiscordBotSlot) -> discord.Client:
        client = self._clients[slot]
        if client.user is None or not client.is_ready():
            raise DiscordIdentityUnavailable
        return client

    async def _resolve_target(
        self,
        client: discord.Client,
        expected: DebateSnapshot,
        operation: OutboxOperation,
    ) -> discord.Thread | discord.TextChannel:
        if operation.thread_id != expected.thread_id:
            raise DiscordThreadUnavailable
        if (
            operation.delivery_target is DiscordDeliveryTarget.CHANNEL
            and operation.channel_id != expected.channel_id
        ):
            raise DiscordThreadUnavailable
        channel = client.get_channel(int(operation.delivery_target_id))
        if channel is None:
            channel = await client.fetch_channel(int(operation.delivery_target_id))
        if operation.delivery_target is DiscordDeliveryTarget.THREAD:
            if not isinstance(channel, discord.Thread):
                raise DiscordThreadUnavailable
        elif not isinstance(channel, discord.TextChannel):
            raise DiscordThreadUnavailable
        if str(channel.guild.id) != expected.guild_id:
            raise DiscordThreadUnavailable
        return channel

    async def _find_existing(
        self,
        client: discord.Client,
        target: discord.Thread | discord.TextChannel,
        operation: OutboxOperation,
    ) -> discord.Message | None:
        user = client.user
        if user is None:
            raise DiscordIdentityUnavailable
        matched: discord.Message | None = None
        inspected = 0
        async for message in target.history(
            limit=self._history_limit,
            after=operation.created_at,
            oldest_first=True,
        ):
            inspected += 1
            if message.author.id != user.id or str(message.nonce) != operation.nonce:
                continue
            self._validate_attachments(message, operation, stage="history_reconciliation")
            if message.content != operation.content:
                raise _delivery_conflict(
                    operation, stage="history_reconciliation", reason="message_body_mismatch"
                )
            if content_sha256(message.content) != operation.content_hash:
                raise _delivery_conflict(
                    operation, stage="history_reconciliation", reason="message_hash_mismatch"
                )
            if matched is not None:
                raise _delivery_conflict(
                    operation, stage="history_reconciliation", reason="history_duplicate_match"
                )
            matched = message
        if inspected >= self._history_limit:
            raise _delivery_conflict(
                operation, stage="history_reconciliation", reason="history_limit_reached"
            )
        return matched

    def _validate_message(
        self,
        client: discord.Client,
        message: discord.Message,
        operation: OutboxOperation,
    ) -> None:
        self._validate_attachments(message, operation, stage="send_response")
        user = client.user
        if user is None:
            raise DiscordIdentityUnavailable
        if str(message.channel.id) != operation.delivery_target_id:
            raise _delivery_conflict(
                operation, stage="send_response", reason="message_target_mismatch"
            )
        if message.author.id != user.id:
            raise _delivery_conflict(
                operation, stage="send_response", reason="message_author_mismatch"
            )
        if str(message.nonce) != operation.nonce:
            raise _delivery_conflict(
                operation, stage="send_response", reason="message_nonce_mismatch"
            )
        if message.content != operation.content:
            raise _delivery_conflict(
                operation, stage="send_response", reason="message_body_mismatch"
            )
        if content_sha256(message.content) != operation.content_hash:
            raise _delivery_conflict(
                operation, stage="send_response", reason="message_hash_mismatch"
            )

    @staticmethod
    def _validate_attachments(
        message: discord.Message,
        operation: OutboxOperation,
        *,
        stage: _DeliveryConflictStage,
    ) -> None:
        if not operation.attachments:
            return
        actual = message.attachments
        if len(actual) != len(operation.attachments):
            raise _delivery_conflict(operation, stage=stage, reason="attachment_count_mismatch")
        for received, expected in zip(actual, operation.attachments, strict=True):
            if received.filename != _image_filename(expected):
                raise _delivery_conflict(
                    operation, stage=stage, reason="attachment_filename_mismatch"
                )
            # Discord may rewrite an image representation after upload. Source
            # length/checksum are checked before POST; returned size need only be positive.
            if received.size <= 0:
                raise _delivery_conflict(operation, stage=stage, reason="attachment_size_invalid")
            # Discord's attachment content_type is optional response metadata.
            # Persisted source bytes, returned filename, and any present MIME
            # still have to match; missing MIME does not invalidate the upload.
            if received.content_type is not None and received.content_type != expected.content_type:
                raise _delivery_conflict(
                    operation, stage=stage, reason="attachment_content_type_mismatch"
                )

    async def _send(
        self,
        client: discord.Client,
        target: discord.Thread | discord.TextChannel,
        operation: OutboxOperation,
    ) -> int:
        files: list[discord.File] = []
        if operation.attachments:
            if self._image_store is None:
                raise DiscordDeliveryRejected
            if not target.permissions_for(target.guild.me).attach_files:
                raise DiscordPermissionDenied
            for image in operation.attachments:
                content = await self._image_store.load_original(image)
                if len(content) != image.size_bytes:
                    raise _delivery_conflict(
                        operation, stage="source_image", reason="source_size_mismatch"
                    )
                if hashlib.sha256(content).hexdigest() != image.sha256:
                    raise _delivery_conflict(
                        operation, stage="source_image", reason="source_hash_mismatch"
                    )
                files.append(
                    discord.File(
                        io.BytesIO(content),
                        filename=_image_filename(image),
                        description="討論の参考画像",
                    )
                )
        send_kwargs: _AttachmentSendKwargs = {"files": files} if files else {}
        try:
            message = await target.send(
                operation.content,
                nonce=operation.nonce,
                allowed_mentions=discord.AllowedMentions.none(),
                suppress_embeds=not operation.allows_memorial_preview(self._records_memorial_url),
                **send_kwargs,
            )
        finally:
            for file in files:
                file.close()
        self._validate_message(client, message, operation)
        return message.id

    async def _complete(
        self,
        expected: DebateSnapshot,
        operation: OutboxOperation,
        message_id: int,
    ) -> OutboxOperation:
        completion_at = self._clock.now()
        for retry in range(self._completion_retries + 1):
            try:
                return await self._outbox.mark_sent(
                    expected=expected,
                    operation=operation,
                    message_id=str(message_id),
                    at=completion_at,
                )
            except RepositoryTransactionConflict as error:
                if not error.retryable or retry >= self._completion_retries:
                    raise
            except RepositoryUnavailable:
                if retry >= self._completion_retries:
                    raise
            await asyncio.sleep(self._completion_retry_seconds * (2**retry))
        raise AssertionError("bounded outbox completion retries did not terminate")

    async def _reschedule(
        self,
        expected: DebateSnapshot,
        operation: OutboxOperation,
        delay_seconds: float,
    ) -> None:
        at = self._clock.now()
        await self._outbox.reschedule(
            expected=expected,
            operation=operation,
            at=at,
            next_retry_at=at + timedelta(seconds=delay_seconds),
        )

    def _map_http_error(self, error: discord.HTTPException) -> DiscordAdapterError:
        if error.status == 429:
            return DiscordRateLimited()
        if error.status in {408, 409} or error.status >= 500:
            return DiscordUnavailable()
        return DiscordDeliveryRejected()

    def _retry_after(self, error: discord.HTTPException) -> float:
        raw = error.response.headers.get("Retry-After")
        if raw is None:
            return self._retry_delay_seconds
        try:
            parsed = float(raw)
        except TypeError, ValueError:
            return self._retry_delay_seconds
        if not math.isfinite(parsed) or parsed <= 0:
            return self._retry_delay_seconds
        return max(1.0, parsed)


def _delivery_conflict(
    operation: OutboxOperation,
    *,
    stage: _DeliveryConflictStage,
    reason: _DeliveryConflictReason,
) -> DiscordDeliveryConflict:
    """Record only fixed check labels and opaque correlation before failing closed."""

    _LOGGER.warning(
        json.dumps(
            {
                "severity": "WARNING",
                "event": "discord_delivery_conflict",
                "debate_id": str(operation.debate_id),
                "stage": stage,
                "reason": reason,
                "action": "attachment" if operation.attachments else "message",
                "phase": operation.phase.value if operation.phase is not None else None,
                "delivery_sequence": operation.delivery_sequence,
                "delivery_attempt": operation.delivery_attempt,
            },
            sort_keys=True,
            separators=(",", ":"),
        )
    )
    return DiscordDeliveryConflict()


def _image_filename(image: DebateImage) -> str:
    # IDs and checksum are opaque; do not publish the original private filename.
    extension = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}[image.content_type]
    return f"{image.attachment_id}-{image.sha256[:16]}.{extension}"
