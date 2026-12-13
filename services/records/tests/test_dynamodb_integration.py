"""DynamoDB Local integration for Records OAuth, Session, and read pagination."""

from __future__ import annotations

import asyncio
import os
import time
import uuid
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any, cast
from unittest.mock import Mock

import boto3
import pytest
from mypy_boto3_dynamodb.client import DynamoDBClient
from shittim_chest.adapters.dynamodb.codec import marshal_item, unmarshal_item
from shittim_chest.adapters.dynamodb.serializer import (
    DynamoItem,
    deserialize_affection_profile,
    serialize_affection_profile,
)
from shittim_chest.domain.affection import AffectionProfile, MemorialUnlock
from shittim_chest.domain.debate_content import ParticipantSlot
from shittim_chest.domain.identifiers import DebateId
from tests.factories import NOW, completed_snapshot, presentation
from tests.test_mobile_auth_adapters import mobile_session, mobile_states
from tests.test_momotalk import ROOM_ID, START, WEEK
from tests.test_momotalk import snapshot as momotalk_snapshot
from tests.test_momotalk_announcements import ready_room

from shittim_records.adapters import ArchiveRepository, ProjectionConflict
from shittim_records.admin import AdminFailure, PromptRevisionSummary
from shittim_records.admin_adapters import DynamoPromptAuditStore
from shittim_records.archive import project_completed_debate
from shittim_records.auth import AuthFailure, OAuthState, SessionRecord
from shittim_records.auth_adapters import DynamoAuthStore
from shittim_records.contracts import RecordSearchRequest
from shittim_records.cost_adapters import DynamoCostLedgerStore
from shittim_records.costs import ProviderDailyCost, ProviderDailyRate
from shittim_records.gallery_projection import GalleryProjector
from shittim_records.inspector_translation_adapters import DynamoInspectorTranslationStore
from shittim_records.inspector_translations import (
    InspectorJapaneseSummary,
    inspector_description,
)
from shittim_records.memorial import MemorialFailure
from shittim_records.memorial_adapters import DynamoMemorialRepository
from shittim_records.mobile_auth import MobileSessionRecord
from shittim_records.mobile_auth_adapters import DynamoMobileAuthStore
from shittim_records.mobile_notification_adapters import DynamoMobileNotificationStore
from shittim_records.mobile_notifications import (
    DELIVERY_PREFIX,
    DEVICE_PK,
    OUTBOX_PK,
    NotificationDevice,
    device_token_hash,
    timestamp,
)
from shittim_records.momotalk_adapters import DynamoMomotalkStore, MomotalkInputSource
from shittim_records.momotalk_announcements import RECEIPTS_PK, DynamoMomotalkAnnouncements
from shittim_records.projector import project_affection_profile
from shittim_records.ranking_adapters import DynamoRankingSnapshotStore, DynamoRankingSource
from shittim_records.rankings import RankingService
from shittim_records.read_adapters import DynamoRecordsReader
from shittim_records.read_api import CursorCodec, RecordsReadService
from shittim_records.record_link_adapters import DynamoRecordLinkNotificationStore


def test_preparation_receipt_converges_without_overwriting_a_different_message(
    dynamodb_client: DynamoDBClient,
    table_names: tuple[str, str, str],
) -> None:
    _, _, table = table_names
    store = DynamoRecordLinkNotificationStore(dynamodb_client, table)
    record_id = "x" * 43
    source = {"record_id": record_id, "source_fingerprint": "a" * 64}
    other_source = {**source, "source_fingerprint": "b" * 64}
    assert store.load_preparation_message(**source) is None
    store.clear_preparation_message(**source, message_id="500")
    store.remember_preparation_message(**source, message_id="500")
    store.remember_preparation_message(**source, message_id="500")

    for mismatched, message_id in ((source, "501"), (other_source, "500")):
        with pytest.raises(ProjectionConflict):
            store.remember_preparation_message(**mismatched, message_id=message_id)
        with pytest.raises(ProjectionConflict):
            store.clear_preparation_message(**mismatched, message_id=message_id)
    assert store.load_preparation_message(**source) == "500"

    store.clear_preparation_message(**source, message_id="500")
    store.clear_preparation_message(**source, message_id="500")
    assert store.load_preparation_message(**source) is None
    with pytest.raises(ProjectionConflict):
        store.remember_preparation_message(**source, message_id="500")
    key = {"PK": "RECORD_LINK_NOTIFICATION", "SK": f"PREPARATION#{record_id}"}
    item = dynamodb_client.get_item(TableName=table, Key=marshal_item(key), ConsistentRead=True)
    assert unmarshal_item(item["Item"]) == {
        **key,
        "source_fingerprint": source["source_fingerprint"],
    }
    assert store.load(**source) is None


def test_gallery_thumbnail_receipt_replaces_only_the_expected_source_once(
    dynamodb_client: DynamoDBClient,
    table_names: tuple[str, str, str],
) -> None:
    _, source, statistics = table_names
    guild = "1" * 17
    projector = GalleryProjector(
        dynamodb_client,
        Mock(),
        source_table_name=source,
        statistics_table_name=statistics,
        media_bucket_name="local-media",
        guild_id=guild,
    )
    key = {"PK": f"GACHA#GALLERY#{guild}", "SK": "RESULT#test"}
    projection: DynamoItem = {**key, "stored": {"version_id": "version"}}
    thumbnail: DynamoItem = {"version_id": "derived-version"}
    assert projector._put_new(projection)
    assert not projector._put_new(projection)
    assert not projector._put_thumbnail({**key, "stored": {"version_id": "wrong"}}, thumbnail)
    assert projector._put_thumbnail(projection, thumbnail)
    assert not projector._put_thumbnail(projection, {"version_id": "replacement"})
    result = dynamodb_client.get_item(TableName=statistics, Key=marshal_item(key))
    assert unmarshal_item(result["Item"]) == {**projection, "thumbnail": thumbnail}


def test_search_and_requester_candidates_roundtrip_real_gsi_pagination(
    dynamodb_client: DynamoDBClient,
    table_names: tuple[str, str, str],
) -> None:
    session_table, archive_table, statistics_table = table_names
    repository = ArchiveRepository(dynamodb_client, archive_table)
    record_ids: list[str] = []
    requester_keys: dict[str, str] = {}
    for number in range(7):
        snapshot = completed_snapshot()
        assert snapshot.terminal_delivery is not None
        owner = "other" if number == 6 else "teacher"
        completed_at = NOW + timedelta(seconds=number)
        projection = project_completed_debate(
            replace(
                snapshot,
                state=replace(snapshot.state, updated_at=completed_at),
                question="prefix " * 30 + "searchable ending" if number != 5 else "unrelated",
                requester_id=owner,
                requester_display_name=f"Stored {owner}",
                terminal_delivery=replace(snapshot.terminal_delivery, completed_at=completed_at),
            ),
            identity_hmac_key=b"records-test-key-that-is-longer-than-32-bytes",
            presentation=presentation(),
            projected_at=completed_at,
        )
        assert repository.put_projection(projection)
        record_ids.append(projection.record_id)
        meta = next(item for item in projection.items if item["SK"] == "META")
        requester_keys[owner] = cast(str, meta["requester_key"])
    for owner, key in requester_keys.items():
        dynamodb_client.put_item(
            TableName=session_table,
            Item=marshal_item(
                {
                    "PK": "PROFILE#REQUESTER",
                    "SK": key,
                    "schema_version": 1,
                    "record_type": "requester_profile",
                    "display_name": "Renamed teacher" if owner == "teacher" else "Other requester",
                    "avatar_asset_key": f"requesters/{owner}.webp",
                    "updated_at": NOW.isoformat(),
                }
            ),
        )
    reader = DynamoRecordsReader(
        dynamodb_client,
        cast(Any, _NoopS3()),
        archive_table_name=archive_table,
        statistics_table_name=statistics_table,
        session_table_name=session_table,
        media_bucket_name="media",
    )
    for _attempt in range(20):
        indexed = reader.list_meta(
            limit=50, sort="newest", winner="participant-b", exclusive_start_key=None
        )
        all_records = reader.list_meta(
            limit=50, sort="newest", winner=None, exclusive_start_key=None
        )
        if len(indexed.items) == 7 and len(all_records.items) == 7:
            break
        time.sleep(0.05)
    else:
        raise AssertionError("DynamoDB Local GSI did not expose every search record")
    records = RecordsReadService(reader=reader, cursor_codec=CursorCodec(b"s" * 32))
    query = RecordSearchRequest(
        search="SEARCHABLE ENDING", requester="Renamed teacher", winner="participant-b", limit=2
    )
    first = records.search_records(query=query, now=NOW)
    assert [item.record_id for item in first.items] == [record_ids[4], record_ids[3]]
    assert first.next_cursor is not None
    second = records.search_records(
        query=query.model_copy(update={"cursor": first.next_cursor}), now=NOW
    )
    assert [item.record_id for item in second.items] == [record_ids[2], record_ids[1]]
    assert second.next_cursor is not None
    third = records.search_records(
        query=query.model_copy(update={"cursor": second.next_cursor}), now=NOW
    )
    assert [item.record_id for item in third.items] == [record_ids[0]]
    assert third.next_cursor is None
    assert all("searchable ending" not in item.question_preview for item in first.items)
    requesters = records.list_requesters(cursor=None, now=NOW)
    assert [item.display_name for item in requesters.items] == [
        "Other requester",
        "Renamed teacher",
    ]
    assert all(item.avatar.kind == "image" for item in requesters.items)
    assert requesters.next_cursor is None
    assert (
        records.search_records(
            query=query.model_copy(update={"winner": "participant-a"}), now=NOW
        ).items
        == ()
    )


@pytest.mark.parametrize("reasons_recorded", (False, True))
def test_affection_reason_archive_roundtrip_and_replay_do_not_backfill_legacy_record(
    dynamodb_client: DynamoDBClient,
    table_names: tuple[str, str, str],
    reasons_recorded: bool,
) -> None:
    from shittim_chest.domain import (
        AFFECTION_RULES_VERSION,
        AffectionAssessment,
        AffectionAssessmentStatus,
        AffectionReasonStatus,
        ParticipantAffection,
    )

    session_table, archive_table, statistics_table = table_names
    assessment = AffectionAssessment(
        status=AffectionAssessmentStatus.APPLIED,
        rules_version=AFFECTION_RULES_VERSION,
        participants=tuple(
            ParticipantAffection(
                slot,
                500,
                0,
                0,
                500,
                reason="質問の工夫に好感を持ちました。"
                if reasons_recorded and slot is ParticipantSlot.PARTICIPANT_A
                else None,
                reason_status=AffectionReasonStatus.AVAILABLE
                if reasons_recorded and slot is ParticipantSlot.PARTICIPANT_A
                else AffectionReasonStatus.UNAVAILABLE
                if reasons_recorded
                else AffectionReasonStatus.NOT_RECORDED,
            )
            for slot in ParticipantSlot
        ),
        assessed_at=NOW,
    )
    projection = project_completed_debate(
        replace(completed_snapshot(), affection_assessment=assessment),
        identity_hmac_key=b"records-test-key-that-is-longer-than-32-bytes",
        presentation=presentation(),
        projected_at=NOW,
    )
    repository = ArchiveRepository(dynamodb_client, archive_table)
    assert repository.put_projection(projection)
    reader = DynamoRecordsReader(
        dynamodb_client,
        cast(Any, _NoopS3()),
        archive_table_name=archive_table,
        statistics_table_name=statistics_table,
        session_table_name=session_table,
        media_bucket_name="media",
    )
    stored_before = reader.load_record(record_id=projection.record_id)
    assert not repository.put_projection(projection)
    assert reader.load_record(record_id=projection.record_id) == stored_before
    meta = next(item for item in stored_before if item["SK"] == "META")
    affection = meta["affection"]
    assert isinstance(affection, dict)
    entries = affection["participants"]
    assert isinstance(entries, list)
    assert all(
        isinstance(item, dict) and ("reason" in item) == reasons_recorded for item in entries
    )
    detail = RecordsReadService(reader=reader, cursor_codec=CursorCodec(b"s" * 32)).get_record(
        record_id=projection.record_id, now=NOW
    )
    assert detail.affection is not None
    assert detail.affection.participants[0].reason == assessment.participants[0].reason
    assert all(
        entry.reason_status == original.reason_status.value
        for entry, original in zip(
            detail.affection.participants, assessment.participants, strict=True
        )
    )


@pytest.mark.parametrize("condition", ["live", "revoked", "expired", "changed"])
def test_mobile_admission_and_session_fence_are_atomic(
    dynamodb_client: DynamoDBClient,
    table_names: tuple[str, str, str],
    memorial_source_table: str,
    condition: str,
) -> None:
    from shittim_chest.adapters.dynamodb.control_records import DynamoDbControlRecordInitializer
    from shittim_chest.application.scale_to_zero import IngressRequest
    from tests.test_mobile_debate import CHANNEL, GUILD, KEY, REQUEST_ID, USER, Sessions
    from tests.test_mobile_debate import NOW as MOBILE_NOW

    from shittim_records.mobile_auth_adapters import _session_item
    from shittim_records.mobile_debate_adapters import DynamoMobileDebateRepository

    session = Sessions().session
    assert session is not None
    # Production already has its deployment-owned counter/lock manifest.
    DynamoDbControlRecordInitializer(
        client=dynamodb_client, table_name=memorial_source_table
    ).initialize()
    session_table, archive_table, _ = table_names
    session_hash = "a" * 64
    stored = (
        session
        if condition != "changed"
        else session.model_copy(update={"display_name": "Changed"})
    )
    dynamodb_client.put_item(
        TableName=session_table, Item=marshal_item(_session_item(session_hash, stored))
    )
    if condition == "revoked":
        DynamoMobileAuthStore(dynamodb_client, session_table).delete_session(
            session_hash=session_hash
        )
    now = MOBILE_NOW if condition != "expired" else datetime.fromtimestamp(session.expires_at, UTC)
    request = IngressRequest.mobile_debate(
        request_id=REQUEST_ID,
        owner_key=session.requester_key,
        application_id="fixture-application",
        question="Fictional atomic admission",
        requester_id=USER,
        requester_username="fixture",
        requester_display_name="Fixture",
        guild_id=GUILD,
        channel_id=CHANNEL,
        created_at=MOBILE_NOW,
    )
    repo = DynamoMobileDebateRepository(
        client=dynamodb_client,
        source_table=memorial_source_table,
        session_table=session_table,
        archive_table=archive_table,
        identity_key=KEY,
    )
    operation = repo.enqueue(request, session_hash=session_hash, session=session, now=now)
    if condition == "live":
        assert asyncio.run(operation).created
        assert (
            asyncio.run(repo.get(owner_key=session.requester_key, request_id=REQUEST_ID))
            is not None
        )
        assert (
            len(
                asyncio.run(
                    repo.page(owner_key=session.requester_key, limit=20, after=None)
                ).requests
            )
            == 1
        )
    else:
        with pytest.raises(AuthFailure, match="session_required"):
            asyncio.run(operation)
        assert asyncio.run(repo.get(owner_key=session.requester_key, request_id=REQUEST_ID)) is None
        assert not asyncio.run(
            repo.page(owner_key=session.requester_key, limit=20, after=None)
        ).requests


@pytest.mark.parametrize("with_identity", [False, True])
def test_mobile_grant_roundtrip_races_and_atomic_consumption(
    dynamodb_client, table_names, with_identity
):
    table = table_names[0]
    store = DynamoMobileAuthStore(dynamodb_client, table)
    started, authorizing, authorized = mobile_states()
    identity = (
        {"discord_user_id": "1" * 18, "discord_username": "verified-user"} if with_identity else {}
    )
    authorized = authorized.model_copy(update=identity)
    store.create(started, now_epoch=1000)
    with pytest.raises(AuthFailure, match=r"^mobile_grant_invalid$"):
        store.create(started, now_epoch=1000)
    assert store.get(started.transaction_hash, now_epoch=1000) == started

    def claim(index):
        binding = authorizing.model_copy(update={"browser_nonce_hash": str(index + 1) * 64})
        try:
            store.advance(started, binding, now_epoch=1001)
            return binding
        except AuthFailure:
            return None

    with ThreadPoolExecutor(max_workers=2) as pool:
        winners = [value for value in pool.map(claim, range(2)) if value is not None]
    assert len(winners) == 1
    binding = winners[0]
    assert store.get(started.transaction_hash, now_epoch=1001) == binding
    with pytest.raises(AuthFailure):
        store.advance(authorizing, authorized, now_epoch=1040)  # Wrong browser binding.
    store.advance(binding, authorized, now_epoch=1040)
    assert store.get(started.transaction_hash, now_epoch=1040) == authorized
    with pytest.raises(AuthFailure):
        store.advance(binding, authorized, now_epoch=1040)  # Cannot reissue a code.
    wrong_code = authorized.model_copy(update={"code_hash": "f" * 64})
    with pytest.raises(dynamodb_client.exceptions.TransactionCanceledException):
        dynamodb_client.transact_write_items(
            TransactItems=[store.consumption_write(wrong_code, now_epoch=1041)]
        )
    assert store.get(started.transaction_hash, now_epoch=1041) == authorized

    # Exercise real C09 issuance: a collision cannot consume the code or update the profile.
    collision = {"PK": "MOBILE_SESSION#" + "a" * 64, "SK": "META", "sentinel": "unchanged"}
    dynamodb_client.put_item(TableName=table, Item=marshal_item(collision))
    session = mobile_session().model_copy(update=identity)
    with pytest.raises(AuthFailure, match=r"^mobile_session_unavailable$"):
        store.issue_session(authorized, session_hash="a" * 64, session=session, now_epoch=1041)
    assert store.get(started.transaction_hash, now_epoch=1041) == authorized
    assert "Item" not in dynamodb_client.get_item(
        TableName=table,
        Key=marshal_item({"PK": "PROFILE#REQUESTER", "SK": session.requester_key}),
        ConsistentRead=True,
    )

    def consume(session_hash):
        # Competing exchanges generate different session tokens. Using the same
        # session key would mask a broken grant CAS behind a session-key collision.
        try:
            store.issue_session(
                authorized, session_hash=session_hash, session=session, now_epoch=1041
            )
            return True
        except AuthFailure:
            return False

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sum(pool.map(consume, ("b" * 64, "c" * 64))) == 1
    with pytest.raises(AuthFailure, match=r"^mobile_grant_invalid$"):
        store.get(started.transaction_hash, now_epoch=1042)
    saved = unmarshal_item(
        dynamodb_client.get_item(
            TableName=table,
            Key=marshal_item({"PK": "MOBILE#" + started.transaction_hash, "SK": "TRANSACTION"}),
            ConsistentRead=True,
        )["Item"]
    )
    assert saved["expiresAt"] == 1600
    assert isinstance(saved["payload"], str)
    assert '"status":"consumed"' in saved["payload"]
    assert "code_hash" not in saved["payload"]
    assert "requester_key" not in saved["payload"]
    sessions = [
        dynamodb_client.get_item(
            TableName=table,
            Key=marshal_item({"PK": "MOBILE_SESSION#" + digest, "SK": "META"}),
            ConsistentRead=True,
        )
        for digest in ("b" * 64, "c" * 64)
    ]
    assert sum("Item" in result for result in sessions) == 1
    stored = unmarshal_item(next(result["Item"] for result in sessions if "Item" in result))
    assert stored["record_type"] == "mobile_session"
    assert stored["expiresAt"] == session.expires_at
    payload = stored["payload"]
    assert isinstance(payload, str)
    assert MobileSessionRecord.model_validate_json(payload) == session
    assert DynamoAuthStore(dynamodb_client, table).get_session(session_hash="b" * 64) is None
    assert DynamoAuthStore(dynamodb_client, table).get_session(session_hash="c" * 64) is None
    profile = unmarshal_item(
        dynamodb_client.get_item(
            TableName=table,
            Key=marshal_item({"PK": "PROFILE#REQUESTER", "SK": session.requester_key}),
            ConsistentRead=True,
        )["Item"]
    )
    assert profile["display_name"] == session.display_name
    assert profile["updated_at"] == session.guild_verified_at.isoformat()
    assert "discord_user_id" not in profile
    assert "discord_username" not in profile

    # C10 reads C09's exact format and revokes only the presented mobile session.
    digest = str(stored["PK"]).removeprefix("MOBILE_SESSION#")
    assert store.get_session(session_hash=digest) == session
    web = {"PK": f"SESSION#{digest}", "SK": "META", "sentinel": "Web session"}
    dynamodb_client.put_item(TableName=table, Item=marshal_item(web))
    store.delete_session(session_hash=digest)
    assert store.get_session(session_hash=digest) is None
    store.delete_session(session_hash=digest)  # A repeated deletion cannot touch another key.
    for untouched in (web, collision, profile, saved):
        result = dynamodb_client.get_item(
            TableName=table,
            Key=marshal_item({"PK": untouched["PK"], "SK": untouched["SK"]}),
            ConsistentRead=True,
        )
        assert unmarshal_item(result["Item"]) == untouched


def test_mobile_push_native_resource_registration_leases_receipts_and_cleanup(
    dynamodb_client, table_names
):
    from shittim_records.mobile_auth_adapters import _session_item

    sessions_table, archive_table, statistics_table = table_names
    resource = boto3.resource(
        "dynamodb",
        region_name="ap-northeast-1",
        endpoint_url=dynamodb_client.meta.endpoint_url,
        aws_access_key_id="local",
        aws_secret_access_key="local",  # noqa: S106 - local dummy.
    )
    store = DynamoMobileNotificationStore(
        resource, statistics=statistics_table, sessions=sessions_table, archive=archive_table
    )
    session = mobile_session().model_copy(
        update={
            "created_at": int(NOW.timestamp()) - 60,
            "expires_at": int(NOW.timestamp()) - 60 + 90 * 24 * 60 * 60,
        }
    )
    digest = "a" * 64
    dynamodb_client.put_item(
        TableName=sessions_table, Item=marshal_item(_session_item(digest, session))
    )
    device = NotificationDevice(
        token="invented-fid",  # noqa: S106 - local fixture only.
        token_hash=device_token_hash("invented-fid"),
        binding_id="b" * 43,
        session_hash=digest,
        session_created_at=session.created_at,
        registered_at=timestamp(NOW - timedelta(seconds=1)),
        expires_at=session.expires_at,
    )
    store.register(device, now_epoch=int(NOW.timestamp()))
    assert store.current_device(device.token_hash) == device
    store.register(
        device.model_copy(update={"registered_at": timestamp(NOW)}), now_epoch=int(NOW.timestamp())
    )
    registered = store.current_device(device.token_hash)
    assert registered is not None and registered.registered_at == device.registered_at
    assert list(store.devices()) == [device]
    assert not list(store.devices(after=device.token_hash))

    projection = project_completed_debate(
        completed_snapshot(),
        identity_hmac_key=b"test-identity-key-is-long-enough-for-hmac",
        presentation=presentation(),
        projected_at=NOW,
    )
    assert ArchiveRepository(
        dynamodb_client, archive_table, notification_table_name=statistics_table
    ).put_projection(projection, mobile_notification_created_at=NOW)
    record_id = projection.record_id
    assert store.record_requester_name(record_id) == completed_snapshot().requester_display_name
    assert list(store.pending_events(now_epoch=int(NOW.timestamp()))) == [record_id]
    assert store.claim_event(record_id, now_epoch=int(NOW.timestamp()))
    assert not store.claim_event(record_id, now_epoch=int(NOW.timestamp()))
    store.finish_event(record_id, state="pending", wait_only=True)
    waiting = store.get_event(record_id)
    assert waiting is not None and waiting["runs"] == 0 and "lease_until" not in waiting
    with pytest.raises(resource.meta.client.exceptions.ConditionalCheckFailedException):
        store.finish_event(record_id, state="pending", wait_only=True)
    assert store.claim_event(record_id, now_epoch=int(NOW.timestamp()))
    assert store.claim_delivery(record_id, device, now_epoch=int(NOW.timestamp())) == "send"
    assert store.claim_delivery(record_id, device, now_epoch=int(NOW.timestamp())) == "done"
    store.finish_delivery(record_id, device, state="retry", now_epoch=int(NOW.timestamp()))
    assert store.claim_delivery(record_id, device, now_epoch=int(NOW.timestamp()) + 1) == "wait"
    assert store.claim_delivery(record_id, device, now_epoch=int(NOW.timestamp()) + 60) == "send"
    store.finish_delivery(record_id, device, state="sent", now_epoch=int(NOW.timestamp()) + 60)
    store.checkpoint(record_id, cursor=device.token_hash, retry_needed=False)
    checkpoint = store.get_event(record_id)
    assert checkpoint is not None and checkpoint["cursor"] == device.token_hash
    store.finish_event(record_id, state="complete")

    newer = device.model_copy(update={"binding_id": "n" * 43})
    store.register(newer, now_epoch=int(NOW.timestamp()))
    store.unregister(
        token_hash=device.token_hash, binding_id=device.binding_id, session_hash=digest
    )
    assert store.current_device(device.token_hash) == newer
    DynamoMobileAuthStore(dynamodb_client, sessions_table).delete_session(session_hash=digest)
    with pytest.raises(AuthFailure):
        store.register(newer, now_epoch=int(NOW.timestamp()))

    # No TTL schema exists on Statistics. Runtime cleanup is bounded and preserves
    # unrelated metadata while eventually removing delivery receipts and addresses.
    stats = resource.Table(statistics_table)
    stats.put_item(Item={"PK": "UNRELATED", "SK": "META", "sentinel": "unchanged"})
    assert store.cleanup(now_epoch=session.expires_at + 1, limit=1) == 1
    assert store.current_device(device.token_hash) is None
    assert store.cleanup(now_epoch=session.expires_at + 1, limit=1) == 1
    assert store.cleanup(now_epoch=session.expires_at + 1, limit=1) == 1
    assert store.get_event(record_id) is None
    for pk in (DEVICE_PK, OUTBOX_PK, DELIVERY_PREFIX + record_id):
        assert not stats.query(
            KeyConditionExpression="PK = :pk", ExpressionAttributeValues={":pk": pk}
        )["Items"]
    assert stats.get_item(Key={"PK": "UNRELATED", "SK": "META"})["Item"]["sentinel"] == "unchanged"


def test_mobile_grants_expire_without_waiting_for_ttl(dynamodb_client, table_names):
    store = DynamoMobileAuthStore(dynamodb_client, table_names[0])
    started, authorizing, authorized = mobile_states()
    with pytest.raises(AuthFailure):
        store.get(started.transaction_hash, now_epoch=1000)
    store.create(started, now_epoch=1000)
    assert store.get(started.transaction_hash, now_epoch=1599) == started
    with pytest.raises(AuthFailure):
        store.get(started.transaction_hash, now_epoch=1600)
    with pytest.raises(AuthFailure):
        store.advance(started, authorizing, now_epoch=1600)
    store.advance(started, authorizing, now_epoch=1001)
    store.advance(authorizing, authorized, now_epoch=1040)
    assert store.get(started.transaction_hash, now_epoch=1099) == authorized
    with pytest.raises(AuthFailure):
        store.get(started.transaction_hash, now_epoch=1100)
    with pytest.raises(AuthFailure):
        store.consumption_write(authorized, now_epoch=1100)


def test_momotalk_publication_and_exclusive_announcement_receipt(dynamodb_client, table_names):
    table = table_names[2]
    notices = DynamoMomotalkAnnouncements(dynamodb_client, table)
    week_id = WEEK.week_id
    assert not notices.readable(week_id, WEEK.publish_at)
    store = DynamoMomotalkStore(dynamodb_client, table)
    store.create_week(momotalk_snapshot(), "version-1")
    assert not notices.readable(week_id, WEEK.publish_at)
    for state in ("preparing", "failed", "ready"):
        dynamodb_client.put_item(
            TableName=table,
            Item=marshal_item(store._item(ready_room().model_copy(update={"state": state}))),
        )
        assert not notices.readable(week_id, WEEK.publish_at - timedelta(seconds=1))
        assert notices.readable(week_id, WEEK.publish_at) == (state == "ready")
    assert notices.load(week_id) is None
    assert notices.reserve(week_id, "a" * 64, WEEK.publish_at)
    assert not notices.reserve(week_id, "b" * 64, WEEK.publish_at)
    receipt = notices.load(week_id)
    assert receipt is not None and receipt.state == "attempted"
    with pytest.raises(dynamodb_client.exceptions.ConditionalCheckFailedException):
        notices.mark_sent(week_id, "b" * 64, WEEK.publish_at)
    notices.mark_sent(week_id, "a" * 64, WEEK.publish_at)
    receipt = notices.load(week_id)
    assert receipt is not None and receipt.state == "sent"
    saved = unmarshal_item(
        dynamodb_client.get_item(
            TableName=table,
            Key=marshal_item({"PK": RECEIPTS_PK, "SK": str(week_id)}),
            ConsistentRead=True,
        )["Item"]
    )
    assert set(saved) == {
        "PK",
        "SK",
        "schema_version",
        "fingerprint",
        "state",
        "attempted_at",
        "verified_at",
    }


def test_momotalk_checkpoints_claim_cas_and_pagination(dynamodb_client, table_names):
    store = DynamoMomotalkStore(dynamodb_client, table_names[2])
    value = momotalk_snapshot(scores=(499, 500, 498), questions=False)
    store.create_week(value, "version-1")
    store.mark_enqueued(WEEK.week_id)
    for letter in ("a", "b", "c"):
        store.create_room(WEEK, value.requesters[0].model_copy(update={"room_id": letter * 43}))
    room = store.get_room(WEEK.week_id, ROOM_ID)
    assert room is not None
    assert not room.images and room.portrait_participant == "participant-b"
    # Redelivery cannot replace the result with the requester's later scores.
    store.create_room(WEEK, momotalk_snapshot(questions=False).requesters[0])
    claimed = store.claim(room, START)
    assert claimed is not None
    assert store.claim(room, START) is None
    store.save(claimed)
    saved = store.get_room(WEEK.week_id, ROOM_ID)
    assert saved is not None and saved.portrait_participant == "participant-b"
    # A stale worker cannot overwrite a more recent checkpoint.
    with pytest.raises(dynamodb_client.exceptions.ConditionalCheckFailedException):
        store.save(room)
    first, cursor = store.page(f"MOMOTALK#WEEK#{WEEK.week_id}", cursor=None, limit=2)
    second, _ = store.page(f"MOMOTALK#WEEK#{WEEK.week_id}", cursor=cursor, limit=2)
    assert [item["SK"] for item in first + second] == [c * 43 for c in "abc"]
    assert len(list(store.all_rooms(WEEK.week_id))) == 3


def test_momotalk_collection_includes_inactive_requesters_and_only_week_questions(
    dynamodb_client, table_names
):
    from types import SimpleNamespace

    session_table, archive, statistics = table_names
    for index, (requester, completed) in enumerate(
        (
            ("a", WEEK.period_start),
            ("a", START - timedelta(seconds=1)),
            ("a", START),
            ("b", WEEK.period_start - timedelta(days=1)),
        )
    ):
        record_id = str(index) * 43
        dynamodb_client.put_item(
            TableName=archive,
            Item=marshal_item(
                {
                    "PK": f"RECORD#{record_id}",
                    "SK": "META",
                    "record_id": record_id,
                    "requester_key": requester * 43,
                    "requester_display_name": f"架空利用者{requester}",
                    "completed_at": completed.isoformat(),
                    "question": "架空の質問",
                    "gsi1pk": "ARCHIVE#COMPLETED",
                    "gsi1sk": f"{completed.isoformat()}#{record_id}",
                }
            ),
        )
    for requester in ("a", "c"):
        dynamodb_client.put_item(
            TableName=statistics,
            Item=marshal_item(
                {
                    "PK": "AFFECTION#PROFILE",
                    "SK": requester * 43,
                    "display_name": f"架空利用者{requester}",
                    "scores": {"participant-a": 850, "participant-b": 200, "participant-c": 500},
                }
            ),
        )
    reader = DynamoRecordsReader(
        dynamodb_client,
        cast(Any, None),
        archive_table_name=archive,
        statistics_table_name=statistics,
        session_table_name=session_table,
        media_bucket_name="unused",
    )
    source = MomotalkInputSource(
        dynamodb_client,
        archive,
        statistics,
        reader,
        cast(Any, SimpleNamespace(load_participant_prompt=lambda _: "架空の人格")),
    )
    frozen = source.collect(WEEK)
    assert [len(r.questions) for r in frozen.requesters] == [2, 0, 0]
    assert frozen.requesters[0].scores["participant-a"] == 850
    assert frozen.requesters[1].scores["participant-a"] == 500
    assert frozen.requesters[2].display_name == "架空利用者c"


@pytest.fixture
def dynamodb_client() -> DynamoDBClient:
    endpoint = os.environ.get("DYNAMODB_ENDPOINT_URL")
    if endpoint is None:
        pytest.skip("DYNAMODB_ENDPOINT_URL is required for DynamoDB Local tests")
    return boto3.client(
        "dynamodb",
        region_name="ap-northeast-1",
        endpoint_url=endpoint,
        aws_access_key_id="local",
        aws_secret_access_key="local",  # noqa: S106 - DynamoDB Local dummy credential.
    )


@pytest.fixture
def table_names(dynamodb_client: DynamoDBClient) -> Iterator[tuple[str, str, str]]:
    suffix = uuid.uuid4().hex
    session_table = f"records-session-{suffix}"
    archive_table = f"records-archive-{suffix}"
    statistics_table = f"records-statistics-{suffix}"
    dynamodb_client.create_table(
        TableName=session_table,
        AttributeDefinitions=[
            {"AttributeName": "PK", "AttributeType": "S"},
            {"AttributeName": "SK", "AttributeType": "S"},
        ],
        KeySchema=[
            {"AttributeName": "PK", "KeyType": "HASH"},
            {"AttributeName": "SK", "KeyType": "RANGE"},
        ],
        BillingMode="PAY_PER_REQUEST",
    )
    dynamodb_client.create_table(
        TableName=archive_table,
        AttributeDefinitions=[
            {"AttributeName": name, "AttributeType": "S"}
            for name in ("PK", "SK", "gsi1pk", "gsi1sk", "gsi2pk", "gsi2sk")
        ],
        KeySchema=[
            {"AttributeName": "PK", "KeyType": "HASH"},
            {"AttributeName": "SK", "KeyType": "RANGE"},
        ],
        GlobalSecondaryIndexes=[
            {
                "IndexName": index,
                "KeySchema": [
                    {"AttributeName": f"{index}pk", "KeyType": "HASH"},
                    {"AttributeName": f"{index}sk", "KeyType": "RANGE"},
                ],
                "Projection": {"ProjectionType": "ALL"},
            }
            for index in ("gsi1", "gsi2")
        ],
        BillingMode="PAY_PER_REQUEST",
    )
    dynamodb_client.create_table(
        TableName=statistics_table,
        AttributeDefinitions=[
            {"AttributeName": "PK", "AttributeType": "S"},
            {"AttributeName": "SK", "AttributeType": "S"},
        ],
        KeySchema=[
            {"AttributeName": "PK", "KeyType": "HASH"},
            {"AttributeName": "SK", "KeyType": "RANGE"},
        ],
        BillingMode="PAY_PER_REQUEST",
    )
    waiter = dynamodb_client.get_waiter("table_exists")
    waiter.wait(TableName=session_table)
    waiter.wait(TableName=archive_table)
    waiter.wait(TableName=statistics_table)
    try:
        yield session_table, archive_table, statistics_table
    finally:
        dynamodb_client.delete_table(TableName=session_table)
        dynamodb_client.delete_table(TableName=archive_table)
        dynamodb_client.delete_table(TableName=statistics_table)


@pytest.fixture
def memorial_source_table(dynamodb_client: DynamoDBClient) -> Iterator[str]:
    table_name = f"records-memorial-source-{uuid.uuid4().hex}"
    dynamodb_client.create_table(
        TableName=table_name,
        AttributeDefinitions=[
            {"AttributeName": "PK", "AttributeType": "S"},
            {"AttributeName": "SK", "AttributeType": "S"},
        ],
        KeySchema=[
            {"AttributeName": "PK", "KeyType": "HASH"},
            {"AttributeName": "SK", "KeyType": "RANGE"},
        ],
        BillingMode="PAY_PER_REQUEST",
    )
    dynamodb_client.get_waiter("table_exists").wait(TableName=table_name)
    try:
        yield table_name
    finally:
        dynamodb_client.delete_table(TableName=table_name)


@pytest.fixture
def memorial_source_profile(
    dynamodb_client: DynamoDBClient,
    memorial_source_table: str,
) -> AffectionProfile:
    unlocked_at = datetime(2026, 9, 3, 1, 2, 3, 123456, tzinfo=UTC)
    profile = AffectionProfile(
        requester_key=uuid.uuid4().hex.ljust(43, "r"),
        requester_username="owner",
        requester_display_name="質問者",
        scores=(1000, 830, 410),
        version=7,
        updated_at=unlocked_at,
        memorial_unlock=MemorialUnlock(
            participant=ParticipantSlot.PARTICIPANT_A,
            unlocked_at=unlocked_at,
            debate_id=DebateId.new(),
            requester_display_name="質問者",
            memorial_cycle=1,
        ),
    )
    dynamodb_client.put_item(
        TableName=memorial_source_table,
        Item=marshal_item(serialize_affection_profile(profile)),
    )
    return profile


def test_oauth_claim_session_and_archive_pagination(
    dynamodb_client: DynamoDBClient,
    table_names: tuple[str, str, str],
) -> None:
    session_table, archive_table, statistics_table = table_names
    store = DynamoAuthStore(dynamodb_client, session_table)
    store.create_oauth_state(
        state_hash="state-hash",
        state=OAuthState(nonce_hash="nonce-hash", return_to="/", expires_at=200),
    )
    claimed = store.claim_oauth_state(
        state_hash="state-hash",
        nonce_hash="nonce-hash",
        now_epoch=100,
        claimed_at="2026-08-17T00:00:00+00:00",
    )
    assert claimed.return_to == "/"
    with pytest.raises(AuthFailure):
        store.claim_oauth_state(
            state_hash="state-hash",
            nonce_hash="nonce-hash",
            now_epoch=100,
            claimed_at="2026-08-17T00:00:01+00:00",
        )

    session = SessionRecord(
        requester_key="requester",
        display_name="Requester",
        avatar_asset_key=None,
        csrf_hash="csrf-hash",
        guild_verified_at="2026-08-17T00:00:00+00:00",
        expires_at=200,
    )
    store.create_session(session_hash="session-hash", session=session)
    assert store.get_session(session_hash="session-hash") == session
    profile_response = dynamodb_client.get_item(
        TableName=session_table,
        Key=marshal_item({"PK": "PROFILE#REQUESTER", "SK": "requester"}),
        ConsistentRead=True,
    )
    profile = unmarshal_item(profile_response["Item"])
    assert profile["display_name"] == "Requester"
    assert "expiresAt" not in profile
    store.delete_session(session_hash="session-hash")
    assert store.get_session(session_hash="session-hash") is None

    projection = project_completed_debate(
        completed_snapshot(),
        identity_hmac_key=b"records-test-key-that-is-longer-than-32-bytes",
        presentation=presentation(),
        projected_at=NOW,
    )
    assert ArchiveRepository(dynamodb_client, archive_table).put_projection(projection) is True
    assert ArchiveRepository(dynamodb_client, archive_table).put_projection(projection) is False
    reader = DynamoRecordsReader(
        dynamodb_client,
        cast(Any, _NoopS3()),
        archive_table_name=archive_table,
        statistics_table_name=statistics_table,
        session_table_name=session_table,
        media_bucket_name="media",
    )
    for _attempt in range(20):
        page = reader.list_meta(
            limit=1,
            sort="newest",
            winner=None,
            exclusive_start_key=None,
        )
        if page.items:
            break
        time.sleep(0.05)
    else:
        raise AssertionError("DynamoDB Local GSI did not expose the Archive record")
    assert len(page.items) == 1
    assert page.items[0]["record_id"] == projection.record_id
    assert len(reader.load_record(record_id=projection.record_id)) == 12

    ranking = RankingService(
        source=DynamoRankingSource(
            dynamodb_client,
            archive_table,
            statistics_table,
        ),
        store=DynamoRankingSnapshotStore(dynamodb_client, statistics_table),
    ).refresh(now=NOW)
    assert ranking.archive_count == 1
    assert sum(entry.count for entry in ranking.wins) == 1
    assert len(reader.load_ranking_snapshots()) == 2

    cost_start = date(2026, 7, 25)
    cost_end = cost_start + timedelta(days=30)
    components = tuple(
        (name, Decimal("1") if name == "residual" else Decimal("0"))
        for name in (
            "cloudwatch",
            "public_ipv4",
            "dynamodb",
            "s3",
            "cloudfront",
            "api_gateway",
            "ecr",
            "inspector",
            "residual",
        )
    )
    cost_store = DynamoCostLedgerStore(dynamodb_client, statistics_table)
    cost_store.save_cost_window(
        source="AWS",
        costs=tuple(
            ProviderDailyCost(
                cost_date=cost_start + timedelta(days=index),
                category=category,
                amount_usd=Decimal("1"),
                estimated=False,
                components=components if category == "OTHER_AWS" else (),
            )
            for index in range(30)
            for category in ("FARGATE", "LAMBDA", "OTHER_AWS")
        ),
        next_date=cost_end,
        initial_complete=False,
        collected_at=NOW,
    )
    cost_store.save_rate_window(
        rates=tuple(
            ProviderDailyRate(cost_start + timedelta(days=index), Decimal("150"))
            for index in range(30)
        ),
        next_date=cost_end,
        initial_complete=False,
        collected_at=NOW,
    )
    checkpoint = cost_store.load_checkpoint("AWS")
    assert checkpoint is not None
    assert checkpoint.next_date == cost_end
    stored_costs, stored_rates = reader.load_cost_ledger()
    assert len(stored_costs) == 90
    assert len(stored_rates) == 30

    description = inspector_description(
        vulnerability_id="CVE-2026-12345",
        description=(
            "A boundary validation flaw can cause the affected process to read outside "
            "its intended memory region."
        ),
    )
    translation = InspectorJapaneseSummary(
        key=description.key,
        vulnerability_id=description.vulnerability_id,
        source_sha256=description.source_sha256,
        summary_ja=(
            "入力値の境界確認が不十分なため、細工されたデータを処理すると、対象プロセスが本来の範囲外にある"
            "メモリを読み取る可能性があります。その結果、処理の異常終了や、プロセス内で扱われる情報の一部が"
            "意図せず露出するおそれがある脆弱性です。"
        ),
        translated_at=NOW,
    )
    translation_store = DynamoInspectorTranslationStore(dynamodb_client, statistics_table)
    translation_store.save((translation,))

    assert translation_store.load((description.key,)) == {description.key: translation}
    cached = dynamodb_client.get_item(
        TableName=statistics_table,
        Key=marshal_item(
            {
                "PK": "ADMIN#INSPECTOR_TRANSLATION",
                "SK": f"SUMMARY#{description.key}",
            }
        ),
        ConsistentRead=True,
    )
    assert description.description not in str(unmarshal_item(cached["Item"]))


def test_admin_prompt_audit_transactions_recovery_and_pagination(
    dynamodb_client: DynamoDBClient,
    table_names: tuple[str, str, str],
) -> None:
    statistics_table = table_names[2]
    store = DynamoPromptAuditStore(dynamodb_client, statistics_table)
    revisions = tuple(f"r01k3gqp6g0000000000000000{index}" for index in range(4))
    active_revision: str | None = None

    for index, revision in enumerate(revisions):
        idempotency_hash = f"{index + 1:x}" * 64
        request_hash = f"{index + 5:x}" * 64
        created_at = datetime(2026, 8, 24, 3, index, tzinfo=UTC)
        operation = store.begin_operation(
            idempotency_hash=idempotency_hash,
            request_hash=request_hash,
            revision=revision,
            created_at=created_at,
            action="publish",
            expected_base_revision=active_revision,
            source_revision=None,
        )
        assert store.get_pending_operation(request_hash) == operation

        if index == 1:
            with pytest.raises(AdminFailure) as conflict:
                store.begin_operation(
                    idempotency_hash="f" * 64,
                    request_hash="e" * 64,
                    revision="r01k3gqp6g00000000000000009",
                    created_at=created_at,
                    action="publish",
                    expected_base_revision=active_revision,
                    source_revision=None,
                )
            assert conflict.value.code == "PROMPT_REVISION_CONFLICT"
            assert store.get_pending_operation(request_hash) == operation

        summary = PromptRevisionSummary(
            revision=revision,
            created_at=created_at,
            action="publish",
            base_revision=active_revision,
            source_revision=None,
            checksum=f"{index + 9:x}" * 64,
        )
        store.complete_operation(operation=operation, summary=summary)
        completed = store.get_operation(idempotency_hash)
        assert completed is not None
        assert completed.complete is True
        assert store.get_summary(revision) == summary
        assert store.get_pending_operation_any() is None
        active_revision = revision

    first_page = store.list_summaries(limit=2, cursor=None)
    assert tuple(item.revision for item in first_page.items) == tuple(reversed(revisions[2:]))
    assert first_page.next_cursor == revisions[2]
    second_page = store.list_summaries(limit=2, cursor=first_page.next_cursor)
    assert tuple(item.revision for item in second_page.items) == tuple(reversed(revisions[:2]))
    if second_page.next_cursor is not None:
        assert store.list_summaries(limit=2, cursor=second_page.next_cursor).items == ()


def test_memorial_transactions_queue_idempotency_and_atomic_reset(
    dynamodb_client: DynamoDBClient,
    table_names: tuple[str, str, str],
    memorial_source_table: str,
    memorial_source_profile: AffectionProfile,
) -> None:
    statistics_table = table_names[2]
    requester_key = memorial_source_profile.requester_key
    profile_key = {
        "PK": f"AFFECTION#REQUESTER#{requester_key}",
        "SK": "PROFILE",
    }
    unlocked_at = memorial_source_profile.updated_at
    repository = DynamoMemorialRepository(
        dynamodb_client,
        source_table_name=memorial_source_table,
        statistics_table_name=statistics_table,
    )
    upload_hash = "1" * 64
    queue_hash = "2" * 64
    reset_hash = "3" * 64

    reservation = repository.reserve_upload(
        requester_key=requester_key,
        expected_cycle=1,
        content_type="image/png",
        size_bytes=1024,
        sha256="4" * 64,
        idempotency_hash=upload_hash,
        now=unlocked_at,
    )
    assert (
        repository.reserve_upload(
            requester_key=requester_key,
            expected_cycle=1,
            content_type="image/png",
            size_bytes=1024,
            sha256="4" * 64,
            idempotency_hash=upload_hash,
            now=unlocked_at,
        )
        == reservation
    )
    checkpoint_key = {
        "PK": f"MEMORIAL#REQUESTER#{requester_key}",
        "SK": "CYCLE#00000001",
    }
    checkpoint = unmarshal_item(
        dynamodb_client.get_item(
            TableName=statistics_table,
            Key=marshal_item(checkpoint_key),
            ConsistentRead=True,
        )["Item"]
    )
    assert checkpoint["state"] == "unlocked"
    assert checkpoint["upload_asset_key"] == reservation.asset_key
    assert checkpoint["upload_idempotency_hash"] == upload_hash
    assert unmarshal_item(
        dynamodb_client.get_item(
            TableName=memorial_source_table,
            Key=marshal_item(profile_key),
            ConsistentRead=True,
        )["Item"]
    )["scores"] == [1000, 830, 410]

    queued = repository.queue_generation(
        requester_key=requester_key,
        expected_cycle=1,
        idempotency_hash=queue_hash,
        now=unlocked_at + timedelta(minutes=1),
    )
    assert queued.state == "queued"
    checkpoint = unmarshal_item(
        dynamodb_client.get_item(
            TableName=statistics_table,
            Key=marshal_item(checkpoint_key),
            ConsistentRead=True,
        )["Item"]
    )
    result_asset_key = checkpoint["result_asset_key"]
    assert checkpoint["queue_idempotency_hash"] == queue_hash
    assert str(result_asset_key).startswith("memorials/")

    replayed = repository.queue_generation(
        requester_key=requester_key,
        expected_cycle=1,
        idempotency_hash=queue_hash,
        now=unlocked_at + timedelta(minutes=1),
    )
    assert replayed.state == "queued"
    assert (
        unmarshal_item(
            dynamodb_client.get_item(
                TableName=statistics_table,
                Key=marshal_item(checkpoint_key),
                ConsistentRead=True,
            )["Item"]
        )["result_asset_key"]
        == result_asset_key
    )
    duplicate = repository.queue_generation(
        requester_key=requester_key,
        expected_cycle=1,
        idempotency_hash="5" * 64,
        now=unlocked_at + timedelta(minutes=1),
    )
    assert duplicate.state == "queued"
    duplicate_checkpoint = unmarshal_item(
        dynamodb_client.get_item(
            TableName=statistics_table,
            Key=marshal_item(checkpoint_key),
            ConsistentRead=True,
        )["Item"]
    )
    assert duplicate_checkpoint["queue_idempotency_hash"] == queue_hash
    assert duplicate_checkpoint["result_asset_key"] == result_asset_key

    with pytest.raises(MemorialFailure) as active_generation:
        repository.reset_affection(
            requester_key=requester_key,
            expected_cycle=1,
            reset_score=500,
            idempotency_hash=reset_hash,
            now=unlocked_at + timedelta(minutes=2),
        )
    assert active_generation.value.code == "MEMORIAL_RESET_NOT_ALLOWED"
    unchanged_profile = unmarshal_item(
        dynamodb_client.get_item(
            TableName=memorial_source_table,
            Key=marshal_item(profile_key),
            ConsistentRead=True,
        )["Item"]
    )
    assert unchanged_profile["scores"] == [1000, 830, 410]
    assert unchanged_profile["memorial_cycle"] == 1
    assert (
        dynamodb_client.get_item(
            TableName=statistics_table,
            Key=marshal_item(
                {
                    "PK": checkpoint_key["PK"],
                    "SK": "RESET#00000001",
                }
            ),
            ConsistentRead=True,
        ).get("Item")
        is None
    )

    first_job = repository.claim_generation(
        requester_key=requester_key,
        cycle=1,
        now=unlocked_at + timedelta(minutes=2),
    )
    assert first_job is not None
    assert first_job.generation_attempt == 1
    repository.release_generation_to_queue(
        job=first_job,
        released_at=unlocked_at + timedelta(minutes=2, seconds=1),
        refund_attempt=True,
    )
    repository.release_generation_to_queue(
        job=first_job,
        released_at=unlocked_at + timedelta(minutes=2, seconds=1),
        refund_attempt=True,
    )
    second_job = repository.claim_generation(
        requester_key=requester_key,
        cycle=1,
        now=unlocked_at + timedelta(minutes=2, seconds=2),
    )
    assert second_job is not None
    assert second_job.generation_attempt == 1
    assert second_job.generation_claim_token != first_job.generation_claim_token
    with pytest.raises(MemorialFailure) as stale_release:
        repository.release_generation_to_queue(
            job=first_job,
            released_at=unlocked_at + timedelta(minutes=2, seconds=3),
            refund_attempt=True,
        )
    assert stale_release.value.code == "MEMORIAL_STATE_CONFLICT"
    repository.release_generation_to_queue(
        job=second_job,
        released_at=unlocked_at + timedelta(minutes=2, seconds=3),
        refund_attempt=True,
    )
    refunded_checkpoint = unmarshal_item(
        dynamodb_client.get_item(
            TableName=statistics_table,
            Key=marshal_item(checkpoint_key),
            ConsistentRead=True,
        )["Item"]
    )
    assert refunded_checkpoint["state"] == "queued"
    assert refunded_checkpoint["generation_attempt"] == 0
    job = repository.claim_generation(
        requester_key=requester_key,
        cycle=1,
        now=unlocked_at + timedelta(minutes=2, seconds=4),
    )
    assert job is not None
    assert job.generation_attempt == 1
    repository.fail_generation(
        job=job,
        failed_at=unlocked_at + timedelta(minutes=3),
        preserve_derived=False,
    )
    reset = repository.reset_affection(
        requester_key=requester_key,
        expected_cycle=1,
        reset_score=500,
        idempotency_hash=reset_hash,
        now=unlocked_at + timedelta(minutes=4),
    )
    assert reset.state == "locked"
    assert reset.cycle == 2
    assert reset.reset_count == 1
    updated_profile = unmarshal_item(
        dynamodb_client.get_item(
            TableName=memorial_source_table,
            Key=marshal_item(profile_key),
            ConsistentRead=True,
        )["Item"]
    )
    assert updated_profile["scores"] == [500, 500, 500]
    assert updated_profile["reset_count"] == 1
    assert updated_profile["memorial_cycle"] == 2
    assert updated_profile["version"] == 8
    parsed_profile = deserialize_affection_profile(updated_profile)
    assert parsed_profile.scores == (500, 500, 500)
    assert parsed_profile.updated_at == unlocked_at + timedelta(minutes=4)
    assert parsed_profile.memorial_unlock is None
    projected = project_affection_profile(updated_profile, identity_hmac_key=b"i" * 32)
    assert projected["scores"] == {
        "participant-a": 500,
        "participant-b": 500,
        "participant-c": 500,
    }
    assert projected["reset_count"] == 1
    assert projected["source_version"] == 8
    assert not {
        "unlocked_participant",
        "unlocked_at",
        "unlock_debate_id",
        "unlock_display_name",
        "unlock_retroactive",
    }.intersection(updated_profile)
    reset_receipt = unmarshal_item(
        dynamodb_client.get_item(
            TableName=statistics_table,
            Key=marshal_item(
                {
                    "PK": checkpoint_key["PK"],
                    "SK": "RESET#00000001",
                }
            ),
            ConsistentRead=True,
        )["Item"]
    )
    assert reset_receipt["record_type"] == "memorial_reset"
    assert reset_receipt["participant"] == "participant-a"
    assert reset_receipt["reset_to_cycle"] == 2
    assert reset_receipt["idempotency_hash"] == reset_hash

    replayed_reset = repository.reset_affection(
        requester_key=requester_key,
        expected_cycle=1,
        reset_score=500,
        idempotency_hash=reset_hash,
        now=unlocked_at + timedelta(minutes=5),
    )
    assert replayed_reset.state == "locked"
    assert replayed_reset.cycle == 2
    assert replayed_reset.reset_count == 1

    dynamodb_client.put_item(TableName=statistics_table, Item=marshal_item(projected))
    ranking_source = DynamoRankingSource(dynamodb_client, table_names[1], statistics_table)
    history = ranking_source.list_memorial_history(requester_key)
    assert all("narrative" not in item and "image_asset_key" not in item for item in history)
    rankings = RankingService(
        source=ranking_source,
        store=DynamoRankingSnapshotStore(dynamodb_client, statistics_table),
    ).refresh(now=unlocked_at + timedelta(minutes=6))
    assert [ranking.entries[0].reset_count for ranking in rankings.affection] == [1, 0, 0]


def test_memorial_repeated_failed_recovery_preserves_image_and_attempts_with_same_key(
    dynamodb_client: DynamoDBClient,
    table_names: tuple[str, str, str],
    memorial_source_table: str,
    memorial_source_profile: AffectionProfile,
) -> None:
    repository = DynamoMemorialRepository(
        dynamodb_client,
        source_table_name=memorial_source_table,
        statistics_table_name=table_names[2],
    )
    owner = memorial_source_profile.requester_key
    now = memorial_source_profile.updated_at
    repository.reserve_upload(
        requester_key=owner,
        expected_cycle=1,
        content_type="image/png",
        size_bytes=1024,
        sha256="4" * 64,
        idempotency_hash="1" * 64,
        now=now,
    )
    repository.queue_generation(
        requester_key=owner,
        expected_cycle=1,
        idempotency_hash="2" * 64,
        now=now + timedelta(seconds=1),
    )
    for attempt in (1, 2):
        job = repository.claim_generation(
            requester_key=owner, cycle=1, now=now + timedelta(seconds=attempt * 2)
        )
        assert job is not None
        assert job.generation_attempt == attempt
        repository.release_generation_to_queue(
            job=job, released_at=now + timedelta(seconds=attempt * 2 + 1)
        )
    job = repository.claim_generation(requester_key=owner, cycle=1, now=now + timedelta(seconds=6))
    assert job is not None
    assert job.generation_attempt == 3
    result_key = job.result_asset_key
    job = repository.checkpoint_narrative(
        job=job, narrative="思" * 700, now=now + timedelta(seconds=7)
    )
    job = repository.checkpoint_image(
        job=job, image_asset_key=result_key, now=now + timedelta(seconds=8)
    )
    repository.fail_generation(job=job, failed_at=now + timedelta(seconds=9), preserve_derived=True)

    # A lost HTTP response can hide queued -> failed, so the browser retries the same key.
    recovery_hash = "3" * 64
    for attempt in (4, 5):
        recovered_at = now + timedelta(seconds=attempt * 3)
        queued = repository.queue_generation(
            requester_key=owner,
            expected_cycle=1,
            idempotency_hash=recovery_hash,
            now=recovered_at,
        )
        assert queued.state == "queued"
        job = repository.claim_generation(requester_key=owner, cycle=1, now=recovered_at)
        assert job is not None
        assert job.generation_attempt == attempt
        assert job.result_asset_key == job.image_asset_key == result_key
        assert job.narrative == "思" * 700
        if attempt == 4:
            repository.fail_generation(job=job, failed_at=recovered_at, preserve_derived=True)

    # Completion-only recovery may exceed the paid-attempt budget, but creates no new work.
    repository.complete_generation(job=job, generated_at=now + timedelta(seconds=20))
    replayed = repository.queue_generation(
        requester_key=owner,
        expected_cycle=1,
        idempotency_hash=recovery_hash,
        now=now + timedelta(seconds=21),
    )
    assert replayed.state == "ready"
    assert len(replayed.memories) == 1
    memory = repository.get_memory(requester_key=owner, cycle=1)
    assert memory is not None
    assert memory.image_asset_key == result_key
    assert (
        repository.claim_generation(requester_key=owner, cycle=1, now=now + timedelta(seconds=22))
        is None
    )


class _NoopS3:
    def generate_presigned_url(self, *_args: Any, **_kwargs: Any) -> str:
        return "https://media.example.invalid/signed"
