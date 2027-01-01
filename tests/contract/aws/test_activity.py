"""The signed command delegates only the four identifiers needed to check the channel."""

import json
from dataclasses import replace
from io import BytesIO
from unittest.mock import Mock

import pytest

from shittim_chest.adapters.aws.activity import ACTIVITY_ALIAS, ActivityVoiceCheck
from shittim_chest.application.discord import (
    DISCORD_BOT_SLOTS,
    DiscordIdentityConfig,
    DiscordRuntimeConfig,
)
from shittim_chest.application.discord_http import ActivityLaunch, ActivityStatus


@pytest.mark.asyncio
async def test_launch_is_bound_to_moderator_guild_and_voice_without_any_bot_token() -> None:
    config = DiscordRuntimeConfig(
        guild_id="101",
        allowed_channel_ids=frozenset({"102"}),
        farewell_channel_id="102",
        identities=tuple(
            DiscordIdentityConfig(slot=slot, application_id=str(number))
            for number, slot in enumerate(DISCORD_BOT_SLOTS, start=201)
        ),
        schema_version="2",
    )
    client = Mock()
    check = ActivityVoiceCheck(config, client)
    command = ActivityLaunch("201", "101", "106", "105", 2)
    for denied in (
        replace(command, application_id="202"),
        replace(command, guild_id="201"),
        replace(command, channel_type=0),
        replace(command, guild_id="201", channel_type=0, channel_id="102"),
        replace(command, channel_type=1, channel_id="102"),
        replace(command, channel_type=5, channel_id="102"),
        replace(command, channel_type=11, channel_id="102"),
        replace(command, channel_type=13, channel_id="102"),
        replace(command, channel_type=None),
    ):
        assert await check(denied) is ActivityStatus.WRONG_VOICE
    client.invoke.assert_not_called()
    for source in (command, replace(command, channel_type=0, channel_id="102")):
        client.invoke.return_value = {"StatusCode": 200, "Payload": BytesIO(b'{"status":"ready"}')}
        assert await check(source) is ActivityStatus.READY
        request = client.invoke.call_args.kwargs
        assert request["InvocationType"] == "RequestResponse"
        assert request["FunctionName"] == ACTIVITY_ALIAS
        assert json.loads(request["Payload"]) == {
            "voice": {
                "guild": "101",
                "application": "201",
                "channel": source.channel_id,
                "user": "105",
            }
        }
    for failed in (
        {"FunctionError": "Unhandled", "StatusCode": 200},
        {"StatusCode": 200, "Payload": BytesIO(b'{"status":"yes"}')},
        {"StatusCode": 503},
    ):
        client.invoke.return_value = failed
        assert await check(command) is ActivityStatus.UNAVAILABLE
    client.invoke.side_effect = TimeoutError
    assert await check(command) is ActivityStatus.UNAVAILABLE
