"""WATCH_PARTY authorization, real timeline and write-fence contracts."""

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
from tests.activity_fixture import Participants, Rooms, event
from tests.test_auth_adapters import CLIENT_ID, GUILD_ID, USER_ID, oauth_config
from tests.test_dynamodb_integration import dynamodb_client as dynamodb_client
from tests.test_dynamodb_integration import table_names as table_names

from shittim_records import activity_handler
from shittim_records.activity import (
    LEASE_MS,
    MAX_SESSION_MS,
    RECHECK_MS,
    Control,
    Episode,
    Failure,
    Join,
    Presence,
    Session,
    WatchParty,
    digest,
    load_episode,
    participant,
)
from shittim_records.activity_adapters import DiscordAPI, DynamoRooms, VoiceCheck

CHANNEL = "4" * 18
MAIN = "5" * 18
OTHER_VOICE = "6" * 18
INSTANCE = "i-example"
GRANT = {"code": "offline", "verifier": "v" * 43, "instanceId": INSTANCE}
START = 1_800_000_000_000


@pytest.fixture
def party():
    return WatchParty(Rooms(), Participants(), load_episode(), lambda: START)


def enter(party: WatchParty, seat: int, room: str = INSTANCE) -> Session:
    result = party.join(Join(instanceId=room, code=f"viewer{seat}", verifier="v" * 43))
    return Session(instanceId=room, token=cast(str, result["token"]))


def test_program_only_accepts_published_versioned_media():
    episode = load_episode()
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


def test_host_timeline_late_join_reconnect_isolation_and_end(party):
    first = enter(party, 0)
    assert party.sync(first)["playbackState"] == "waiting"
    command = Control(**first.model_dump(), revision=1, action="play")
    assert party.sync(command)["anchorServerTime"] == START
    party.clock = lambda: START + 2000
    late = enter(party, 1)
    other = enter(party, 2, "other")
    assert party.sync(other)["viewerCount"] == 1
    assert party.sync(other)["playbackState"] == "waiting"
    assert party.sync(late)["anchorServerTime"] == START
    with pytest.raises(Failure) as denied:
        party.sync(Control(**late.model_dump(), revision=3, action="pause"))
    assert denied.value.status == 403
    with pytest.raises(Failure) as stale:
        party.sync(command)
    assert stale.value.status == 409
    paused = party.sync(Control(**first.model_dump(), revision=3, action="pause"))
    assert paused["anchorPosition"] == 2000
    new = enter(party, 0)
    assert party.sync(new)["hostSeat"] == party.sync(new)["seat"] == 1
    with pytest.raises(Failure):
        party.sync(first)
    party.clock = lambda: START + 3000
    party.sync(Control(**new.model_dump(), revision=5, action="seek", positionMs=245_500))
    party.clock = lambda: START + 4000
    assert party.sync(new)["playbackState"] == "paused"
    party.sync(Control(**new.model_dump(), revision=6, action="play"))
    party.clock = lambda: START + 5000
    assert party.sync(late)["playbackState"] == "ended"
    assert party.sync(late)["anchorPosition"] == 246_000
    assert (
        party.sync(Control(**new.model_dump(), revision=7, action="restart"))["anchorPosition"] == 0
    )


def test_lease_heartbeat_and_leave(party):
    first, second = enter(party, 0), enter(party, 1)
    for _ in range(50):
        assert party.sync(second)["viewerCount"] == 2
    assert party.store.writes == 2
    party.clock = lambda: START + RECHECK_MS
    party.sync(second)
    assert party.store.writes == 3
    party.clock = lambda: START + LEASE_MS
    with pytest.raises(Failure) as expired:
        party.sync(first)
    assert expired.value.status == 401
    assert party.sync(second)["hostSeat"] == 2
    party.sync(second, leave=True)
    assert not party.store.items
    assert party.sync(enter(party, 3))["revision"] == 1


def test_heartbeats_do_not_extend_the_session_deadline(party):
    first = enter(party, 0)
    now = START
    party.clock = lambda: now
    while now + RECHECK_MS < START + MAX_SESSION_MS:
        now += RECHECK_MS
        party.sync(first)
    now = START + MAX_SESSION_MS
    with pytest.raises(Failure) as expired:
        party.sync(first)
    assert expired.value.status == 401
    assert party.sync(enter(party, 1))["seat"] == 1


def test_host_cannot_revive_an_expired_lease_during_a_control(party, monkeypatch):
    first = enter(party, 0)
    connected = party.discord.connected

    def delayed_check(instance, member):
        party.clock = lambda: START + LEASE_MS
        return connected(instance, member)

    monkeypatch.setattr(party.discord, "connected", delayed_check)
    with pytest.raises(Failure) as expired:
        party.sync(Control(**first.model_dump(), revision=1, action="play"))
    assert expired.value.status == 401
    assert party.store.writes == 1


def test_revocation_and_immediate_handover(party):
    first, second, third = (enter(party, i) for i in range(3))
    party.discord.users.remove("viewer0")
    with pytest.raises(Failure) as revoked:
        party.sync(Control(**first.model_dump(), revision=3, action="play"))
    assert revoked.value.status == 403
    assert party.sync(second)["hostSeat"] == 2
    party.sync(second, leave=True)
    assert party.sync(third)["hostSeat"] == 3
    with pytest.raises(Failure):
        party.sync(second)
    with pytest.raises(Failure):
        party.sync(third.model_copy(update={"instanceId": "other"}))


def test_text_activity_stays_bound_to_one_call_until_empty(party):
    host, guest = enter(party, 0), enter(party, 1)
    party.discord.voices[participant(INSTANCE, "viewer2")] = OTHER_VOICE
    with pytest.raises(Failure) as denied:
        enter(party, 2)
    assert denied.value.status == 403
    assert denied.value.reason == "voice"
    assert party.sync(host)["viewerCount"] == 2

    # An Activity can stay visible in the same text chat after changing calls.
    party.discord.voices[participant(INSTANCE, "viewer0")] = OTHER_VOICE
    with pytest.raises(Failure) as moved:
        party.sync(Control(**host.model_dump(), revision=2, action="play"))
    assert moved.value.status == 403
    assert moved.value.reason == "voice"
    assert party.sync(guest)["hostSeat"] == 2
    assert party.sync(guest)["playbackState"] == "waiting"
    party.discord.voices[participant(INSTANCE, "viewer1")] = OTHER_VOICE
    party.clock = lambda: START + RECHECK_MS
    with pytest.raises(Failure) as disconnected:
        party.sync(guest)
    assert disconnected.value.status == 403
    assert disconnected.value.reason == "voice"
    assert not party.store.items
    new = enter(party, 2)
    assert party.sync(new)["hostSeat"] == 1
    assert OTHER_VOICE not in party.store.read(digest(INSTANCE))[1].model_dump_json()
    assert "voice_digest" not in party.sync(new)


def test_late_participant_snapshot_cannot_evict_new_or_rejoined_viewers(party, monkeypatch):
    old, second, gone = (enter(party, i) for i in range(3))
    party.clock = lambda: START + RECHECK_MS
    party.discord.users.difference_update({"viewer0", "viewer2", "viewer3"})
    connected = party.discord.connected
    joined = []

    def overlapping_join(instance, member):
        snapshot = connected(instance, member)
        monkeypatch.setattr(party.discord, "connected", connected)
        party.discord.users.update({"viewer0", "viewer3"})
        joined.extend((enter(party, 0), enter(party, 3)))
        return snapshot

    monkeypatch.setattr(party.discord, "connected", overlapping_join)
    state = party.sync(second)
    assert (state["hostSeat"], state["viewerCount"]) == (1, 3)
    assert [party.sync(s)["seat"] for s in joined] == [1, 4]
    for session in (old, gone):
        with pytest.raises(Failure):
            party.sync(session)


@pytest.mark.parametrize("rejoin", [False, True])
def test_revocation_follows_the_original_seat_during_a_race(party, monkeypatch, rejoin):
    host, second = enter(party, 0), enter(party, 1)
    connected = party.discord.connected
    joined = []

    def revoke_during_join(*_):
        monkeypatch.setattr(party.discord, "connected", connected)
        joined.append(enter(party, 0 if rejoin else 2))
        raise Failure(403)

    monkeypatch.setattr(party.discord, "connected", revoke_during_join)
    with pytest.raises(Failure) as denied:
        party.sync(Control(**host.model_dump(), revision=2, action="play"))
    assert denied.value.status == 403
    assert party.sync(second)["hostSeat"] == (1 if rejoin else 2)
    assert party.sync(joined[0])["viewerCount"] == 2


def test_control_removing_a_departed_guest_is_one_conditional_update(party):
    host = enter(party, 0)
    enter(party, 1)
    party.discord.users.remove("viewer1")
    result = party.sync(Control(**host.model_dump(), revision=2, action="play"))
    assert result["playbackState"] == "playing"
    assert (result["revision"], result["viewerCount"]) == (3, 1)
    assert party.store.writes == 3


def test_rate_limit_and_invalid_seek(party):
    first = enter(party, 0)
    with pytest.raises(Failure) as bad:
        party.sync(Control(**first.model_dump(), action="seek", revision=1, positionMs=246_001))
    assert bad.value.status == 400
    party.sync(Control(**first.model_dump(), revision=1, action="play"))
    with pytest.raises(Failure) as limited:
        party.sync(Control(**first.model_dump(), revision=2, action="pause"))
    assert limited.value.status == 429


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
            Key={"PK": {"S": f"ACTIVITY#{digest(INSTANCE)}"}, "SK": {"S": "WATCH_PARTY#2"}},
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


def test_no_records_credential_or_claimed_identity(monkeypatch, party):
    monkeypatch.setattr(activity_handler, "service", lambda: party)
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
        ("control", {"revision": True, "action": "seek"}),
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
    assert party.store.writes == 0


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
    monkeypatch, party, caplog, error, category
):
    party.discord = discord({"error": error, "error_description": "sensitive"}, status=400)
    monkeypatch.setattr(activity_handler, "service", lambda: party)
    response = activity_handler.handler(event("join", GRANT), None)
    assert response["statusCode"] == 403
    assert json.loads(response["body"]) == {"reason": "auth"}
    assert f"activity_oauth_denied cause={category} status=400" in caplog.text
    for value in ("offline", "v" * 43, "untrusted", "sensitive", CLIENT_ID):
        assert value not in caplog.text


def test_join_requires_identify_before_accessing_the_room(monkeypatch, party, caplog):
    party.discord = discord(
        {"token_type": "bearer", "scope": "identify", "access_token": "local"},
        authorization={
            "application": {"id": CLIENT_ID},
            "user": {"id": USER_ID},
            "scopes": ["other-scope"],
        },
    )
    monkeypatch.setattr(activity_handler, "service", lambda: party)
    response = activity_handler.handler(event("join", GRANT), None)
    assert response["statusCode"] == 403
    assert json.loads(response["body"]) == {"reason": "auth"}
    assert response["headers"]["cache-control"] == "private, no-store"
    assert party.store.writes == 0
    assert "activity_oauth_denied cause=identify_missing" in caplog.text
    for value in ("local", "other-scope", CLIENT_ID, USER_ID, GRANT["code"], GRANT["verifier"]):
        assert value not in caplog.text


def test_verify_origin_and_actual_participant(monkeypatch):
    location = {"guild_id": GUILD_ID, "channel_id": CHANNEL, "kind": "gc"}
    instance = {
        "application_id": CLIENT_ID,
        "instance_id": INSTANCE,
        "location": location,
        "users": [USER_ID],
    }
    member = participant(INSTANCE, USER_ID)
    monkeypatch.setattr(DiscordAPI, "voice_channel", lambda *_: CHANNEL)
    monkeypatch.setattr(DiscordAPI, "enabled", lambda _: True)
    assert discord(instance).connected(INSTANCE, member) == Presence.in_voice(
        INSTANCE, CHANNEL, frozenset({member})
    )
    for mismatch in [
        {"application_id": CHANNEL},
        {"instance_id": "different"},
        {"users": [CHANNEL]},
        {"location": {**location, "guild_id": USER_ID}},
        {"location": {"channel_id": CHANNEL, "kind": "pc"}},
    ]:
        with pytest.raises(Failure) as denied:
            discord({**instance, **mismatch}).connected(INSTANCE, member)
        assert denied.value.status == 403
    monkeypatch.setattr(DiscordAPI, "voice_channel", lambda *_: None)
    with pytest.raises(Failure):
        discord(instance).connected(INSTANCE, member)


def test_disabling_activities_blocks_membership_before_reading_an_instance():
    api = discord({"id": CLIENT_ID, "flags_new": "0"})
    with pytest.raises(Failure) as denied:
        api.connected(INSTANCE, participant(INSTANCE, USER_ID))
    assert denied.value.status == 403


def test_main_chat_and_voice_launch_use_independent_discord_evidence(monkeypatch, party, caplog):
    voice = {"guild_id": GUILD_ID, "user_id": USER_ID, "channel_id": CHANNEL}
    source = {"kind": "gc", "guild_id": GUILD_ID, "channel_id": MAIN}
    types = {MAIN: 0, CHANNEL: 2, OTHER_VOICE: 13}
    lookups = []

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
        lookups.append(channel)
        return httpx2.Response(
            200, json={"id": channel, "guild_id": GUILD_ID, "type": types[channel]}
        )

    api = DiscordAPI(
        httpx2.Client(transport=httpx2.MockTransport(respond)),
        oauth_config(),
        "local",
        text_channels=frozenset({MAIN}),
    )
    party.discord = api
    monkeypatch.setattr(activity_handler, "service", lambda: party)
    check = VoiceCheck(application=CLIENT_ID, guild=GUILD_ID, user=USER_ID, channel=MAIN)
    direct = {"voice": check.model_dump()}
    member = participant(INSTANCE, USER_ID)
    verified = Presence.in_voice(INSTANCE, CHANNEL, frozenset({member}))
    assert activity_handler.handler(direct, None) == {"status": "ready"}
    assert api.connected(INSTANCE, member) == verified
    assert api.voice_channel(check.model_copy(update={"channel": CHANNEL})) == CHANNEL
    assert sorted(lookups) == sorted([CHANNEL, MAIN])
    for bad_origin in (USER_ID, OTHER_VOICE):
        source["channel_id"] = bad_origin
        with pytest.raises(Failure) as error:
            api.connected(INSTANCE, member)
        assert error.value.status == 403
    source["channel_id"] = CHANNEL
    assert api.connected(INSTANCE, member) == verified
    source["channel_id"] = MAIN
    for change in (
        {"guild_id": MAIN},
        {"user_id": CHANNEL},
        {"channel_id": None},
        {"channel_id": OTHER_VOICE},
    ):
        previous = voice.copy()
        voice.update(change)
        assert activity_handler.handler(direct, None) == {"status": "wrong_voice"}
        with pytest.raises(Failure) as error:
            api.connected(INSTANCE, member)
        assert error.value.status == 403
        voice.update(previous)
    reply = activity_handler.handler(event("join", GRANT), None)
    assert reply["statusCode"] == 200
    assert reply["headers"]["cache-control"] == "private, no-store"
    assert len(json.loads(reply["body"])["token"]) == 43
    assert party.store.writes == 1
    stored = party.store.read(digest(INSTANCE))[1].model_dump_json()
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
    voice.clear()
    reply = activity_handler.handler(event("join", GRANT), None)
    assert reply["statusCode"] == 403 and json.loads(reply["body"]) == {"reason": "voice"}
    assert party.store.writes == 1
    # A new call can be in any ordinary guild VC, including a previously unseen one.
    another = "8" * 18
    types[another] = 2
    voice.update(user_id=USER_ID, channel_id=another)
    assert api.connected(INSTANCE, member) == Presence.in_voice(
        INSTANCE, another, frozenset({member})
    )
    # A stale allowlist must not let a voice channel stand in for a text channel.
    monkeypatch.setattr(api, "_text_channels", frozenset({CHANNEL}))
    voice["channel_id"] = OTHER_VOICE
    assert api.voice_channel(check.model_copy(update={"channel": CHANNEL})) is None


def test_voice_internal_only(monkeypatch, party):
    check = VoiceCheck(application=CLIENT_ID, guild=GUILD_ID, user=USER_ID, channel=CHANNEL)
    payload = {"channel_id": CHANNEL, "user_id": USER_ID, "id": CLIENT_ID}
    api = discord({**payload, "flags_new": str(1 << 17)})
    monkeypatch.setattr(DiscordAPI, "_channel_type", lambda *_: 2)
    assert api.voice_channel(check) == CHANNEL
    assert api.voice_channel(check.model_copy(update={"channel": GUILD_ID})) is None
    monkeypatch.setattr(activity_handler, "service", lambda: party)
    party.discord = api
    direct = {"voice": check.model_dump()}
    assert activity_handler.handler(direct, None) == {"status": "ready"}
    party.discord = discord({**payload, "flags": 0})
    assert activity_handler.handler(direct, None) == {"status": "disabled"}
    party.discord = discord({}, status=404)
    assert activity_handler.handler(direct, None) == {"status": "wrong_voice"}
    party.discord = discord({}, status=403)
    assert activity_handler.handler(direct, None) == {"status": "unavailable"}
    assert "status" not in activity_handler.handler(
        event("state", {"voice": check.model_dump()}), None
    )


def test_discord_rate_limit_forwards_only_wait_time(monkeypatch, party):
    monkeypatch.setattr(activity_handler, "service", lambda: party)
    party.discord = discord({}, status=429)
    response = activity_handler.handler(event("join", GRANT), None)
    assert response["statusCode"] == 429 and response["body"] == "{}"
    assert response["headers"]["retry-after"] == "5"


def test_room_without_voice_binding_is_isolated_until_ttl(party, dynamodb_client, table_names):
    old_session = enter(party, 0)
    _, old = party.store.read(digest(INSTANCE))
    assert old
    key = {"PK": {"S": f"ACTIVITY#{digest(INSTANCE)}"}, "SK": {"S": "WATCH_PARTY"}}
    legacy = {
        **key,
        "etag": {"S": "legacy"},
        "room": {"S": old.model_dump_json(exclude={"voice_digest"})},
        "expiresAt": {"N": str((START + LEASE_MS) // 1000)},
    }
    dynamodb_client.put_item(TableName=table_names[0], Item=legacy)
    party.store = DynamoRooms(dynamodb_client, table_names[0])
    with pytest.raises(Failure) as stale:
        party.sync(old_session)
    assert stale.value.status == 401
    current = enter(party, 1)
    state = party.sync(current)
    assert state["viewerCount"] == 1 and state["seat"] == state["hostSeat"] == 1
    party.sync(current, leave=True)
    assert dynamodb_client.get_item(TableName=table_names[0], Key=key)["Item"] == legacy


def test_real_dynamo_compare_and_swap(dynamodb_client, table_names):
    store = DynamoRooms(dynamodb_client, table_names[0])
    party = WatchParty(store, Participants(), load_episode(), lambda: START)
    first = enter(party, 0)
    tag, room = store.read(digest(INSTANCE))
    assert tag and room
    assert INSTANCE not in room.model_dump_json()
    assert first.token not in room.model_dump_json()
    assert json.loads(room.model_dump_json())["viewers"][0]["seat"] == 1
    cmd = Control(**first.model_dump(), revision=1, action="play")

    def race(_):
        try:
            party.sync(cmd)
            return 200
        except Failure as err:
            return err.status

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(race, range(2))) == [200, 409]
    assert not store.replace(digest(INSTANCE), tag, None)
    party.sync(first, leave=True)
    assert store.read(digest(INSTANCE)) == (None, None)


def test_real_dynamo_simultaneous_join_and_leave(dynamodb_client, table_names):
    store = DynamoRooms(dynamodb_client, table_names[0])
    party = WatchParty(store, Participants(), load_episode(), lambda: START)
    barrier = Barrier(6, timeout=10)

    def arrive(i):
        barrier.wait()
        return enter(party, i)

    def leave(session):
        barrier.wait()
        return party.sync(session, leave=True)

    with ThreadPoolExecutor(max_workers=6) as pool:
        sessions = list(pool.map(arrive, range(6)))
        states = [party.sync(s) for s in sessions]
        assert {s["seat"] for s in states} == {1, 2, 3, 4, 5, 6}
        assert all((s["hostSeat"], s["viewerCount"]) == (1, 6) for s in states)
        assert list(pool.map(leave, sessions)) == [{}] * 6
    assert store.read(digest(INSTANCE)) == (None, None)


def test_real_dynamo_first_join_from_distinct_calls(dynamodb_client, table_names):
    store = DynamoRooms(dynamodb_client, table_names[0])
    discord = Participants()
    discord.voices[participant(INSTANCE, "viewer1")] = OTHER_VOICE
    party = WatchParty(store, discord, load_episode(), lambda: START)
    barrier = Barrier(2, timeout=10)

    def arrive(index):
        barrier.wait()
        try:
            return enter(party, index)
        except Failure as error:
            assert error.status == 403
            return None

    with ThreadPoolExecutor(max_workers=2) as pool:
        sessions = [s for s in pool.map(arrive, [0, 1]) if s is not None]
    assert len(sessions) == 1
    assert party.sync(sessions[0])["viewerCount"] == 1
