# SPDX-License-Identifier: MIT
"""Check the production /tv and Discord-created Entry Point. Write only with --apply."""

from __future__ import annotations

import argparse
import json
import logging
import os
from collections.abc import Sequence

import httpx

from shittim_chest.adapters.discord.announcements import (
    AnnouncementError,
    create_discord_client,
    request_json,
    require_object,
    require_snowflake,
)
from shittim_chest.adapters.discord.status import DISCORD_STATUS_USER_AGENT
from shittim_chest.application.discord import DiscordBotSlot
from shittim_chest.application.discord_http import (
    SHITTIM_COMMAND_NAME,
    TV_COMMAND_DESCRIPTION,
    TV_COMMAND_NAME,
)
from tools.announce_discord import (
    EXPECTED_ACCOUNT_ENV,
    create_production_session,
    load_runtime_config,
)

TV = {"name": TV_COMMAND_NAME, "description": TV_COMMAND_DESCRIPTION, "type": 1}
# APP_HANDLER prevents Discord's automatic launch message. Guild installs and contexts only.
ENTRY = {"handler": 1, "integration_types": [0], "contexts": [0]}


def _commands(client: httpx.Client, path: str, app: str) -> list[dict[str, object]]:
    response = request_json(client, "GET", path)
    if not isinstance(response, list):
        raise AnnouncementError("invalid_command_list")
    commands = [require_object(item) for item in response]
    if any(item.get("application_id") != app for item in commands):
        raise AnnouncementError("unexpected_command_owner")
    return commands


def configure(client: httpx.Client, app: str, guild: str, *, apply: bool) -> dict[str, str]:
    current = require_object(request_json(client, "GET", "/applications/@me"))
    if current.get("id") != app or not current.get("interactions_endpoint_url"):
        raise AnnouncementError("unexpected_application")
    flags = str(current.get("flags_new", current.get("flags")))
    # Discord sends flags_new as a decimal string and legacy flags as an integer.
    if not flags.isascii() or not flags.isdecimal():
        raise AnnouncementError("missing_application_flags")
    enabled = bool(int(flags) & (1 << 17))
    base = f"/applications/{require_snowflake(app)}"
    local = f"{base}/guilds/{require_snowflake(guild)}/commands"
    commands = _commands(client, local, app)
    if not any(c.get("name") == SHITTIM_COMMAND_NAME and c.get("type") == 1 for c in commands):
        raise AnnouncementError("missing_shittim_command")
    tv = [c for c in commands if c.get("name") == TV_COMMAND_NAME]
    if tv and (len(tv) != 1 or not TV.items() <= tv[0].items() or tv[0].get("options")):
        raise AnnouncementError("conflicting_tv_command")
    result = {"tv": "ok" if tv else "missing", "entry": "activities_disabled"}
    entry_path = None
    if enabled:
        entries = [c for c in _commands(client, f"{base}/commands", app) if c.get("type") == 4]
        if len(entries) != 1 or entries[0].get("name") not in ("Launch", "launch"):
            raise AnnouncementError("expected_default_entry_point")
        if ENTRY.items() <= entries[0].items():
            result["entry"] = "ok"
        else:
            entry_path = f"{base}/commands/{require_snowflake(entries[0].get('id'))}"
            result["entry"] = "update_required"

    if not apply or (tv and not entry_path):
        return result
    # Never bulk overwrite commands or retry an ambiguous write. Reread before any next run.
    if entry_path:
        response = client.patch(entry_path, json=ENTRY)
        if response.status_code != 200:
            raise AnnouncementError(f"entry_http_{response.status_code}")
    if not tv:
        response = client.post(local, json=TV)
        if response.status_code not in (200, 201):
            raise AnnouncementError(f"tv_http_{response.status_code}")
    observed = configure(client, app, guild, apply=False)
    if observed != {"tv": "ok", "entry": "ok" if enabled else "activities_disabled"}:
        raise AnnouncementError("command_readback_mismatch")
    return observed


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args(argv)
    previous = logging.root.manager.disable
    logging.disable(logging.CRITICAL)
    try:
        session = create_production_session(os.environ.get(EXPECTED_ACCOUNT_ENV))
        runtime, token = load_runtime_config(session)
        with create_discord_client(token) as client:
            client.headers["User-Agent"] = DISCORD_STATUS_USER_AGENT
            result = configure(
                client,
                runtime.application_id_for(DiscordBotSlot.MODERATOR),
                runtime.guild_id,
                apply=args.apply,
            )
        print(json.dumps(result))
        return 0
    except AnnouncementError as error:
        print(error.category)
    except Exception:
        print("command_check_failed")
    finally:
        logging.disable(previous)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
