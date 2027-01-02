"""Use a fake clock and Discord transport with the real scheduler handler and DynamoDB."""

import json
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from threading import Barrier
from types import SimpleNamespace
from unittest.mock import Mock

import httpx
import pytest
from shittim_chest.adapters.dynamodb.codec import marshal_item, unmarshal_item
from shittim_chest.application.discord import (
    DiscordBotSlot,
    DiscordIdentityConfig,
    DiscordRuntimeConfig,
)
from shittim_chest.application.discord_http import tv_join_denial
from tests.activity_fixture import archive_only
from tests.test_dynamodb_integration import dynamodb_client as dynamodb_client
from tests.test_dynamodb_integration import table_names as table_names

from shittim_records import activity_announcements as notices
from shittim_records.activity import Catalog, Scheduled, load_catalog

SLOT = Scheduled(episodeId="show", version=1, scheduledAt=datetime(2027, 9, 12, 12, tzinfo=UTC))
START = SLOT.starts_at_ms
END = START + 299_999
OPEN_EVENT = START - 240_000
CLOSE_EVENT = END // 60_000 * 60_000 - 60_000


def event(at: int) -> dict[str, str]:
    return {
        "source": "aws.scheduler",
        "time": datetime.fromtimestamp(at / 1000, UTC).isoformat().replace("+00:00", "Z"),
    }


@pytest.fixture
def clock(monkeypatch):
    episode = (
        archive_only()
        .episodes[0]
        .model_copy(update={"episodeId": SLOT.episodeId, "version": 1, "durationMs": END - START})
    )
    catalog = Catalog(episodes=(episode,), archives=(), schedule=(SLOT,))
    state = SimpleNamespace(now=OPEN_EVENT, waits=[], episode=episode, start=START)

    def wait(seconds):
        state.waits.append(seconds)
        state.now += round(seconds * 1000)

    monkeypatch.setattr(notices, "load_catalog", lambda: catalog)
    monkeypatch.setattr(notices, "_now_ms", lambda: state.now)
    monkeypatch.setattr(notices, "sleep", wait)
    return state


@pytest.fixture
def api(monkeypatch, clock, dynamodb_client, table_names):
    table, _, _ = table_names
    runtime = DiscordRuntimeConfig(
        guild_id="1",
        allowed_channel_ids=frozenset({"2"}),
        farewell_channel_id="2",
        identities=tuple(
            DiscordIdentityConfig(slot, str(i)) for i, slot in enumerate(DiscordBotSlot, 11)
        ),
        schema_version="2",
    )
    bot = runtime.application_id_for(DiscordBotSlot.MODERATOR)
    state = SimpleNamespace(
        posts=[],
        rejections=[],
        patches=[],
        messages=[],
        bot=bot,
        channel_type=0,
        timeout=None,
    )

    def receipt():
        item = dynamodb_client.get_item(
            TableName=table,
            Key=marshal_item({"PK": "TV#ANNOUNCEMENTS", "SK": str(clock.start)}),
            ConsistentRead=True,
        ).get("Item", {})
        return unmarshal_item(item)

    state.receipt = receipt

    def respond(request: httpx.Request):
        path = request.url.path
        if path == "/oauth2/applications/@me":
            return httpx.Response(200, json={"id": bot})
        if path == "/users/@me":
            return httpx.Response(200, json={"id": state.bot, "username": "TV", "bot": True})
        if path == "/channels/2":
            return httpx.Response(
                200, json={"id": "2", "guild_id": "1", "name": "main", "type": state.channel_type}
            )
        if path == "/channels/2/messages":
            if request.method == "GET":
                return httpx.Response(200, json=state.messages)
            assert request.method == "POST" and receipt()["fingerprint"]
            payload = json.loads(request.content)
            state.posts.append((clock.now, payload))
            if state.rejections:
                return state.rejections.pop(0)
            state.messages.append(
                {
                    "type": 0,
                    "id": "7",
                    "channel_id": "2",
                    "author": {"id": bot, "bot": True},
                    "content": payload["content"],
                    "embeds": payload["embeds"],
                    "components": payload["components"],
                }
            )
        else:
            assert path == "/channels/2/messages/7"
            if request.method == "PATCH":
                payload = json.loads(request.content)
                state.patches.append((clock.now, payload))
                state.messages[0].update(payload)
        if request.method == state.timeout:
            raise httpx.ReadTimeout("synthetic detail must not be logged")
        return httpx.Response(200, json=state.messages[0])

    def client(_token):
        return httpx.Client(base_url="https://test.invalid", transport=httpx.MockTransport(respond))

    clients = {"dynamodb": dynamodb_client, "ssm": Mock()}
    monkeypatch.setattr(notices.boto3, "client", lambda service, **kw: clients[service])
    monkeypatch.setattr(notices, "load_discord_config", lambda *_: (runtime, "synthetic"))
    monkeypatch.setattr(notices, "create_discord_client", client)
    monkeypatch.setenv("SESSION_TABLE_NAME", table)
    monkeypatch.setenv("RECORDS_PUBLIC_HOSTNAME", "shittim.pitekusu.dev")
    monkeypatch.setenv("SHITTIM_RUNTIME_CONFIG_PARAMETER", "runtime")
    return state


def invoke(at=OPEN_EVENT, *, remaining_ms=90_000):
    context = SimpleNamespace(get_remaining_time_in_millis=lambda: remaining_ms)
    return notices.handler(event(at), context)["state"]


def test_shipping_timetable_agrees_with_player_button_and_end_edit(clock, api, monkeypatch):
    catalog = load_catalog()
    monkeypatch.setattr(notices, "load_catalog", lambda: catalog)
    for slot in catalog.schedule:
        episode = catalog.episode(slot)
        start = clock.start = slot.starts_at_ms
        end = start + slot.leadInMs + episode.durationMs
        clock.now = start - 240_000
        assert invoke(clock.now) == "posted_and_verified"
        [(sent, message)] = api.posts
        assert sent == start - 180_000
        assert message["components"][0]["components"][0]["custom_id"] == (
            f"shittim:tv:v2:join:{start}:{end}"
        )
        assert message["embeds"][0]["image"]["url"].endswith("/" + episode.posterObjectKey)
        assert episode.title in message["content"]
        assert "activity-media/" not in json.dumps(message)
        assert catalog.snapshot(start - 1)["live"] is None
        assert catalog.snapshot(end - 1)["live"] == {
            "startsAt": start + slot.leadInMs,
            "episode": episode.playback(),
        }

        clock.now = edit_event = end // 60_000 * 60_000 - 60_000
        assert invoke(edit_event, remaining_ms=180_000) == "closed"
        assert invoke(edit_event) == "already_closed"
        [(edited, update)] = api.patches
        assert edited == end and not update["components"] and "/tv" in update["content"]
        assert len(api.posts) == len(api.messages) == 1
        after = catalog.snapshot(end)
        assert after["live"] is None
        assert after["thanksUntil"] == end + 300_000
        archives = after["archives"]
        assert isinstance(archives, list) and archives[0] == episode.playback()
        api.posts.clear()
        api.patches.clear()
        api.messages.clear()


def test_full_broadcast_invite_matches_signed_button_window_and_is_retired(clock, api):
    clock.now += 41_502
    assert invoke() == "posted_and_verified"
    assert invoke() == "already_posted"
    [(sent_at, message)] = api.posts
    assert sent_at == START - 180_000
    assert message["allowed_mentions"] == {"parse": []}
    assert message["enforce_nonce"] and message["nonce"] == notices.announcement_nonce(
        f"tv-{START}"
    )
    assert clock.episode.title in message["content"]
    assert f"<t:{START // 1000}:F>" in message["content"]
    assert "通話は不要" in message["content"] and "途中から" in message["content"]
    assert message["embeds"][0]["image"]["url"] == (
        f"https://shittim.pitekusu.dev/{clock.episode.posterObjectKey}"
    )
    [row] = message["components"]
    [button] = row["components"]
    assert row["type"] == 1 and button == {
        "type": 2,
        "style": 1,
        "label": "参加",
        "custom_id": f"shittim:tv:v2:join:{START}:{END}",
    }
    for instant, expected in [(sent_at - 1, False), (sent_at, True), (END - 1, True), (END, False)]:
        denial = tv_join_denial(
            button["custom_id"], received_at=datetime.fromtimestamp(instant / 1000, UTC)
        )
        assert (denial is None) is expected
    assert api.receipt()["message_id"] == "7"
    assert api.receipt()["expiresAt"] == END // 1000 + 900

    clock.now = CLOSE_EVENT
    assert invoke(CLOSE_EVENT) == "closed"
    assert invoke(CLOSE_EVENT) == "already_closed"
    [(edited_at, edit)] = api.patches
    assert edited_at == END and clock.waits == [18.498, 119.999]
    assert edit["components"] == [] and edit["allowed_mentions"] == {"parse": []}
    assert "終了" in edit["content"] and "/tv" in edit["content"]
    assert len(api.posts) == 1 and "message_id" not in api.receipt()


@pytest.mark.parametrize(
    ("headers", "body", "seconds"),
    [
        ({}, {"retry_after": 1.2345}, 1.235),
        ({"Retry-After": "2"}, {}, 2),
        ({"Retry-After": "1"}, {"retry_after": 2.5}, 2.5),
        ({"Retry-After": "3"}, {"retry_after": 1.2}, 3),
    ],
)
def test_explicit_429_retries_once_with_same_nonce(clock, api, headers, body, seconds):
    clock.now = START - 180_000
    api.rejections.append(httpx.Response(429, headers=headers, json=body))
    assert invoke() == "posted_and_verified"
    [(before, first), (after, second)] = api.posts
    assert clock.waits == [seconds] and after - before == round(seconds * 1000)
    assert first == second and len(api.messages) == 1
    assert invoke() == "already_posted"


@pytest.mark.parametrize(
    ("status", "delay", "remaining_ms"),
    [(500, 0.1, 90_000), (429, None, 90_000), (429, 1, 90_000), (429, 0.1, 3000)],
)
def test_unknown_result_or_insufficient_time_cannot_retry(clock, api, status, delay, remaining_ms):
    clock.now = OPEN_EVENT + 119_000
    api.rejections.append(httpx.Response(status, json={"retry_after": delay}))
    with pytest.raises(RuntimeError, match="ACTIVITY_ANNOUNCEMENT_FAILED"):
        invoke(remaining_ms=remaining_ms)
    # A Lambda retry after the window may only search the previously reserved POST.
    clock.now = START + 1000
    with pytest.raises(RuntimeError, match="ACTIVITY_ANNOUNCEMENT_FAILED"):
        invoke()
    assert len(api.posts) == 1 and not api.messages and not clock.waits


def test_second_429_does_not_create_a_third_attempt(clock, api):
    clock.now = START - 180_000
    api.rejections.extend(httpx.Response(429, json={"retry_after": 0.5}) for _ in range(2))
    with pytest.raises(RuntimeError, match="ACTIVITY_ANNOUNCEMENT_FAILED"):
        invoke()
    assert len(api.posts) == 2 and not api.messages and clock.waits == [0.5]


def test_no_retry_after_time_jump_to_broadcast_start(clock, api, monkeypatch):
    clock.now = START - 180_000
    api.rejections.append(httpx.Response(429, json={"retry_after": 0.5}))
    monkeypatch.setattr(notices, "sleep", lambda _: setattr(clock, "now", START))
    with pytest.raises(RuntimeError, match="ACTIVITY_ANNOUNCEMENT_FAILED"):
        invoke()
    assert len(api.posts) == 1 and not api.messages


@pytest.mark.parametrize("missing", [False, True])
def test_ambiguous_send_only_recovers_by_verified_readback(clock, api, caplog, missing):
    api.timeout = "POST"
    with pytest.raises(RuntimeError, match="ACTIVITY_ANNOUNCEMENT_FAILED"):
        invoke()
    assert "synthetic detail" not in caplog.text
    assert "message_id" not in api.receipt()
    api.timeout = None
    clock.now = START + 1000
    if missing:
        api.messages.clear()
        with pytest.raises(RuntimeError, match="ACTIVITY_ANNOUNCEMENT_FAILED"):
            invoke()
    else:
        assert invoke() == "posted_and_verified"
        assert api.receipt()["message_id"] == "7"
    assert len(api.posts) == 1


def test_ambiguous_edit_recovers_without_second_patch(clock, api):
    assert invoke() == "posted_and_verified"
    api.timeout = "PATCH"
    clock.now = CLOSE_EVENT + 59_000
    with pytest.raises(RuntimeError, match="ACTIVITY_ANNOUNCEMENT_FAILED"):
        invoke(CLOSE_EVENT)
    clock.now = CLOSE_EVENT + 359_999
    assert invoke(CLOSE_EVENT) == "closed"
    assert len(api.patches) == len(api.posts) == 1


@pytest.mark.parametrize("wrong", ["author", "channel", "button", "image", "content"])
def test_only_exact_bot_message_can_be_edited(clock, api, wrong):
    assert invoke() == "posted_and_verified"
    original = api.messages[0]
    if wrong == "author":
        original["author"]["id"] = "9"
    elif wrong == "channel":
        original["channel_id"] = "9"
    elif wrong == "button":
        original["components"][0]["components"][0]["custom_id"] = "other"
    elif wrong == "image":
        original["embeds"][0]["image"]["url"] = "https://other.invalid/image"
    else:
        original["content"] = "different"
    clock.now = CLOSE_EVENT
    with pytest.raises(RuntimeError, match="ACTIVITY_ANNOUNCEMENT_FAILED"):
        invoke(CLOSE_EVENT)
    assert not api.patches


@pytest.mark.parametrize("wrong", ["bot", "channel_type", "host"])
def test_wrong_bot_or_channel_or_host_never_posts(api, wrong, monkeypatch):
    if wrong == "bot":
        api.bot = "99"
    elif wrong == "channel_type":
        api.channel_type = 5
    else:
        monkeypatch.setenv("RECORDS_PUBLIC_HOSTNAME", "other.invalid")
    with pytest.raises(RuntimeError, match="ACTIVITY_ANNOUNCEMENT_FAILED"):
        invoke()
    assert not api.posts and not api.receipt()


def test_close_event_cannot_create_missing_invitation(clock, api):
    clock.now = CLOSE_EVENT
    assert invoke(CLOSE_EVENT) == "not_posted"
    assert not api.posts and not api.patches


def test_late_scheduler_event_can_only_check_existing_receipt(clock, api, monkeypatch):
    credentials = Mock(side_effect=AssertionError)
    monkeypatch.setattr(notices, "load_discord_config", credentials)
    for offset in (120_000, 240_000):
        clock.now = OPEN_EVENT + offset
        assert invoke() == "not_posted"
    credentials.assert_not_called()
    assert not api.posts and not api.receipt()


def test_simultaneous_scheduler_invocations_reserve_only_one_post(clock, api, monkeypatch):
    # Force both handlers to observe an absent receipt before the conditional insert.
    clock.now = START - 180_000
    barrier = Barrier(2, timeout=5)
    monkeypatch.setattr(notices, "_wait_until", lambda _: barrier.wait())
    with ThreadPoolExecutor(2) as pool:
        outcomes = set(pool.map(invoke, [OPEN_EVENT] * 2))
    assert outcomes == {"in_progress", "posted_and_verified"}
    assert len(api.posts) == 1


def test_delayed_scheduler_invocation_does_not_wait_again(clock, api):
    clock.now = OPEN_EVENT + 119_000
    assert invoke() == "posted_and_verified"
    assert api.posts[0][0] == clock.now and not clock.waits


def test_clock_is_rechecked_after_sleep_and_before_reserving(clock, api, monkeypatch):
    monkeypatch.setattr(notices, "sleep", lambda _: setattr(clock, "now", START))
    assert invoke() == "not_posted"
    assert not api.posts and not api.receipt()


def test_unrelated_or_stale_events_do_not_fetch_credentials(clock, monkeypatch):
    aws = Mock(side_effect=AssertionError)
    monkeypatch.setattr(notices.boto3, "client", aws)
    for offset in (-1, 360_000):
        clock.now = OPEN_EVENT + offset
        assert invoke() == "not_due"
    clock.now = START
    assert invoke(START) == "not_due"
    clock.now = CLOSE_EVENT + 360_000
    assert invoke(CLOSE_EVENT) == "not_due"
    clock.now = OPEN_EVENT
    monkeypatch.setattr(notices, "load_catalog", archive_only)
    assert invoke() == "not_due"
    for fields in ({"source": "other"}, {"time": "2027-04-22T11:12"}, {"channel": "other"}):
        with pytest.raises(RuntimeError, match="ACTIVITY_ANNOUNCEMENT_FAILED"):
            notices.handler({**event(OPEN_EVENT), **fields}, None)
    aws.assert_not_called()
    assert not clock.waits
