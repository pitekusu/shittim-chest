"""Isolated Activity Lambda. No Records cookies, bearer credentials or request logging."""

from __future__ import annotations

import json
import logging
import time
from functools import lru_cache
from typing import Any

import boto3
import httpx2
from botocore.config import Config
from pydantic import ValidationError
from shittim_chest.adapters.tls import create_public_tls_context
from shittim_chest.application.discord import DiscordBotSlot
from shittim_chest.application.discord_http import ActivityStatus
from shittim_chest.config import parse_discord_runtime_config

from shittim_records.activity import (
    Control,
    Exchange,
    Failure,
    Join,
    Session,
    WatchParty,
    load_episode,
)
from shittim_records.activity_adapters import DiscordAPI, DynamoRooms, RateLimit, VoiceCheck
from shittim_records.auth import RecordsOAuthConfig
from shittim_records.lambda_support import environment


def _now() -> int:
    return time.time_ns() // 1_000_000


@lru_cache(maxsize=1)
def service() -> WatchParty:
    for name in ("httpx2", "httpcore", "authlib"):
        logging.getLogger(name).setLevel(logging.WARNING)
    config = Config(connect_timeout=1, read_timeout=2, retries={"total_max_attempts": 1})
    names = [
        environment(name)
        for name in (
            "OAUTH_CONFIG_PARAMETER_NAME",
            "MODERATOR_TOKEN_PARAMETER_NAME",
            "RUNTIME_CONFIG_PARAMETER_NAME",
        )
    ]
    response = boto3.client("ssm", config=config).get_parameters(Names=names, WithDecryption=True)
    values = {p["Name"]: p["Value"] for p in response["Parameters"]}
    if not all(values.get(name) for name in names):
        raise Failure(503)
    oauth_name, moderator_name, runtime_name = names
    oauth = RecordsOAuthConfig.model_validate_json(values[oauth_name])
    runtime, version = parse_discord_runtime_config(values[runtime_name])
    if (
        not runtime_name.endswith(f"/{version}")
        or oauth.guild_id != runtime.guild_id
        or oauth.client_id != runtime.application_id_for(DiscordBotSlot.MODERATOR)
    ):
        raise Failure(503)
    return WatchParty(
        DynamoRooms(boto3.client("dynamodb", config=config), environment("SESSION_TABLE_NAME")),
        DiscordAPI(
            httpx2.Client(
                headers={
                    "User-Agent": "DiscordBot (https://github.com/pitekusu/shittim-chest, 1.0.0)"
                },
                timeout=2,
                follow_redirects=False,
                trust_env=False,
                verify=create_public_tls_context(),
            ),
            oauth,
            values[moderator_name],
            text_channels=runtime.allowed_channel_ids,
        ),
        load_episode(),
        _now,
    )


def _unique(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    data = dict(pairs)
    if len(data) != len(pairs):
        raise Failure(400)
    return data


def handle(event: dict[str, Any]) -> dict[str, object]:
    route = event.get("routeKey")
    body = event.get("body")
    if (
        event.get("version") != "2.0"
        or event.get("rawQueryString", "")
        or event.get("isBase64Encoded")
        or not isinstance(body, str)
        or len(body) > 2048
        or event.get("headers", {}).get("content-type", "").split(";")[0] != "application/json"
    ):
        raise Failure(400)
    try:
        data = json.loads(body, object_pairs_hook=_unique)
        request: Exchange | Join | Session
        if route == "POST /activity/api/token":
            request = Exchange.model_validate(data)
        elif route == "POST /activity/api/join":
            request = Join.model_validate(data)
        elif route == "POST /activity/api/control":
            request = Control.model_validate(data)
        elif route in ("POST /activity/api/state", "POST /activity/api/leave"):
            request = Session.model_validate(data)
        else:
            raise Failure(404)
    except ValidationError, ValueError, RecursionError:
        raise Failure(400) from None
    party = service()
    if isinstance(request, Exchange):
        return {"accessToken": party.discord.exchange(request)}
    if isinstance(request, Join):
        return party.join(request)
    return party.sync(request, leave=route == "POST /activity/api/leave")


def handler(event: dict[str, Any], _context: object) -> dict[str, Any]:
    # Keep the previous ingress's private voice check during a Records-first rollout
    # and rollback. API Gateway always wraps input. The new ingress has no Invoke grant.
    if set(event) == {"voice"}:
        try:
            check = VoiceCheck.model_validate(event["voice"])
            discord = service().discord
            if not isinstance(discord, DiscordAPI) or discord.voice_channel(check) is None:
                return {"status": ActivityStatus.WRONG_VOICE}
            return {
                "status": ActivityStatus.READY if discord.enabled() else ActivityStatus.DISABLED
            }
        except Failure as error:
            return {
                "status": ActivityStatus.WRONG_VOICE
                if error.status == 403
                else ActivityStatus.UNAVAILABLE
            }
        except Exception:
            return {"status": ActivityStatus.UNAVAILABLE}
    retry = {}
    started = time.monotonic_ns()
    try:
        result = handle(event)
        result["processingMs"] = (time.monotonic_ns() - started) // 1_000_000
        status = 200
    except Failure as error:
        status, result = error.status, {}
        if error.reason is not None:
            result["reason"] = error.reason
        if isinstance(error, RateLimit):
            retry["retry-after"] = str(error.seconds)
    except Exception as error:
        logging.getLogger(__name__).warning("activity_unavailable %s", type(error).__name__)
        status, result = 503, {}
    return {
        "statusCode": status,
        "headers": {
            **retry,
            "content-type": "application/json",
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
        },
        "body": json.dumps(result, separators=(",", ":")),
    }
