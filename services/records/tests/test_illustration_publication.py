"""Publication timing and recovery at the boundary around a paid image call."""

from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from tests.factories import NOW, completed_snapshot, presentation

from shittim_records.archive import project_completed_debate
from shittim_records.illustration_jobs import WinnerIllustrations
from shittim_records.projector import IllustrationInProgress, ProjectorService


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
    assert [call[0] for call in events.mock_calls] == [
        "archive.is_published",
        *([] if previously_published else ["art"]),
        "archive.put_projection",
        *([] if previously_published else ["mobile.enqueue"]),
        "link.publish",
    ]


def test_pre_cutover_completion_takes_existing_publication_path(debate):
    _projection, snapshot = debate
    archive, enqueue = Mock(), Mock()
    service = ProjectorService(
        source=Mock(),
        configuration=Mock(),
        archive=archive,
        enqueue_illustration=enqueue,
        illustration_start=snapshot.state.updated_at + timedelta(seconds=1),
    )
    service._prepare_partition = Mock(return_value=debate)
    service.project_partition("DEBATE#example", now=NOW)
    archive.put_projection.assert_called_once()
    enqueue.assert_not_called()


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


def test_lost_upload_response_recovers_verified_version_without_second_provider_call(
    debate, monkeypatch
):
    projection, snapshot = debate
    s3, db = Mock(), Mock()
    store = WinnerIllustrations(db, "stats", s3, "bucket")
    store._provider = (Mock(), Mock())
    provider = Mock(return_value=b"example")
    monkeypatch.setattr("shittim_records.winner_art.render_winner_art", provider)
    monkeypatch.setattr(store, "_claim", Mock(side_effect=[True, False]))
    s3.put_object.side_effect = TimeoutError
    with pytest.raises(TimeoutError):
        store.prepare(projection, snapshot)
    upload = s3.put_object.call_args.kwargs
    s3.list_objects_v2.return_value = {"Contents": [{"Key": upload["Key"]}]}
    s3.head_object.return_value = {
        "VersionId": "v1",
        "ChecksumSHA256": upload["ChecksumSHA256"],
        "Metadata": upload["Metadata"],
        "ContentLength": 7,
        "ContentType": "image/webp",
    }
    recovered = store.prepare(projection, snapshot)
    assert recovered is not None and recovered["version_id"] == "v1"
    assert recovered["size_bytes"] == 7 and recovered["key"] == upload["Key"]
    provider.assert_called_once()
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
