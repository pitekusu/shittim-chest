# SPDX-License-Identifier: MIT
"""Offline verification of version binding, routing and durable roster announcement delivery."""

import base64
import hashlib
import io
import json
from typing import Any
from unittest.mock import Mock

import httpx
import pytest
from shittim_chest.adapters.discord.announcements import AnnouncementTarget
from shittim_chest.adapters.dynamodb.codec import unmarshal_item
from tests.discord_upload import uploaded_announcement

from shittim_records import roster_announcements as notice


def roster(name):
    return json.dumps(
        [
            {"name": f"生徒{rarity}" if rarity else name, "school": "学校", "rarity": rarity}
            for rarity in range(5)
        ]
    ).encode()


def encode(value):
    return base64.b64encode(value.encode()).decode()


def response(data, version):
    return {
        "Body": io.BytesIO(data),
        "VersionId": version,
        "ContentType": "application/json",
        "ContentLength": len(data),
        "ChecksumType": "FULL_OBJECT",
        "ChecksumSHA256": base64.b64encode(hashlib.sha256(data).digest()).decode(),
    }


@pytest.fixture
def services(monkeypatch):
    before, after = roster("旧名"), roster("新名")
    event = {"version": "current", "commit": "a" * 40, "sha256": hashlib.sha256(after).hexdigest()}
    metadata = {
        "source-commit": event["commit"],
        "previous-version": encode("previous"),
        "renames": encode(json.dumps([["旧名", "新名"]])),
    }
    s3, database, ssm = Mock(), Mock(), Mock()
    monkeypatch.setenv("MEDIA_BUCKET_NAME", "media")
    monkeypatch.setenv("STATISTICS_TABLE_NAME", "statistics")
    monkeypatch.setenv("SHITTIM_RUNTIME_CONFIG_PARAMETER", "runtime")
    clients = {"s3": s3, "dynamodb": database, "ssm": ssm}
    monkeypatch.setattr(notice.boto3, "client", lambda name, **kwargs: clients[name])

    def get_object(**kwargs):
        if "VersionId" in kwargs:
            return response(before, "previous")
        return {**response(after, "current"), "Metadata": metadata}

    s3.get_object.side_effect = get_object
    s3.head_object.return_value = {"VersionId": "current"}
    database.get_item.return_value = {}
    runtime = object()
    config = Mock(return_value=(runtime, "synthetic"))
    resolve = Mock(return_value=AnnouncementTarget("1", "2", "tic-disorders", "3", "Bot"))
    monkeypatch.setattr(notice, "load_discord_config", config)
    monkeypatch.setattr(notice, "resolve_target_channel", resolve)
    state: dict[str, Any] = {"calls": [], "messages": [], "timeout": False}

    def respond(request):
        state["calls"].append(request.method)
        assert request.url.path.startswith("/channels/2/messages")
        if request.method == "POST":
            sent = {
                **uploaded_announcement(request),
                "id": "4",
                "channel_id": "2",
                "author": {"id": "3"},
                "embeds": [],
            }
            state["messages"].append(sent)
            if state["timeout"]:
                raise httpx.ReadTimeout("synthetic-sensitive-content")
            return httpx.Response(200, json=sent)
        if request.url.path.endswith("/messages"):
            return httpx.Response(200, json=state["messages"])
        return httpx.Response(200, json=state["messages"][0])

    def discord(_token):
        return httpx.Client(transport=httpx.MockTransport(respond), base_url="https://discord.com")

    monkeypatch.setattr(notice, "create_discord_client", discord)
    return event, metadata, s3, database, config, resolve, state


def test_publish_only_verified_differences_and_skip_completed_receipt(services):
    event, _, s3, database, config, resolve, state = services
    assert notice.handler(event, None) == {"state": "posted_and_verified"}
    read = {"Bucket": "media", "Key": notice.ROSTER_KEY, "ChecksumMode": "ENABLED"}
    assert [call.kwargs for call in s3.get_object.call_args_list] == [
        read,
        {**read, "VersionId": "previous"},
    ]
    assert resolve.call_args.kwargs == {"channel_name": "tic-disorders"}
    assert state["calls"] == ["POST", "GET"]
    message = state["messages"][0]
    assert "**改名**" in message["content"] and "旧名 → 新名" in message["content"]
    assert message["allowed_mentions"] == {"parse": []}
    assert message["enforce_nonce"] is True
    saved = database.put_item.call_args.kwargs
    assert saved["ConditionExpression"] == "attribute_not_exists(PK)"
    receipt = unmarshal_item(saved["Item"])
    assert receipt["PK"] == "GACHA#ROSTER#ANNOUNCEMENTS"
    assert receipt["SK"] == event["version"] and receipt["state"] == "attempted"
    assert message["content"] not in str(saved)
    database.update_item.assert_called_once()
    database.get_item.return_value = {"Item": {**saved["Item"], "state": {"S": "sent"}}}
    assert notice.handler(event, None) == {"state": "already_posted"}
    assert len(state["messages"]) == 1
    config.assert_called_once()


def test_same_public_text_from_a_different_version_does_not_suppress_delivery(services):
    event, _, _, _, _, _, state = services
    assert notice.handler(event, None) == {"state": "posted_and_verified"}
    state["messages"][0]["nonce"] = "earlier-version"
    assert notice.handler(event, None) == {"state": "posted_and_verified"}
    assert len(state["messages"]) == 2
    assert state["messages"][0]["content"] == state["messages"][1]["content"]


@pytest.mark.parametrize("nonce", ["earlier-version", None])
def test_ambiguous_attempt_cannot_be_confirmed_by_another_notice(services, nonce):
    event, _, _, database, _, _, state = services
    state["timeout"] = True
    with pytest.raises(RuntimeError, match="ROSTER_ANNOUNCEMENT_FAILED"):
        notice.handler(event, None)
    database.get_item.return_value = {"Item": database.put_item.call_args.kwargs["Item"]}
    state["messages"][0]["nonce"] = nonce
    with pytest.raises(RuntimeError, match="ROSTER_ANNOUNCEMENT_FAILED"):
        notice.handler(event, None)
    assert state["calls"].count("POST") == 1
    database.update_item.assert_not_called()


def test_timeout_recovery_confirms_the_post_without_sending_it_twice(services, caplog):
    event, _, _, database, _, _, state = services
    state["timeout"] = True
    with pytest.raises(RuntimeError, match="ROSTER_ANNOUNCEMENT_FAILED"):
        notice.handler(event, None)
    assert "synthetic-sensitive-content" not in caplog.text
    assert "旧名" not in caplog.text
    database.update_item.assert_not_called()
    database.get_item.return_value = {"Item": database.put_item.call_args.kwargs["Item"]}
    assert notice.handler(event, None) == {"state": "already_posted"}
    assert state["calls"] == ["POST", "GET", "GET"]
    database.update_item.assert_called_once()


@pytest.mark.parametrize("legacy", [True, False])
def test_no_baseline_or_no_changes_does_not_fetch_discord_secrets(services, legacy):
    event, metadata, s3, database, config, _, _ = services
    if legacy:
        del metadata["previous-version"]
    else:
        del metadata["renames"]
        s3.get_object.side_effect = [
            {**response(roster("新名"), "current"), "Metadata": metadata},
            response(roster("新名"), "previous"),
        ]
    assert notice.handler(event, None) == {"state": "unchanged"}
    database.put_item.assert_not_called()
    config.assert_not_called()


@pytest.mark.parametrize(
    "problem",
    [
        "override",
        "version",
        "source",
        "digest",
        "checksum",
        "wrong_previous",
        "corrupt_previous",
        "same_version",
        "unknown_rename",
        "invalid_encoding",
        "newer_version",
    ],
)
def test_unverified_or_stale_publication_never_posts(services, problem):
    event, metadata, s3, database, config, _, state = services
    if problem == "override":
        event["content"] = "untrusted"
    elif problem == "version":
        event["version"] = "stale"
    elif problem == "source":
        metadata["source-commit"] = "b" * 40
    elif problem == "digest":
        event["sha256"] = "a" * 64
    elif problem == "same_version":
        metadata["previous-version"] = encode("current")
    elif problem == "unknown_rename":
        metadata["renames"] = encode(json.dumps([["別名", "新名"]]))
    elif problem == "invalid_encoding":
        metadata["renames"] = "invalid"
    elif problem == "newer_version":
        s3.head_object.return_value = {"VersionId": "other"}
    else:
        current = {**response(roster("新名"), "current"), "Metadata": metadata}
        previous = response(roster("旧名"), "previous")
        if problem == "wrong_previous":
            previous["VersionId"] = "another"
        elif problem == "corrupt_previous":
            previous["ChecksumSHA256"] = "bad"
        else:
            current["ChecksumSHA256"] = "bad"
        s3.get_object.side_effect = [current, previous]
    with pytest.raises(RuntimeError, match="ROSTER_ANNOUNCEMENT_FAILED"):
        notice.handler(event, None)
    if problem != "newer_version":
        config.assert_not_called()
    assert not state["calls"]
    database.put_item.assert_not_called()
