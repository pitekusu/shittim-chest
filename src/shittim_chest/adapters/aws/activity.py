"""Delegate voice checks to the Activity alias. Ingress has no Bot credential."""

from __future__ import annotations

import asyncio
import json
from typing import TYPE_CHECKING

from shittim_chest.application.discord import DiscordBotSlot, DiscordRuntimeConfig
from shittim_chest.application.discord_http import ActivityLaunch, ActivityStatus

if TYPE_CHECKING:
    from mypy_boto3_lambda.client import LambdaClient

ACTIVITY_ALIAS = "shittim-chest-production-records-activity:live"


class ActivityVoiceCheck:
    def __init__(self, config: DiscordRuntimeConfig, client: LambdaClient) -> None:
        self._config = config
        self._client = client

    async def __call__(self, launch: ActivityLaunch) -> ActivityStatus:
        if (
            launch.guild_id != self._config.guild_id
            or launch.application_id != self._config.application_id_for(DiscordBotSlot.MODERATOR)
            or launch.channel_type != 2
        ):
            return ActivityStatus.WRONG_VOICE
        try:
            return await asyncio.to_thread(self._check, launch)
        except Exception:
            return ActivityStatus.UNAVAILABLE

    def _check(self, launch: ActivityLaunch) -> ActivityStatus:
        payload = {
            "voice": {
                "guild": launch.guild_id,
                "channel": launch.channel_id,
                "application": launch.application_id,
                "user": launch.requester_id,
            }
        }
        response = self._client.invoke(
            FunctionName=ACTIVITY_ALIAS,
            InvocationType="RequestResponse",
            Payload=json.dumps(payload).encode(),
        )
        if response.get("StatusCode") != 200 or response.get("FunctionError"):
            return ActivityStatus.UNAVAILABLE
        return ActivityStatus(json.loads(response["Payload"].read(256))["status"])
