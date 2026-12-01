"""Publication timing and recovery at the boundary around a paid image call."""

import base64
import hashlib
from dataclasses import replace
from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from shittim_chest.domain import ParticipantSlot
from tests.factories import NOW, completed_snapshot, presentation

from shittim_records.archive import project_completed_debate
from shittim_records.illustration_jobs import WinnerIllustrations
from shittim_records.projector import IllustrationInProgress, ProjectorService
from shittim_records.winner_art import WinnerArt
from shittim_records.winner_art_metadata import SEXUAL_MODERATION_FALLBACK


@pytest.fixture
def debate():
    snapshot = completed_snapshot()
    return (
        project_completed_debate(
            snapshot,
            identity_hmac_key=b"k" * 32,
            presentation=presentation(),
            projected_at=NOW,
        ),
        snapshot,
    )


@pytest.mark.parametrize("live", [True, False])
def test_new_completion_is_not_published_by_stream_or_historical_backfill(debate, live):
    projection, snapshot = debate
    enqueue, archive, discord = Mock(), Mock(), Mock()
    archive.is_published.return_value = False
    service = ProjectorService(
        source=Mock(),
        configuration=Mock(),
        archive=archive,
        record_link_notifications=discord,
        illustration_start=snapshot.state.updated_at,
        enqueue_illustration=enqueue if live else None,
    )
    service._prepare_partition = Mock(return_value=debate)
    assert not service.project_partition("DEBATE#example", now=NOW).created
    assert enqueue.call_count == int(live)
    if live:
        enqueue.assert_called_once_with("DEBATE#example")
    archive.put_projection.assert_not_called()
    discord.publish.assert_not_called()
    assert not any("illustration" in item for item in projection.items)
    if live:
        # A replay of the stream event may observe the worker's committed archive
        # before the worker has finished its Discord delivery.
        archive.is_published.return_value = True
        archive.put_projection.return_value = False
        service.project_partition("DEBATE#example", now=NOW)
        assert discord.publish.call_args.kwargs["clear_preparation"] is True
        enqueue.assert_called_once_with("DEBATE#example")


@pytest.mark.parametrize(
    "previously_published,has_image", [(False, True), (False, False), (True, True)]
)
def test_worker_prepares_immutable_projection_before_notifying(
    debate, previously_published, has_image
):
    _projection, snapshot = debate
    archive, discord, mobile = Mock(), Mock(), Mock()
    archive.is_published.return_value = previously_published
    archive.put_projection.return_value = not previously_published
    image = {"sha256": "c" * 64}
    illustrate = Mock(return_value=image if has_image else None)
    service = ProjectorService(
        source=Mock(),
        configuration=Mock(),
        archive=archive,
        record_link_notifications=discord,
        mobile_notifications=mobile,
        illustration_start=snapshot.state.updated_at,
        illustrate=illustrate,
    )
    service._prepare_partition = Mock(return_value=debate)
    events = Mock()
    for name, part in (
        ("art", illustrate),
        ("archive", archive),
        ("mobile", mobile),
        ("link", discord),
    ):
        events.attach_mock(part, name)
    assert service.project_partition("DEBATE#example", now=NOW).created is not previously_published
    rows = {row["SK"]: row for row in archive.put_projection.call_args.args[0].items}
    assert (rows["DECISION"].get("illustration") == image) is (
        has_image and not previously_published
    )
    assert ("illustration_sha256" in rows["META"]) is (has_image and not previously_published)
    assert discord.publish.call_args.kwargs["clear_preparation"] is True
    assert [call[0] for call in events.mock_calls] == [
        "archive.is_published",
        *([] if previously_published else ["art"]),
        "archive.put_projection",
        *([] if previously_published else ["mobile.enqueue"]),
        "link.publish",
    ]


def test_pre_cutover_completion_takes_existing_publication_path(debate):
    _projection, snapshot = debate
    archive, enqueue, discord = Mock(), Mock(), Mock()
    service = ProjectorService(
        source=Mock(),
        configuration=Mock(),
        archive=archive,
        record_link_notifications=discord,
        enqueue_illustration=enqueue,
        illustration_start=snapshot.state.updated_at + timedelta(seconds=1),
    )
    service._prepare_partition = Mock(return_value=debate)
    service.project_partition("DEBATE#example", now=NOW)
    archive.put_projection.assert_called_once()
    enqueue.assert_not_called()
    assert discord.publish.call_args.kwargs["clear_preparation"] is False


def test_exhausted_storage_recovery_publishes_text_only_after_active_claim_expires(debate):
    projection, snapshot = debate
    archive, illustrate, discord = Mock(), Mock(), Mock()
    archive.is_published.return_value = False
    service = ProjectorService(
        source=Mock(),
        configuration=Mock(),
        archive=archive,
        record_link_notifications=discord,
        illustration_start=snapshot.state.updated_at,
        illustrate=illustrate,
    )
    service._prepare_partition = Mock(return_value=debate)
    illustrate.side_effect = TimeoutError("S3 response unknown")
    with pytest.raises(TimeoutError):
        service.project_partition("DEBATE#example", now=NOW)
    illustrate.side_effect = IllustrationInProgress()
    with pytest.raises(IllustrationInProgress):
        service.project_partition("DEBATE#example", now=NOW, last_art_attempt=True)
    archive.put_projection.assert_not_called()
    illustrate.side_effect = TimeoutError("S3 still unavailable")
    service.project_partition("DEBATE#example", now=NOW, last_art_attempt=True)
    assert archive.put_projection.call_args.args == (projection,)
    discord.publish.assert_called_once()


@pytest.mark.parametrize("notice_fails", [False, True])
def test_lost_upload_response_recovers_verified_version_without_second_notice_or_provider_call(
    debate, monkeypatch, caplog, notice_fails
):
    projection, snapshot = debate
    s3, db = Mock(), Mock()
    store = WinnerIllustrations(db, "stats", s3, "bucket")
    store._provider = (Mock(), Mock())
    provider = Mock(return_value=WinnerArt(b"example"))
    monkeypatch.setattr("shittim_records.winner_art.render_winner_art", provider)
    claim = Mock(side_effect=[True, False])
    announce = Mock(side_effect=TimeoutError("private Discord response") if notice_fails else None)
    events = Mock()
    for name, action in (("claim", claim), ("announce", announce), ("generate", provider)):
        events.attach_mock(action, name)
    monkeypatch.setattr(store, "_claim", claim)
    s3.put_object.side_effect = TimeoutError
    with pytest.raises(TimeoutError):
        store.prepare(projection, snapshot, announce_preparation=announce)
    upload = s3.put_object.call_args.kwargs
    s3.list_objects_v2.return_value = {"Contents": [{"Key": upload["Key"]}]}
    s3.head_object.return_value = {
        "VersionId": "v1",
        "ChecksumSHA256": upload["ChecksumSHA256"],
        "Metadata": upload["Metadata"],
        "ContentLength": 7,
        "ContentType": "image/webp",
    }
    recovered = store.prepare(projection, snapshot, announce_preparation=announce)
    assert recovered is not None and recovered["version_id"] == "v1"
    assert recovered["size_bytes"] == 7 and recovered["key"] == upload["Key"]
    provider.assert_called_once()
    s3.put_object.assert_called_once()
    announce.assert_called_once_with(
        snapshot=snapshot,
        record_id=projection.record_id,
        source_fingerprint=projection.source_fingerprint,
    )
    assert [call[0] for call in events.mock_calls] == ["claim", "announce", "generate", "claim"]
    assert ("record_preparation_notice_unavailable" in caplog.text) is notice_fails
    assert "private Discord response" not in caplog.text


def test_winner_moderation_fallback_saves_and_recovers_the_same_landscape_descriptor(
    debate, monkeypatch
):
    _, snapshot = debate
    assert snapshot.final_decision is not None
    winner = ParticipantSlot.PARTICIPANT_C
    snapshot = replace(
        snapshot,
        votes=tuple(
            replace(vote, candidate=winner) if vote.voter is not winner else vote
            for vote in snapshot.votes
        ),
        final_decision=replace(snapshot.final_decision, winner=winner),
    )
    projection = project_completed_debate(
        snapshot, identity_hmac_key=b"k" * 32, presentation=presentation(), projected_at=NOW
    )
    s3 = Mock()
    store = WinnerIllustrations(Mock(), "stats", s3, "bucket")
    store._provider = (Mock(), Mock())
    art = WinnerArt(b"fallback", fallback=True)
    renderer = Mock(return_value=art)
    monkeypatch.setattr("shittim_records.winner_art.render_winner_art", renderer)
    monkeypatch.setattr(store, "_claim", Mock(side_effect=[True, False, False]))
    s3.put_object.return_value = {"VersionId": "v1"}

    saved = store.prepare(projection, snapshot)

    assert saved is not None
    assert (saved["width"], saved["height"], saved["kind"]) == (
        1536,
        1024,
        SEXUAL_MODERATION_FALLBACK,
    )
    upload = s3.put_object.call_args.kwargs
    assert upload["Metadata"] == {
        "source-fingerprint": projection.source_fingerprint,
        "kind": SEXUAL_MODERATION_FALLBACK,
    }
    assert upload["ContentType"] == "image/webp"
    assert upload["ChecksumSHA256"] == (
        base64.b64encode(hashlib.sha256(art.content).digest()).decode("ascii")
    )
    s3.list_objects_v2.return_value = {"Contents": [{"Key": upload["Key"]}]}
    s3.head_object.return_value = {
        "VersionId": "v1",
        "ChecksumSHA256": upload["ChecksumSHA256"],
        "Metadata": upload["Metadata"],
        "ContentLength": len(art.content),
        "ContentType": "image/webp",
    }

    assert store.prepare(projection, snapshot) == saved
    s3.head_object.return_value["Metadata"] = {**upload["Metadata"], "kind": "unknown"}
    with pytest.raises(ValueError, match="stored illustration conflicts"):
        store.prepare(projection, snapshot)
    renderer.assert_called_once()
    assert renderer.call_args.args[0] == "participant-c"
    s3.put_object.assert_called_once()


def test_replayed_unknown_provider_result_is_not_charged_again(debate, monkeypatch, caplog):
    projection, snapshot = debate
    s3, db = Mock(), Mock()
    store = WinnerIllustrations(db, "stats", s3, "bucket")
    store._provider = (Mock(), Mock())
    provider = Mock(side_effect=TimeoutError("private provider content"))
    monkeypatch.setattr("shittim_records.winner_art.render_winner_art", provider)

    class Conditional(Exception):
        pass

    db.exceptions = SimpleNamespace(ConditionalCheckFailedException=Conditional)
    db.put_item.side_effect = [None, Conditional()]
    db.get_item.return_value = {
        "Item": {
            "source_fingerprint": {"S": projection.source_fingerprint},
            "recover_after": {"N": "1"},
        }
    }
    s3.list_objects_v2.return_value = {}
    assert store.prepare(projection, snapshot) is None
    assert store.prepare(projection, snapshot) is None
    assert db.put_item.call_args.kwargs["ConditionExpression"] == "attribute_not_exists(PK)"
    provider.assert_called_once()
    s3.put_object.assert_not_called()
    assert "private provider content" not in caplog.text
