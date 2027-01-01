"""No production credentials, end-user login or message endpoints."""

import json

import httpx
import pytest
from tools.register_discord_activity import ENTRY, TV, configure

from shittim_chest.adapters.discord.announcements import AnnouncementError

LOCAL = "/applications/11/guilds/22/commands"
GLOBAL = "/applications/11/commands"


@pytest.mark.parametrize("enabled", [False, True])
def test_only_registers_missing_tv_and_enabled_default_entry(enabled):
    local = [{"name": "shittim", "type": 1, "application_id": "11"}]
    launch = {"id": "33", "application_id": "11", "type": 4, "name": "Launch", "handler": 2}
    writes = []

    def discord(request):
        path = request.url.path
        if request.method == "GET":
            if path == "/applications/@me":
                return httpx.Response(
                    200,
                    json={
                        "id": "11",
                        "flags": 0,
                        "flags_new": str(1 << 17) if enabled else "0",
                        "interactions_endpoint_url": "https://example.invalid",
                    },
                )
            if path == GLOBAL:
                assert enabled
                return httpx.Response(200, json=[launch])
            assert path == LOCAL
            return httpx.Response(200, json=local)
        payload = json.loads(request.content)
        writes.append((request.method, path, payload))
        if path == GLOBAL + "/33":
            launch.update(payload)
        elif path == LOCAL:
            local.append({"application_id": "11", **payload})
        else:
            pytest.fail("unexpected Discord endpoint")
        return httpx.Response(200, json={})

    with httpx.Client(transport=httpx.MockTransport(discord), base_url="https://test") as client:
        assert configure(client, "11", "22", apply=False)["tv"] == "missing"
        assert not writes
        for _ in range(2):
            assert configure(client, "11", "22", apply=True) == {
                "tv": "ok",
                "entry": "ok" if enabled else "activities_disabled",
            }
        assert writes == ([("PATCH", GLOBAL + "/33", ENTRY)] if enabled else []) + [
            ("POST", LOCAL, TV)
        ]
        local[-1]["description"] = "custom"
        with pytest.raises(AnnouncementError, match="conflicting_tv"):
            configure(client, "11", "22", apply=True)
        assert len(writes) == 1 + int(enabled)


def test_unexpected_application_cannot_edit_or_register():
    def discord(request):
        assert request.method == "GET"
        assert request.url.path == "/applications/@me"
        return httpx.Response(200, json={"id": "44"})

    with (
        httpx.Client(transport=httpx.MockTransport(discord), base_url="https://test") as client,
        pytest.raises(AnnouncementError, match="unexpected_application"),
    ):
        configure(client, "11", "22", apply=True)
