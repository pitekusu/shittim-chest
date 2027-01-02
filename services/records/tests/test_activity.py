"""Broadcast windows, private session leases and Discord authorization."""

from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from typing import Any, cast
from unittest.mock import Mock
from urllib.parse import parse_qs

import httpx2
import pytest
from pydantic import ValidationError
from shittim_chest.application.discord import DiscordBotSlot
from tests.activity_fixture import Participants, Sessions, archive_only, event
from tests.test_auth_adapters import CLIENT_ID, GUILD_ID, USER_ID, oauth_config
from tests.test_dynamodb_integration import dynamodb_client as dynamodb_client
from tests.test_dynamodb_integration import table_names as table_names

from shittim_records import activity_handler
from shittim_records.activity import (
    LEASE_MS,
    MAX_SESSION_MS,
    RECHECK_MS,
    Broadcast,
    Catalog,
    Episode,
    Failure,
    Join,
    Session,
    digest,
    load_catalog,
    participant,
)
from shittim_records.activity_adapters import DiscordAPI, DynamoSessions

CHANNEL = "4" * 18
MAIN = "5" * 18
OTHER_VOICE = "6" * 18
INSTANCE = "i-example"
GRANT = {"code": "offline", "verifier": "v" * 43, "instanceId": INSTANCE}
START = 1_800_000_000_000
END = START + 246_000
START_ISO = "2027-01-15T17:00:00+09:00"


@pytest.fixture
def broadcast():
    return Broadcast(Sessions(), Participants(), archive_only(), lambda: START)


def enter(broadcast: Broadcast, viewer: int, instance: str = INSTANCE) -> Session:
    result = broadcast.join(Join(instanceId=instance, code=f"viewer{viewer}", verifier="v" * 43))
    return Session(instanceId=instance, token=cast(str, result["token"]))


def premiere(*dates: object) -> Catalog:
    data = archive_only().model_dump(mode="json")
    ref = data["archives"].pop()
    data["schedule"] = [{**ref, "scheduledAt": date} for date in dates]
    return Catalog.model_validate_json(json.dumps(data))


def test_program_only_accepts_published_versioned_media():
    catalog = load_catalog()
    ref = archive_only().archives[0]
    assert ref in catalog.archives
    episode = catalog.episode(ref)
    assert episode.durationMs == 246_000
    for key, invalid in (
        ("videoObjectKey", "https://example.org/movie.mp4"),
        ("subtitleObjectKey", "assets/../other.vtt"),
        ("durationMs", True),
        ("status", "DRAFT"),
        ("durationMs", 1_200_001),
    ):
        with pytest.raises(ValidationError):
            Episode.model_validate({**episode.model_dump(), key: invalid})


def test_broadcast_windows_and_automatic_archives_are_independent_of_viewers():
    catalog = premiere(START_ISO, "2027-01-15T08:13:00Z")
    first, second = catalog.schedule
    episode = catalog.episode(first).model_dump(mode="json")
    assert first.starts_at_ms == START
    assert second.starts_at_ms == START + 780_000
    assert catalog.snapshot(START - 1) == {
        "serverTime": START - 1,
        "live": None,
        "thanksUntil": None,
        "next": {
            "startsAt": START,
            "title": episode["title"],
            "description": episode["description"],
            "durationMs": 246_000,
            "posterObjectKey": episode["posterObjectKey"],
        },
        "archives": [],
    }
    for now in (START, END - 1):
        live = catalog.snapshot(now)
        assert live["live"] == {"startsAt": START, "episode": episode}
        preview = live["next"]
        assert isinstance(preview, dict) and preview["startsAt"] == second.starts_at_ms
        assert live["thanksUntil"] is None
        assert live["archives"] == []
    for now in (END, END + 299_999):
        thanks = catalog.snapshot(now)
        assert thanks["live"] is None
        assert thanks["thanksUntil"] == END + 300_000
        assert thanks["archives"] == [episode]
    waiting = catalog.snapshot(END + 300_000)
    assert waiting["thanksUntil"] is None and waiting["live"] is None
    preview = waiting["next"]
    assert isinstance(preview, dict) and preview["startsAt"] == second.starts_at_ms
    again = catalog.snapshot(second.starts_at_ms)
    assert again["live"] == {"startsAt": second.starts_at_ms, "episode": episode}
    assert again["archives"] == [episode]
    assert again["next"] is None
    assert catalog.snapshot(second.starts_at_ms + 246_000)["archives"] == [episode]


def test_archive_only_catalog_has_no_fake_schedule_and_hides_unpublished_titles():
    catalog = archive_only()
    episode = catalog.episodes[0]
    assert catalog.snapshot(START) == {
        "serverTime": START,
        "next": None,
        "live": None,
        "thanksUntil": None,
        "archives": [episode.model_dump(mode="json")],
    }
    assert catalog.snapshot(int(episode.publishedAt.timestamp()) * 1000 - 1)["archives"] == []


def test_archive_does_not_disclose_the_next_edition_and_repeats_are_deduplicated():
    data = archive_only().model_dump(mode="json")
    first = data["episodes"][0]
    second = {**first, "version": 2, "videoObjectKey": "assets/second.mp4"}
    data["episodes"].append(second)
    ref = data["archives"][0]
    data["schedule"] = [
        {**ref, "version": 2, "scheduledAt": "2027-01-15T08:00:00.000Z"},
        {**ref, "scheduledAt": "2027-01-15T08:13Z"},
    ]
    catalog = Catalog.model_validate_json(json.dumps(data))
    assert second["videoObjectKey"] not in json.dumps(catalog.snapshot(START - 1))
    assert catalog.snapshot(END - 1)["archives"] == [first]
    assert catalog.snapshot(END)["archives"] == [second, first]
    assert catalog.snapshot(END + 780_000)["archives"] == [first, second]


def test_invalid_schedules_and_ambiguous_references_fail_closed():
    for date in (
        "2026-12-25T08:00Z",
        "2027-01-15T08:00:00",
        "2027-01-15T08:00:01Z",
        "2027-01-15T08:00:00.001Z",
        str(START),
        START,
    ):
        with pytest.raises(ValidationError):
            premiere(date)
    for second in (
        "2027-01-15T07:00Z",
        "2027-01-15T08:00Z",
        "2027-01-15T08:04Z",
        "2027-01-15T08:12Z",  # Its notice would interrupt the closing card.
    ):
        with pytest.raises(ValidationError):
            premiere(START_ISO, second)
    data = archive_only().model_dump(mode="json")
    bad_ref = {**data["archives"][0], "version": 2}
    for change in (
        {"archives": [bad_ref]},
        {"schedule": [{**bad_ref, "scheduledAt": START_ISO}]},
        {"episodes": data["episodes"] * 2},
        {"archives": data["archives"] * 2},
    ):
        with pytest.raises(ValidationError):
            Catalog.model_validate_json(json.dumps({**data, **change}))


def test_late_joiners_get_the_same_program_without_a_host_or_controls(broadcast, monkeypatch):
    broadcast.catalog = premiere(START_ISO)
    first = enter(broadcast, 0)
    broadcast.sync(first, leave=True)
    broadcast.clock = lambda: START + 120_000
    late = enter(broadcast, 1)
    other = enter(broadcast, 2, "another")
    assert broadcast.sync(late) == broadcast.sync(other)
    state = broadcast.sync(late)
    assert state["serverTime"] - state["live"]["startsAt"] == 120_000
    assert state.keys() == {"serverTime", "live", "next", "thanksUntil", "archives"}
    monkeypatch.setattr(activity_handler, "service", lambda: broadcast)
    for action in ("play", "pause", "seek", "restart"):
        payload = event("control", {**late.model_dump(), "action": action, "revision": 1})
        response = activity_handler.handler(payload, None)
        assert response["statusCode"] == 410 and response["body"] == "{}"
    assert broadcast.sync(late) == state
    assert broadcast.store.writes == 4


def test_lease_heartbeat_and_leave(broadcast):
    first, second = enter(broadcast, 0), enter(broadcast, 1)
    for _ in range(50):
        broadcast.sync(second)
    assert broadcast.store.writes == 2
    broadcast.clock = lambda: START + RECHECK_MS
    broadcast.sync(second)
    assert broadcast.store.writes == 3
    broadcast.clock = lambda: START + LEASE_MS
    with pytest.raises(Failure) as expired:
        broadcast.sync(first)
    assert expired.value.status == 401
    broadcast.sync(second, leave=True)
    assert broadcast.store.read(second.key) is None
    with pytest.raises(Failure):
        broadcast.sync(second)


def test_heartbeats_do_not_extend_the_session_deadline(broadcast):
    first = enter(broadcast, 0)
    now = START
    broadcast.clock = lambda: now
    while now + RECHECK_MS < START + MAX_SESSION_MS:
        now += RECHECK_MS
        broadcast.sync(first)
    now = START + MAX_SESSION_MS
    with pytest.raises(Failure) as expired:
        broadcast.sync(first)
    assert expired.value.status == 401
    broadcast.sync(enter(broadcast, 1))


def test_participant_loss_revokes_only_that_session(broadcast):
    first, second = enter(broadcast, 0), enter(broadcast, 1)
    broadcast.discord.users.remove("viewer0")
    broadcast.clock = lambda: START + RECHECK_MS
    with pytest.raises(Failure) as revoked:
        broadcast.sync(first)
    assert revoked.value.status == 403 and broadcast.store.read(first.key) is None
    broadcast.sync(second)
    with pytest.raises(Failure):
        broadcast.sync(second.model_copy(update={"instanceId": "other"}))


@pytest.mark.parametrize("leave", [True, False])
def test_rechecking_membership_cannot_undo_departure_or_expiry(broadcast, monkeypatch, leave):
    first = enter(broadcast, 0)
    broadcast.clock = lambda: START + RECHECK_MS

    def delayed_check(*_):
        if leave:
            broadcast.sync(first, leave=True)
        else:
            broadcast.clock = lambda: START + LEASE_MS

    monkeypatch.setattr(broadcast.discord, "require_connected", delayed_check)
    with pytest.raises(Failure) as expired:
        broadcast.sync(first)
    assert expired.value.status == 401
    assert broadcast.store.writes == (2 if leave else 1)


def test_cold_start_uses_only_expected_parameters_and_reads_activity_partition(monkeypatch):
    names = ["oauth", "moderator", "runtime/v0004"]
    monkeypatch.setenv("OAUTH_CONFIG_PARAMETER_NAME", names[0])
    monkeypatch.setenv("MODERATOR_TOKEN_PARAMETER_NAME", names[1])
    monkeypatch.setenv("RUNTIME_CONFIG_PARAMETER_NAME", names[2])
    monkeypatch.setenv("SESSION_TABLE_NAME", "sessions")
    runtime = {
        "schema_version": "2",
        "config_version": "v0004",
        "guild_id": GUILD_ID,
        "allowed_channel_ids": [MAIN],
        "farewell_channel_id": MAIN,
        "identities": [
            {"slot": slot.value, "application_id": str(i) * 18}
            for i, slot in enumerate(DiscordBotSlot, 1)
        ],
    }
    ssm, dynamo = Mock(), Mock()
    ssm.get_parameters.return_value = {
        "Parameters": [
            {"Name": names[2], "Value": json.dumps(runtime)},
            {"Name": names[1], "Value": "bot"},
            {"Name": names[0], "Value": oauth_config().model_dump_json()},
        ]
    }
    dynamo.get_item.return_value = {}
    monkeypatch.setattr(
        activity_handler.boto3, "client", lambda name, **_: {"ssm": ssm, "dynamodb": dynamo}[name]
    )
    activity_handler.service.cache_clear()
    try:
        reply = activity_handler.handler(
            event("state", {"instanceId": INSTANCE, "token": "0" * 43}), None
        )
        assert reply["statusCode"] == 401
        assert reply["body"] == "{}"
        ssm.get_parameters.assert_called_once_with(Names=names, WithDecryption=True)
        dynamo.get_item.assert_called_once_with(
            TableName="sessions",
            ConsistentRead=True,
            Key={
                "PK": {"S": f"ACTIVITY#{digest(INSTANCE + ':' + '0' * 43)}"},
                "SK": {"S": "BROADCAST#1"},
            },
        )
        for invalid in ({"config_version": "v0005"}, {"guild_id": MAIN}):
            activity_handler.service.cache_clear()
            ssm.get_parameters.return_value["Parameters"][0]["Value"] = json.dumps(
                {**runtime, **invalid}
            )
            response = activity_handler.handler(
                event("state", {"instanceId": INSTANCE, "token": "0" * 43}), None
            )
            assert response["statusCode"] == 503
        dynamo.get_item.assert_called_once()
    finally:
        activity_handler.service.cache_clear()


def test_no_records_credential_or_claimed_identity(monkeypatch, broadcast):
    monkeypatch.setattr(activity_handler, "service", lambda: broadcast)
    removed = activity_handler.handler(
        event("token", {"code": "offline", "verifier": "v" * 43}), None
    )
    assert removed["statusCode"] == 410 and removed["body"] == "{}"
    assert removed["headers"]["cache-control"] == "private, no-store"
    for path, fields in [
        ("join", {"accessToken": "viewer1", "instanceId": "x"}),
        ("join", {**GRANT, "accessToken": "viewer1"}),
        ("join", {**GRANT, "guildId": "a"}),
        ("join", {**GRANT, "userId": "viewer1"}),
        ("join", {**GRANT, "instanceId": "../x"}),
        ("join", {**GRANT, "code": ""}),
        ("join", {**GRANT, "verifier": "v" * 42}),
        ("state", {"instanceId": INSTANCE, "token": "a" * 43, "positionMs": 0}),
        ("state", {"instanceId": INSTANCE, "token": "a" * 43, "action": "play"}),
        ("state", {"instanceId": INSTANCE, "token": "a" * 43, "serverTime": START}),
        ("state", {"userId": "x"}),
        ("state", {"voice": {}}),
    ]:
        payload = event(path, fields)
        payload["headers"].update({"cookie": "session=invalid", "authorization": "Bearer invalid"})
        reply = activity_handler.handler(payload, None)
        assert reply["statusCode"] == 400
        assert reply["body"] == "{}"
        assert reply["headers"]["cache-control"] == "private, no-store"
    payload = event("join", {**GRANT, "code": "viewer1", "instanceId": "outside"})
    assert activity_handler.handler(payload, None)["statusCode"] == 403
    payload["body"] = '{"instanceId":"a",' + json.dumps(GRANT)[1:]
    assert activity_handler.handler(payload, None)["statusCode"] == 400
    assert broadcast.store.writes == 0


def discord(payload: dict[str, Any], *, status=200, authorization=None):
    def respond(request: httpx2.Request):
        if request.url.path.endswith("/oauth2/token"):
            form = parse_qs(request.content.decode())
            assert form == {
                "client_id": [CLIENT_ID],
                "grant_type": ["authorization_code"],
                "code": ["offline"],
                "code_verifier": ["v" * 43],
            }
            assert "authorization" not in request.headers
        elif request.url.path.endswith("/oauth2/@me"):
            assert request.headers["authorization"] == "Bearer local"
            if isinstance(authorization, int):
                return httpx2.Response(authorization)
            if authorization is not None:
                return httpx2.Response(200, json=authorization)
        else:
            assert request.headers["authorization"] == "Bot local"
        return httpx2.Response(status, json=payload)

    return DiscordAPI(
        httpx2.Client(transport=httpx2.MockTransport(respond)),
        oauth_config(),
        "local",
        text_channels=frozenset({MAIN}),
    )


def test_embedded_oauth_checks_the_effective_grant():
    request = Join(**GRANT)
    result = {"token_type": "Bearer", "access_token": "local"}
    auth = {"application": {"id": CLIENT_ID}, "user": {"id": USER_ID}, "scopes": ["identify"]}
    for change in ({}, {"scope": "identify"}, {"token_type": "bearer"}, {"scope": ["identify"]}):
        assert discord({**result, **change}, authorization=auth).identify(request) == USER_ID
    for change in ({"token_type": "Basic"}, {"access_token": ""}, {"access_token": "bad\r\n"}):
        with pytest.raises(Failure) as denied:
            discord({**result, **change}, authorization=auth).identify(request)
        assert denied.value.reason == "auth"
    # Even a perfect-looking token response must not bypass the authorization lookup.
    for invalid in (
        401,
        403,
        {},
        {**auth, "application": {"id": CHANNEL}},
        {**auth, "user": {}},
        {**auth, "user": {"id": 1}},
        {**auth, "scopes": []},
        {**auth, "scopes": "identify"},
        {**auth, "scopes": ["identify.premium"]},
        {**auth, "scopes": ["guilds"]},
        {**auth, "scopes": ["identify", None]},
    ):
        with pytest.raises(Failure) as denied:
            discord({**result, "scope": "identify"}, authorization=invalid).identify(request)
        assert denied.value.reason == "auth"


@pytest.mark.parametrize(
    ("error", "category"),
    [
        ("invalid_grant", "invalid_grant"),
        ("untrusted", "provider_rejected"),
        (["untrusted"], "provider_rejected"),
    ],
)
def test_token_denials_do_not_disclose_provider_details(
    monkeypatch, broadcast, caplog, error, category
):
    broadcast.discord = discord({"error": error, "error_description": "sensitive"}, status=400)
    monkeypatch.setattr(activity_handler, "service", lambda: broadcast)
    response = activity_handler.handler(event("join", GRANT), None)
    assert response["statusCode"] == 403
    assert json.loads(response["body"]) == {"reason": "auth"}
    assert f"activity_oauth_denied cause={category} status=400" in caplog.text
    for value in ("offline", "v" * 43, "untrusted", "sensitive", CLIENT_ID):
        assert value not in caplog.text


def test_join_requires_identify_before_creating_a_session(monkeypatch, broadcast, caplog):
    broadcast.discord = discord(
        {"token_type": "bearer", "scope": "identify", "access_token": "local"},
        authorization={
            "application": {"id": CLIENT_ID},
            "user": {"id": USER_ID},
            "scopes": ["other-scope"],
        },
    )
    monkeypatch.setattr(activity_handler, "service", lambda: broadcast)
    response = activity_handler.handler(event("join", GRANT), None)
    assert response["statusCode"] == 403
    assert json.loads(response["body"]) == {"reason": "auth"}
    assert response["headers"]["cache-control"] == "private, no-store"
    assert broadcast.store.writes == 0
    assert "activity_oauth_denied cause=identify_missing" in caplog.text
    for value in ("local", "other-scope", CLIENT_ID, USER_ID, GRANT["code"], GRANT["verifier"]):
        assert value not in caplog.text


def test_verify_origin_and_actual_participant(monkeypatch):
    location = {"guild_id": GUILD_ID, "channel_id": MAIN, "kind": "gc"}
    instance = {
        "application_id": CLIENT_ID,
        "instance_id": INSTANCE,
        "location": location,
        "users": [USER_ID],
    }
    member = participant(INSTANCE, USER_ID)
    monkeypatch.setattr(DiscordAPI, "_channel_type", lambda *_: 0)
    monkeypatch.setattr(DiscordAPI, "enabled", lambda _: True)
    discord(instance).require_connected(INSTANCE, member)
    for mismatch in [
        {"application_id": CHANNEL},
        {"instance_id": "different"},
        {"users": [CHANNEL]},
        {"location": {**location, "guild_id": USER_ID}},
        {"location": {"channel_id": CHANNEL, "kind": "pc"}},
    ]:
        with pytest.raises(Failure) as denied:
            discord({**instance, **mismatch}).require_connected(INSTANCE, member)
        assert denied.value.status == 403


def test_disabling_activities_blocks_membership_before_reading_an_instance():
    api = discord({"id": CLIENT_ID, "flags_new": "0"})
    with pytest.raises(Failure) as denied:
        api.require_connected(INSTANCE, participant(INSTANCE, USER_ID))
    assert denied.value.status == 403


def test_main_chat_and_voice_launch_use_independent_discord_evidence(
    monkeypatch, broadcast, caplog
):
    voice = {"guild_id": GUILD_ID, "user_id": USER_ID, "channel_id": CHANNEL}
    source = {"kind": "gc", "guild_id": GUILD_ID, "channel_id": MAIN}
    types = {MAIN: 0, CHANNEL: 2, USER_ID: 0, OTHER_VOICE: 13}
    voice_lookups = []

    def respond(request: httpx2.Request):
        path = request.url.path
        if path.endswith("/oauth2/token"):
            assert "authorization" not in request.headers
            return httpx2.Response(
                200,
                json={
                    "token_type": "Bearer",
                    "access_token": "local",
                    "refresh_token": "never-return",
                    "scope": "guilds.members.read identify",
                },
            )
        expected = "Bearer local" if path.endswith("/oauth2/@me") else "Bot local"
        assert request.headers["authorization"] == expected
        if path.endswith(f"/guilds/{GUILD_ID}/voice-states/{USER_ID}"):
            voice_lookups.append(1)
            if not voice:
                return httpx2.Response(404)
            return httpx2.Response(200, json=voice)
        if path.endswith("/oauth2/@me"):
            return httpx2.Response(
                200,
                json={
                    "application": {"id": CLIENT_ID},
                    "user": {"id": USER_ID},
                    "scopes": ["guilds.members.read", "identify"],
                },
            )
        if path.endswith(f"/applications/{CLIENT_ID}/activity-instances/{INSTANCE}"):
            return httpx2.Response(
                200,
                json={
                    "application_id": CLIENT_ID,
                    "instance_id": INSTANCE,
                    "location": source,
                    "users": [USER_ID],
                },
            )
        if path.endswith("/applications/@me"):
            return httpx2.Response(200, json={"id": CLIENT_ID, "flags_new": str(1 << 17)})
        channel = path.rsplit("/", 1)[-1]
        assert path.endswith(f"/channels/{channel}")
        return httpx2.Response(
            200, json={"id": channel, "guild_id": GUILD_ID, "type": types[channel]}
        )

    api = DiscordAPI(
        httpx2.Client(transport=httpx2.MockTransport(respond)),
        oauth_config(),
        "local",
        text_channels=frozenset({MAIN}),
    )
    broadcast.discord = api
    monkeypatch.setattr(activity_handler, "service", lambda: broadcast)
    member = participant(INSTANCE, USER_ID)
    # An allowed text channel never requires, looks up, or binds the current call.
    api.require_connected(INSTANCE, member)
    voice.clear()
    reply = activity_handler.handler(event("join", GRANT), None)
    assert reply["statusCode"] == 200
    assert reply["headers"]["cache-control"] == "private, no-store"
    body = json.loads(reply["body"])
    assert body.keys() == {
        "serverTime",
        "processingMs",
        "token",
        "next",
        "live",
        "thanksUntil",
        "archives",
    }
    assert len(body["token"]) == 43
    session = Session(instanceId=INSTANCE, token=body["token"])
    voice.update(user_id=USER_ID, channel_id=OTHER_VOICE)
    broadcast.clock = lambda: START + RECHECK_MS
    broadcast.sync(session)
    assert not voice_lookups
    stored = broadcast.store.read(session.key).model_dump_json()
    for value in (
        "accessToken",
        "local",
        "never-return",
        "guilds.members.read",
        USER_ID,
        CLIENT_ID,
        GRANT["code"],
        GRANT["verifier"],
    ):
        assert value not in reply["body"] + caplog.text + stored
    for bad_origin in (USER_ID, OTHER_VOICE):
        source["channel_id"] = bad_origin
        with pytest.raises(Failure) as error:
            api.require_connected(INSTANCE, member)
        assert error.value.status == 403
    source["channel_id"] = CHANNEL
    # A stale text allowlist must not exempt a voice origin from the call check.
    monkeypatch.setattr(api, "_text_channels", frozenset({CHANNEL}))
    for change in (
        {"guild_id": MAIN},
        {"user_id": CHANNEL},
        {"channel_id": None},
        {"channel_id": OTHER_VOICE},
    ):
        voice.update({"guild_id": GUILD_ID, "user_id": USER_ID, "channel_id": CHANNEL, **change})
        with pytest.raises(Failure) as error:
            api.require_connected(INSTANCE, member)
        assert error.value.status == 403 and error.value.reason == "voice"
    voice.update(channel_id=CHANNEL)
    api.require_connected(INSTANCE, member)
    voice.clear()
    reply = activity_handler.handler(event("join", GRANT), None)
    assert reply["statusCode"] == 403 and json.loads(reply["body"]) == {"reason": "voice"}
    # A different ordinary VC also works, only while the viewer is in that VC.
    another = "8" * 18
    types[another] = 2
    source["channel_id"] = another
    voice.update(user_id=USER_ID, channel_id=another)
    reply = activity_handler.handler(event("join", GRANT), None)
    assert reply["statusCode"] == 200
    current = Session(instanceId=INSTANCE, token=json.loads(reply["body"])["token"])
    broadcast.clock = lambda: START + 2 * RECHECK_MS
    voice.update(channel_id=CHANNEL)
    with pytest.raises(Failure) as denied:
        broadcast.sync(current)
    assert denied.value.status == 403 and denied.value.reason == "voice"
    assert broadcast.store.read(current.key) is None


def test_discord_rate_limit_forwards_only_wait_time(monkeypatch, broadcast):
    monkeypatch.setattr(activity_handler, "service", lambda: broadcast)
    broadcast.discord = discord({}, status=429)
    response = activity_handler.handler(event("join", GRANT), None)
    assert response["statusCode"] == 429 and response["body"] == "{}"
    assert response["headers"]["retry-after"] == "5"


def test_retired_rooms_and_controls_are_never_reused(broadcast, dynamodb_client, table_names):
    old_session = enter(broadcast, 0)
    key = {"PK": {"S": f"ACTIVITY#{digest(INSTANCE)}"}, "SK": {"S": "WATCH_PARTY#2"}}
    legacy = {
        **key,
        "etag": {"S": "legacy"},
        "room": {"S": "legacy"},
        "expiresAt": {"N": str((START + LEASE_MS) // 1000)},
    }
    dynamodb_client.put_item(TableName=table_names[0], Item=legacy)
    broadcast.store = DynamoSessions(dynamodb_client, table_names[0])
    with pytest.raises(Failure) as stale:
        broadcast.sync(old_session)
    assert stale.value.status == 401
    current = enter(broadcast, 1)
    broadcast.sync(current, leave=True)
    assert dynamodb_client.get_item(TableName=table_names[0], Key=key)["Item"] == legacy


def test_real_dynamo_lease_compare_and_swap(broadcast, dynamodb_client, table_names):
    store = DynamoSessions(dynamodb_client, table_names[0])
    broadcast.store = store
    first = enter(broadcast, 0)
    lease = store.read(first.key)
    assert lease and not store.save(first.key, lease)
    key = {"PK": {"S": f"ACTIVITY#{first.key}"}, "SK": {"S": "BROADCAST#1"}}
    item = dynamodb_client.get_item(TableName=table_names[0], Key=key)["Item"]
    assert item["expiresAt"] == {"N": str((START + LEASE_MS) // 1000)}
    assert json.loads(item["lease"]["S"]).keys() == {"member", "checked", "deadline"}
    for sensitive in (INSTANCE, first.token, "viewer0", "christmas"):
        assert sensitive not in json.dumps(item)
    barrier = Barrier(2, timeout=10)

    def renew(i):
        barrier.wait()
        updated = lease.model_copy(update={"checked": START + RECHECK_MS + i})
        return store.save(first.key, updated, previous=lease)

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(renew, range(2))) == [False, True]
    latest = store.read(first.key)
    assert latest and latest != lease
    broadcast.sync(first, leave=True)
    assert not store.save(first.key, latest, previous=latest)
    assert store.read(first.key) is None


def test_real_dynamo_simultaneous_join_and_leave(broadcast, dynamodb_client, table_names):
    store = DynamoSessions(dynamodb_client, table_names[0])
    broadcast.store = store
    broadcast.catalog = premiere(START_ISO)
    barrier = Barrier(6, timeout=10)

    def arrive(i):
        barrier.wait()
        return enter(broadcast, i)

    def leave(session):
        barrier.wait()
        return broadcast.sync(session, leave=True)

    with ThreadPoolExecutor(max_workers=6) as pool:
        sessions = list(pool.map(arrive, range(6)))
        assert len({s.key for s in sessions}) == 6
        assert all(broadcast.sync(s) == broadcast.catalog.snapshot(START) for s in sessions)
        assert list(pool.map(leave, sessions)) == [{}] * 6
    assert all(store.read(s.key) is None for s in sessions)
