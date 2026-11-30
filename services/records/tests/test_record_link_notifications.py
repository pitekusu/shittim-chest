"""Focused record-link delivery tests without AWS or Discord network access."""

from __future__ import annotations

import asyncio
from dataclasses import replace

import pytest
from shittim_chest.application.status_publication import (
    DiscordStatusButton,
    DiscordStatusMessage,
    StatusDeliveryErrorCode,
    StatusHistoryCheckpoint,
    StatusHistoryProgress,
    StatusMessageMissing,
    has_exact_status_publication_marker,
)
from tests.factories import NOW, completed_snapshot, presentation

from shittim_records.archive import project_completed_debate
from shittim_records.record_link_notifications import (
    RecordLinkNotificationReceipt,
    RecordLinkNotificationService,
    RecordLinkNotificationState,
)

HMAC_KEY = b"records-test-key-that-is-longer-than-32-bytes"
BOT_ID = "9" * 18
MESSAGE_ID = "8" * 18
GUILD_ID = "1" * 18
CHANNEL_ID = "2" * 18
STARTER_MESSAGE_ID = "3" * 18
THREAD_ID = "4" * 18
PREPARATION_ID = "7" * 18
PREPARATION_CONTENT = "Web公開の準備中です。1分程度かかります。"


class FakeStore:
    def __init__(self, receipt: RecordLinkNotificationReceipt | None) -> None:
        self.receipt = receipt
        self.attempted = 0
        self.sent = 0
        self.preparation_id: str | None = None

    def load_preparation_message(self, *, record_id: str, source_fingerprint: str) -> str | None:
        assert record_id == PROJECTION.record_id
        assert source_fingerprint == PROJECTION.source_fingerprint
        return self.preparation_id

    def remember_preparation_message(
        self, *, record_id: str, source_fingerprint: str, message_id: str
    ) -> None:
        assert record_id == PROJECTION.record_id
        assert source_fingerprint == PROJECTION.source_fingerprint
        self.preparation_id = message_id

    def clear_preparation_message(
        self, *, record_id: str, source_fingerprint: str, message_id: str
    ) -> None:
        assert record_id == PROJECTION.record_id
        assert source_fingerprint == PROJECTION.source_fingerprint
        assert self.preparation_id == message_id
        self.preparation_id = None

    def load(
        self,
        *,
        record_id: str,
        source_fingerprint: str,
    ) -> RecordLinkNotificationReceipt | None:
        if self.receipt is None:
            return None
        assert self.receipt.record_id == record_id
        assert self.receipt.source_fingerprint == source_fingerprint
        return self.receipt

    def mark_attempted(
        self,
        *,
        record_id: str,
        source_fingerprint: str,
        at: object,
    ) -> None:
        assert self.receipt is not None
        assert self.receipt.record_id == record_id
        assert self.receipt.source_fingerprint == source_fingerprint
        assert at == NOW
        self.attempted += 1
        self.receipt = replace(self.receipt, attempted=True)

    def mark_sent(
        self,
        *,
        record_id: str,
        source_fingerprint: str,
        at: object,
    ) -> None:
        assert self.receipt is not None
        assert self.receipt.record_id == record_id
        assert self.receipt.source_fingerprint == source_fingerprint
        assert at == NOW
        self.sent += 1
        self.receipt = replace(self.receipt, state=RecordLinkNotificationState.SENT)


class FakeGateway:
    def __init__(
        self, *, existing: bool = False, fail_create: bool = False, legacy: bool = False
    ) -> None:
        self.existing = existing
        self.legacy = legacy
        self.fail_create = fail_create
        self.find_calls: list[dict[str, object]] = []
        self.create_calls: list[dict[str, object]] = []
        self.edit_calls: list[dict[str, object]] = []
        self.preparation: DiscordStatusMessage | None = None
        self.preparation_history_incomplete = False
        self.preparation_history_lookups = 0
        self.events: list[str] = []

    async def current_bot_user_id(self) -> str:
        return BOT_ID

    async def find_by_nonce(self, **kwargs: object) -> DiscordStatusMessage | None:
        self.find_calls.append(kwargs)
        if not self.existing:
            return None
        message = replace(self._message(kwargs), nonce=None)
        if self.legacy:
            message = replace(message, content=f"{message.content}\n識別子: {PROJECTION.record_id}")
        if not has_exact_status_publication_marker(
            message.content, str(kwargs["operation_marker"])
        ):
            return None
        return message

    async def create_message(self, **kwargs: object) -> DiscordStatusMessage:
        self.events.append("result")
        self.create_calls.append(kwargs)
        if self.fail_create:
            raise RuntimeError("Discord unavailable")
        return self._message(kwargs)

    async def create_reply(self, **kwargs: object) -> DiscordStatusMessage:
        self.events.append("preparation")
        assert kwargs["channel_id"] == CHANNEL_ID
        assert kwargs["reply_to_message_id"] == STARTER_MESSAGE_ID
        assert kwargs["content"] == PREPARATION_CONTENT
        self.preparation = replace(
            self._message(kwargs),
            message_id=PREPARATION_ID,
            reply_to_message_id=STARTER_MESSAGE_ID,
        )
        return self.preparation

    async def find_reply(self, **kwargs: object) -> DiscordStatusMessage | None:
        self.preparation_history_lookups += 1
        assert kwargs == {
            "channel_id": CHANNEL_ID,
            "author_id": BOT_ID,
            "reply_to_message_id": STARTER_MESSAGE_ID,
            "content": PREPARATION_CONTENT,
        }
        if self.preparation_history_incomplete:
            raise StatusHistoryProgress(
                StatusDeliveryErrorCode.UNAVAILABLE,
                checkpoint=StatusHistoryCheckpoint(history_verified_head_message_id=MESSAGE_ID),
            )
        return None if self.preparation is None else replace(self.preparation, nonce=None)

    async def delete_own_message(self, *, channel_id: str, message_id: str) -> None:
        assert channel_id == CHANNEL_ID and message_id == PREPARATION_ID
        self.events.append("delete")
        self.preparation = None

    async def fetch_message(self, *, channel_id: str, message_id: str) -> DiscordStatusMessage:
        assert channel_id == CHANNEL_ID and message_id == PREPARATION_ID
        if self.preparation is None:
            raise StatusMessageMissing
        return replace(self.preparation, nonce=None)

    async def edit_message(self, **kwargs: object) -> DiscordStatusMessage:
        self.edit_calls.append(kwargs)
        return replace(self._message(kwargs), nonce=None)

    @staticmethod
    def _message(kwargs: dict[str, object]) -> DiscordStatusMessage:
        button = kwargs.get("button")
        nonce = kwargs.get("nonce")
        return DiscordStatusMessage(
            message_id=MESSAGE_ID,
            channel_id=str(kwargs["channel_id"]),
            author_id=BOT_ID,
            content=str(kwargs.get("content") or EXPECTED_CONTENT),
            nonce=str(nonce) if nonce is not None else None,
            buttons=(button,) if isinstance(button, DiscordStatusButton) else (),
        )


class FakeGatewayFactory:
    def __init__(self, gateway: FakeGateway) -> None:
        self.gateway = gateway

    async def create(self, snapshot: object) -> FakeGateway:
        assert snapshot is SNAPSHOT
        return self.gateway


SNAPSHOT = replace(
    completed_snapshot(),
    guild_id=GUILD_ID,
    channel_id=CHANNEL_ID,
    starter_message_id=STARTER_MESSAGE_ID,
    thread_id=THREAD_ID,
)
PROJECTION = project_completed_debate(
    SNAPSHOT,
    identity_hmac_key=HMAC_KEY,
    presentation=presentation(),
    projected_at=NOW,
)
EXPECTED_CONTENT = (
    "議論結果はこちらからも確認できます。\n"
    f"[Webで議論結果を見る](https://shittim.pitekusu.dev/records/{PROJECTION.record_id})"
)


def receipt(*, attempted: bool = False) -> RecordLinkNotificationReceipt:
    return RecordLinkNotificationReceipt(
        record_id=PROJECTION.record_id,
        source_fingerprint=PROJECTION.source_fingerprint,
        state=RecordLinkNotificationState.PENDING,
        attempted=attempted,
    )


def service(
    store: FakeStore,
    gateway: FakeGateway,
    *,
    follow_ups_enabled: bool = False,
) -> RecordLinkNotificationService:
    return RecordLinkNotificationService(
        store=store,
        gateway_factory=FakeGatewayFactory(gateway),
        public_hostname="shittim.pitekusu.dev",
        follow_ups_enabled=follow_ups_enabled,
    )


def publish(value: RecordLinkNotificationService, *, clear_preparation: bool = False) -> None:
    value.publish(
        snapshot=SNAPSHOT,
        record_id=PROJECTION.record_id,
        source_fingerprint=PROJECTION.source_fingerprint,
        now=NOW,
        clear_preparation=clear_preparation,
    )


def announce_preparation(value: RecordLinkNotificationService) -> None:
    value.announce_preparation(
        snapshot=SNAPSHOT,
        record_id=PROJECTION.record_id,
        source_fingerprint=PROJECTION.source_fingerprint,
    )


@pytest.mark.parametrize("receipt_stored", [True, False])
def test_preparation_reply_stays_until_publication_then_is_deleted_before_result(
    receipt_stored: bool,
) -> None:
    store = FakeStore(None)
    gateway = FakeGateway()
    notifications = service(store, gateway, follow_ups_enabled=True)

    announce_preparation(notifications)
    publish(notifications, clear_preparation=True)
    assert gateway.events == ["preparation"]
    if not receipt_stored:
        store.preparation_id = None
    gateway.preparation_history_incomplete = receipt_stored

    store.receipt = receipt()
    publish(notifications, clear_preparation=True)
    publish(notifications, clear_preparation=True)
    assert gateway.events == ["preparation", "delete", "result"]
    button = gateway.create_calls[0]["button"]
    assert isinstance(button, DiscordStatusButton)
    assert button.label == "更問する"
    assert store.sent == 1
    assert store.preparation_id is None
    assert gateway.preparation_history_lookups == int(not receipt_stored)


def test_retry_delivers_result_after_preparation_was_already_deleted() -> None:
    store = FakeStore(receipt())
    gateway = FakeGateway(fail_create=True)
    notifications = service(store, gateway)
    announce_preparation(notifications)

    with pytest.raises(RuntimeError, match="Discord unavailable"):
        publish(notifications, clear_preparation=True)

    gateway.fail_create = False
    publish(notifications, clear_preparation=True)

    assert gateway.events == ["preparation", "delete", "result", "result"]
    assert store.sent == 1


def test_incomplete_history_without_reply_id_still_delivers_result(caplog) -> None:
    store = FakeStore(receipt())
    gateway = FakeGateway()
    gateway.preparation_history_incomplete = True

    publish(service(store, gateway), clear_preparation=True)

    assert gateway.events == ["result"]
    assert store.sent == 1
    assert "record_preparation_history_incomplete" in caplog.text


def test_already_gone_reply_with_known_id_does_not_require_history() -> None:
    store = FakeStore(receipt())
    gateway = FakeGateway()
    notifications = service(store, gateway)
    announce_preparation(notifications)
    gateway.preparation = None
    gateway.preparation_history_incomplete = True

    publish(notifications, clear_preparation=True)

    assert gateway.events == ["preparation", "result"]
    assert gateway.preparation_history_lookups == 0
    assert store.preparation_id is None
    assert store.sent == 1


def test_first_attempt_posts_to_parent_chat_after_marking_attempted() -> None:
    store = FakeStore(receipt())
    gateway = FakeGateway()

    publish(service(store, gateway))

    assert store.attempted == 1
    assert store.sent == 1
    assert gateway.find_calls == []
    assert gateway.create_calls == [
        {
            "channel_id": SNAPSHOT.channel_id,
            "content": EXPECTED_CONTENT,
            "nonce": gateway.create_calls[0]["nonce"],
            "button": None,
        }
    ]
    assert len(str(gateway.create_calls[0]["nonce"])) <= 25
    assert SNAPSHOT.thread_id != gateway.create_calls[0]["channel_id"]


@pytest.mark.parametrize("fails", [False, True])
def test_preview_preparation_precedes_post_and_failure_still_delivers_once(fails: bool) -> None:
    store, gateway = FakeStore(receipt()), FakeGateway()
    calls: list[str] = []

    class Preparer:
        async def prepare(self, record_id: str) -> None:
            assert gateway.create_calls == []
            assert store.attempted == 0
            calls.append(record_id)
            if fails:
                raise TimeoutError("optional preparation timeout")
            await asyncio.sleep(0)

    value = RecordLinkNotificationService(
        store=store,
        gateway_factory=FakeGatewayFactory(gateway),
        public_hostname="shittim.pitekusu.dev",
        preview_preparer=Preparer(),
    )
    publish(value)
    publish(value)
    assert calls == [PROJECTION.record_id]
    assert len(gateway.create_calls) == 1
    assert store.sent == 1
    assert gateway.create_calls[0]["button"] is None


def test_preview_deadline_cancels_preparation_but_still_posts_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from shittim_records import record_link_notifications

    monkeypatch.setattr(record_link_notifications, "PREVIEW_PREPARATION_TIMEOUT_SECONDS", 0.01)
    store, gateway = FakeStore(receipt()), FakeGateway()
    cancelled: list[bool] = []

    class Preparer:
        async def prepare(self, record_id: str) -> None:
            try:
                await asyncio.Event().wait()
            finally:
                cancelled.append(True)
            raise AssertionError("unreachable")

    value = RecordLinkNotificationService(
        store=store,
        gateway_factory=FakeGatewayFactory(gateway),
        public_hostname="shittim.pitekusu.dev",
        preview_preparer=Preparer(),
    )
    publish(value)
    publish(value)
    assert cancelled == [True]
    assert len(gateway.create_calls) == 1
    assert gateway.create_calls[0]["button"] is None
    assert store.sent == 1


@pytest.mark.parametrize("legacy", [False, True])
def test_retry_recovers_existing_message_without_duplicate_post(legacy: bool) -> None:
    store = FakeStore(receipt(attempted=True))
    gateway = FakeGateway(existing=True, legacy=legacy)

    publish(service(store, gateway))

    assert store.attempted == 0
    assert store.sent == 1
    assert gateway.create_calls == []
    assert gateway.find_calls[0]["channel_id"] == SNAPSHOT.channel_id
    assert gateway.find_calls[0]["after_message_id"] == SNAPSHOT.starter_message_id
    assert gateway.find_calls[0]["operation_marker"] == PROJECTION.record_id


def test_missing_receipt_does_not_post_historical_projection() -> None:
    store = FakeStore(None)
    gateway = FakeGateway()

    publish(service(store, gateway))

    assert store.attempted == 0
    assert store.sent == 0
    assert gateway.find_calls == []
    assert gateway.create_calls == []


def test_enabled_notice_adds_one_button_and_reconciles_an_existing_post() -> None:
    new_store, new_gateway = FakeStore(receipt()), FakeGateway()
    publish(service(new_store, new_gateway, follow_ups_enabled=True))
    button = new_gateway.create_calls[0]["button"]
    assert isinstance(button, DiscordStatusButton)
    assert button.label == "更問する"
    assert new_gateway.edit_calls == []
    assert new_store.sent == 1

    retry_store = FakeStore(receipt(attempted=True))
    retry_gateway = FakeGateway(existing=True, legacy=True)
    publish(service(retry_store, retry_gateway, follow_ups_enabled=True))
    assert retry_gateway.create_calls == []
    assert retry_gateway.edit_calls == [
        {
            "button": button,
            "channel_id": SNAPSHOT.channel_id,
            "content": f"{EXPECTED_CONTENT}\n識別子: {PROJECTION.record_id}",
            "message_id": MESSAGE_ID,
        }
    ]
    assert retry_store.sent == 1


def test_failed_discord_post_keeps_receipt_pending_for_stream_retry() -> None:
    store = FakeStore(receipt())
    gateway = FakeGateway(fail_create=True)

    with pytest.raises(RuntimeError, match="Discord unavailable"):
        publish(service(store, gateway))

    assert store.attempted == 1
    assert store.sent == 0
    assert store.receipt is not None
    assert store.receipt.state is RecordLinkNotificationState.PENDING
