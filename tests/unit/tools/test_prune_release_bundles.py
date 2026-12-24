"""Release ZIP retention without accessing AWS or deleting real objects."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from io import BytesIO
from unittest.mock import Mock
from zipfile import ZipFile

import pytest
from tools import prune_release_bundles as cleanup

RECORDS_KEYS = {f"{index:064x}.zip" for index in range(1, 6)}


def version(number: int, family: str = "records", *, latest: bool = True) -> cleanup.Version:
    key = f"{number:064x}.zip"
    if family == "core":
        key = f"lambda/shittim-chest/{number:064x}/shittim-chest-lambda-arm64.zip"
    return cleanup.Version(
        key,
        f"version-{number}-{latest}",
        100,
        datetime(2026, 1, 1, tzinfo=UTC) + timedelta(days=number),
        latest,
    )


def sample() -> tuple[list[cleanup.Version], dict[str, set[tuple[str, str | None]]]]:
    versions = [version(index, family) for family in ("records", "core") for index in range(1, 6)]
    auxiliary = version(99)
    versions.append(auxiliary)
    references: dict[str, set[tuple[str, str | None]]] = {
        "records": {(version(2).key, version(2).version_id)},
        "core": {(version(2, "core").key, None), (auxiliary.key, None)},
    }
    return versions, references


@pytest.mark.parametrize("family", ["core", "records"])
def test_keeps_current_and_two_newest_distinct_keys_and_foreign_assets(family: str) -> None:
    versions, references = sample()
    deleted = cleanup.plan_deletions(versions, references, family, RECORDS_KEYS)
    assert {item.key for item in deleted} == {version(1, family).key, version(3, family).key}


def test_pinned_version_survives_and_versions_do_not_count_as_generations() -> None:
    versions, references = sample()
    old = replace(version(2), latest=False)
    versions.remove(version(2))
    versions.extend([old, replace(version(2), version_id="new-current"), version(4, latest=False)])
    deleted = cleanup.plan_deletions(versions, references, "records", RECORDS_KEYS)
    assert old not in deleted
    assert version(4, latest=False) in deleted
    assert version(5) not in deleted


def test_fewer_than_three_keeps_all_and_missing_live_asset_stops() -> None:
    versions, references = sample()
    versions = [
        item
        for item in versions
        if item.key in {key for refs in references.values() for key, _ in refs}
    ]
    assert cleanup.plan_deletions(versions, references, "records", RECORDS_KEYS) == []
    versions.remove(version(2))
    with pytest.raises(cleanup.CleanupError, match="deployed_asset_missing"):
        cleanup.plan_deletions(versions, references, "records", RECORDS_KEYS)


def test_cloudformation_resolves_exact_versions_and_rejects_pending_change_sets() -> None:
    cloudformation = Mock()
    cloudformation.describe_stacks.return_value = {
        "Stacks": [
            {
                "StackStatus": "UPDATE_COMPLETE",
                "Parameters": [
                    {"ParameterKey": "BundleKey", "ParameterValue": "bundle.zip"},
                ],
            }
        ]
    }
    cloudformation.get_paginator.return_value.paginate.return_value = [{"Summaries": []}]
    cloudformation.get_template.return_value = {
        "TemplateBody": {
            "Resources": {
                "Function": {
                    "Type": "AWS::Lambda::Function",
                    "Properties": {
                        "Code": {
                            "S3Bucket": "bucket",
                            "S3Key": {"Ref": "BundleKey"},
                            "S3ObjectVersion": "pinned",
                        }
                    },
                },
            }
        }
    }
    assert cleanup.deployed_references(cloudformation, "bucket") == {
        family: {("bundle.zip", "pinned")} for family in ("core", "records")
    }
    cloudformation.get_paginator.return_value.paginate.return_value = [
        {
            "Summaries": [{"ExecutionStatus": "AVAILABLE"}],
        }
    ]
    with pytest.raises(cleanup.CleanupError, match="pending_release_change_set"):
        cleanup.deployed_references(cloudformation, "bucket")


def test_inventory_ignores_templates_but_rejects_zip_delete_markers() -> None:
    s3 = Mock()
    s3.get_paginator.return_value.paginate.return_value = [
        {
            "Versions": [{"Key": "template.json"}],
            "DeleteMarkers": [{"Key": "template.json"}],
        }
    ]
    assert cleanup.inventory(s3, "bucket", "account") == []
    s3.get_paginator.return_value.paginate.return_value = [
        {
            "DeleteMarkers": [{"Key": version(1).key}],
        }
    ]
    with pytest.raises(cleanup.CleanupError, match="bundle_delete_marker_present"):
        cleanup.inventory(s3, "bucket", "account")


@pytest.fixture
def clients(monkeypatch: pytest.MonkeyPatch) -> tuple[Mock, Mock, list[cleanup.Version]]:
    versions, references = sample()
    versions.append(version(1, latest=False))
    s3, cloudformation = Mock(), Mock()
    s3.get_bucket_versioning.return_value = {"Status": "Enabled"}
    monkeypatch.setattr(cleanup, "deployed_references", Mock(return_value=references))
    monkeypatch.setattr(cleanup, "inventory", lambda *_: list(versions))
    monkeypatch.setattr(cleanup, "records_bundle_keys", lambda *_: (RECORDS_KEYS, 30, 300))

    def delete(**kwargs: object) -> dict[str, object]:
        payload = kwargs["Delete"]
        assert isinstance(payload, dict)
        targets = {(item["Key"], item["VersionId"]) for item in payload["Objects"]}
        versions[:] = [item for item in versions if (item.key, item.version_id) not in targets]
        return {}

    s3.delete_objects.side_effect = delete
    return s3, cloudformation, versions


def run_prune(
    clients: tuple[Mock, Mock, list[cleanup.Version]],
    *,
    apply: bool = False,
    digest: str | None = None,
) -> dict[str, object]:
    return cleanup.prune(
        clients[0],
        clients[1],
        account="000000000000",
        family="records",
        apply=apply,
        expected_plan=digest,
    )


def test_dry_run_and_changed_plan_never_delete(
    clients: tuple[Mock, Mock, list[cleanup.Version]],
) -> None:
    plan = run_prune(clients)
    assert plan["state"] == "planned"
    assert plan["classification_read_bytes"] == 30
    assert plan["classification_candidate_bytes"] == 300
    with pytest.raises(cleanup.CleanupError, match="cleanup_plan_changed"):
        run_prune(clients, apply=True, digest="different-plan")
    clients[0].delete_objects.assert_not_called()


def range_response(payload: bytes, item: cleanup.Version, byte_range: str) -> dict[str, object]:
    start, end = map(int, byte_range.removeprefix("bytes=").split("-"))
    body = payload[start : end + 1]
    return {
        "Body": BytesIO(body),
        "ContentLength": len(body),
        "ContentRange": f"bytes {start}-{end}/{len(payload)}",
        "VersionId": item.version_id,
    }


def bundle(*, marker: bool = True, large_directory: bool = False) -> bytes:
    with BytesIO() as buffer:
        with ZipFile(buffer, "w") as archive:
            archive.writestr("shittim_records/__init__.py" if marker else "index.js", "")
            archive.writestr("data", bytes(cleanup.ZIP_TAIL_BYTES))
            if large_directory:
                for i in range(20):
                    archive.writestr(f"{i}-" + "x" * 55000, "")
        return buffer.getvalue()


@pytest.mark.parametrize("marker", [True, False])
def test_only_reads_suffix_even_if_first_entry_is_outside_it(marker: bool) -> None:
    payload = bundle(marker=marker)
    item = replace(version(1), size=len(payload))
    s3 = Mock()
    start = len(payload) - cleanup.ZIP_TAIL_BYTES
    expected_range = f"bytes={start}-{len(payload) - 1}"
    s3.get_object.return_value = range_response(payload, item, expected_range)
    keys, transferred, candidates = cleanup.records_bundle_keys(s3, "bucket", "account", [item])
    assert keys == ({item.key} if marker else set())
    assert transferred == cleanup.ZIP_TAIL_BYTES < candidates == len(payload)
    s3.get_object.assert_called_once_with(
        Bucket="bucket",
        Key=item.key,
        VersionId=item.version_id,
        ExpectedBucketOwner="account",
        Range=expected_range,
    )


def test_oversized_directory_fetches_only_missing_prefix_of_same_version() -> None:
    payload = bundle(large_directory=True)
    item = replace(version(1), size=len(payload))
    s3 = Mock()
    start = len(payload) - cleanup.ZIP_TAIL_BYTES
    ranges = [f"bytes={start}-{len(payload) - 1}", f"bytes=0-{start - 1}"]
    s3.get_object.side_effect = [range_response(payload, item, r) for r in ranges]
    assert cleanup.records_bundle_keys(s3, "bucket", "account", [item]) == (
        {item.key},
        len(payload),
        len(payload),
    )
    assert [call.kwargs["Range"] for call in s3.get_object.call_args_list] == ranges
    assert all(call.kwargs["VersionId"] == item.version_id for call in s3.get_object.call_args_list)


@pytest.mark.parametrize(
    ("field", "value", "error"),
    [
        ("VersionId", "another-version", "bundle_range_mismatch"),
        ("ContentRange", "bytes 0-7/8", "bundle_range_mismatch"),
        ("ContentLength", 7, "bundle_range_mismatch"),
        ("Body", b"short", "bundle_size_mismatch"),
        ("Body", b"longer than expected", "bundle_size_mismatch"),
    ],
)
def test_invalid_range_never_retries_or_deletes(
    field: str,
    value: object,
    error: str,
) -> None:
    s3 = Mock()
    item = replace(version(1), size=9)
    response = range_response(b"123456789", item, "bytes=0-8")
    response[field] = BytesIO(value) if isinstance(value, bytes) else value
    s3.get_object.return_value = response
    with pytest.raises(cleanup.CleanupError, match=error):
        cleanup.records_bundle_keys(s3, "bucket", "account", [item])
    assert s3.get_object.call_count == 1
    body = s3.get_object.return_value["Body"]
    assert isinstance(body, BytesIO) and body.closed
    s3.delete_objects.assert_not_called()


def test_broken_large_archive_stops_apply_before_deletion(monkeypatch: pytest.MonkeyPatch) -> None:
    payload = bytes(cleanup.ZIP_TAIL_BYTES + 19)
    item = replace(version(1), size=len(payload))
    s3 = Mock()
    s3.get_bucket_versioning.return_value = {"Status": "Enabled"}
    s3.get_object.side_effect = lambda **kw: range_response(payload, item, kw["Range"])
    monkeypatch.setattr(cleanup, "deployed_references", lambda *_: {})
    monkeypatch.setattr(cleanup, "inventory", lambda *_: [item])
    with pytest.raises(cleanup.CleanupError, match="invalid_bundle_zip"):
        cleanup.prune(
            s3, Mock(), account="000000000000", family="records", apply=True, expected_plan=None
        )
    assert s3.get_object.call_count == 2
    s3.delete_objects.assert_not_called()


def test_oversize_bundle_is_rejected_before_read() -> None:
    s3 = Mock()
    item = replace(version(1), size=cleanup.MAX_BUNDLE_BYTES + 1)
    with pytest.raises(cleanup.CleanupError, match="bundle_size_out_of_bounds"):
        cleanup.records_bundle_keys(s3, "bucket", "account", [item])
    s3.get_object.assert_not_called()


def test_superseded_auxiliary_zip_cannot_consume_a_records_generation() -> None:
    versions, references = sample()
    superseded_auxiliary = version(98)
    versions.append(superseded_auxiliary)
    s3 = Mock()
    objects: dict[str, bytes] = {}
    for item in versions:
        if not cleanup.ZIP_PATTERNS["records"].fullmatch(item.key):
            continue
        with BytesIO() as buffer:
            with ZipFile(buffer, "w") as archive:
                archive.writestr(
                    "shittim_records/__init__.py" if item.key in RECORDS_KEYS else "index.js", ""
                )
            objects[item.key] = buffer.getvalue()
    versions = [
        replace(item, size=len(objects[item.key])) if item.key in objects else item
        for item in versions
    ]
    by_key = {v.key: v for v in versions}
    s3.get_object.side_effect = lambda **kw: range_response(
        objects[kw["Key"]], by_key[kw["Key"]], kw["Range"]
    )
    identified, read, total = cleanup.records_bundle_keys(s3, "bucket", "account", versions)
    assert read == total == sum(map(len, objects.values()))
    assert identified == RECORDS_KEYS
    deleted = cleanup.plan_deletions(versions, references, "records", identified)
    assert {item.key for item in deleted} == {version(1).key, version(3).key}
    assert all(call.kwargs["VersionId"] for call in s3.get_object.call_args_list)


def test_invalid_zip_stops_classification_and_closes_stream() -> None:
    s3 = Mock()
    item = replace(version(1), size=9)
    s3.get_object.return_value = range_response(b"not-a-zip", item, "bytes=0-8")
    with pytest.raises(cleanup.CleanupError, match="invalid_bundle_zip"):
        cleanup.records_bundle_keys(s3, "bucket", "account", [item])
    assert s3.get_object.call_count == 1
    body = s3.get_object.return_value["Body"]
    assert isinstance(body, BytesIO) and body.closed


def test_apply_deletes_explicit_versions_in_separate_phases_and_verifies(
    clients: tuple[Mock, Mock, list[cleanup.Version]],
) -> None:
    plan = run_prune(clients)
    result = run_prune(clients, apply=True, digest=str(plan["plan_sha256"]))
    assert result["state"] == "deleted_and_verified"
    calls = clients[0].delete_objects.call_args_list
    assert len(calls) == 2
    assert calls[0].kwargs["Delete"]["Objects"] == [
        {
            "Key": version(1).key,
            "VersionId": version(1, latest=False).version_id,
        }
    ]
    assert all(
        set(item) == {"Key", "VersionId"}
        for call in calls
        for item in call.kwargs["Delete"]["Objects"]
    )


def test_partial_failure_stops_before_deleting_current_versions(
    clients: tuple[Mock, Mock, list[cleanup.Version]],
) -> None:
    plan = run_prune(clients)
    clients[0].delete_objects.side_effect = None
    clients[0].delete_objects.return_value = {"Errors": [{"Code": "AccessDenied"}]}
    with pytest.raises(cleanup.CleanupError, match="partial_version_deletion_failed"):
        run_prune(clients, apply=True, digest=str(plan["plan_sha256"]))
    assert clients[0].delete_objects.call_count == 1


def test_changed_deployed_reference_prevents_deletion(
    clients: tuple[Mock, Mock, list[cleanup.Version]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    plan = run_prune(clients)
    _, references = sample()
    monkeypatch.setattr(cleanup, "deployed_references", Mock(side_effect=[references, {}]))
    with pytest.raises(cleanup.CleanupError, match="deployed_references_changed"):
        run_prune(clients, apply=True, digest=str(plan["plan_sha256"]))
    clients[0].delete_objects.assert_not_called()
