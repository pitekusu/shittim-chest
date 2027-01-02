"""Isolated Activity Lambda. No Records cookies, bearer credentials or request logging."""

from __future__ import annotations

import base64
import json
import logging
import time
from functools import lru_cache
from typing import TYPE_CHECKING, Any

import boto3
import httpx2
from botocore.config import Config
from pydantic import ValidationError
from shittim_chest.adapters.tls import create_public_tls_context
from shittim_chest.application.discord import DiscordBotSlot
from shittim_chest.config import parse_discord_runtime_config

from shittim_records.activity import Broadcast, Failure, Join, Media, Session, Slice, load_catalog
from shittim_records.activity_adapters import DiscordAPI, DynamoSessions, RateLimit, read_media
from shittim_records.auth import RecordsOAuthConfig
from shittim_records.lambda_support import environment

if TYPE_CHECKING:
    from mypy_boto3_s3.client import S3Client


@lru_cache(maxsize=1)
def _s3() -> S3Client:
    return boto3.client(
        "s3", config=Config(connect_timeout=1, read_timeout=3, retries={"total_max_attempts": 1})
    )


def _now() -> int:
    return time.time_ns() // 1_000_000


@lru_cache(maxsize=1)
def service() -> Broadcast:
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
    return Broadcast(
        DynamoSessions(boto3.client("dynamodb", config=config), environment("SESSION_TABLE_NAME")),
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
        load_catalog(),
        _now,
    )


def _unique(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    data = dict(pairs)
    if len(data) != len(pairs):
        raise Failure(400)
    return data


def handle(event: dict[str, Any]) -> dict[str, object] | Slice:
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
    if route in ("POST /activity/api/token", "POST /activity/api/control"):
        # Retain the old routes only to reject cached clients without side effects.
        raise Failure(410)
    try:
        data = json.loads(body, object_pairs_hook=_unique)
        request: Join | Session
        if route == "POST /activity/api/join":
            request = Join.model_validate(data)
        elif route == "POST /activity/api/media":
            request = Media.model_validate(data)
        elif route in ("POST /activity/api/state", "POST /activity/api/leave"):
            request = Session.model_validate(data)
        else:
            raise Failure(404)
    except ValidationError, ValueError, RecursionError:
        raise Failure(400) from None
    broadcast = service()
    if isinstance(request, Join):
        return broadcast.join(request)
    if isinstance(request, Media):
        return broadcast.media(request)
    return broadcast.sync(request, leave=route == "POST /activity/api/leave")


def handler(event: dict[str, Any], _context: object) -> dict[str, Any]:
    retry = {}
    started = time.monotonic_ns()
    try:
        result = handle(event)
        if isinstance(result, Slice):
            data = read_media(_s3(), environment("MEDIA_BUCKET_NAME"), result)
            return {
                "statusCode": 200,
                "headers": {
                    "content-type": "video/mp4" if result.total else "text/vtt; charset=utf-8",
                    "cache-control": "private, no-store",
                    "x-content-type-options": "nosniff",
                },
                "isBase64Encoded": True,
                "body": base64.b64encode(data).decode("ascii"),
            }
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
