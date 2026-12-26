"""Use real conditional writes and simulated Costs, Lambda invocation and Discord."""

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from unittest.mock import Mock

import httpx
import pytest
from shittim_chest.adapters.discord.announcements import AnnouncementTarget
from shittim_chest.adapters.dynamodb.codec import marshal_item, unmarshal_item
from shittim_chest.adapters.dynamodb.ingress import spend_limit_key
from shittim_chest.application.openai_spend import recharge_notice
from tests.discord_upload import uploaded_announcement
from tests.test_dynamodb_integration import dynamodb_client as dynamodb_client
from tests.test_dynamodb_integration import table_names as table_names

from shittim_records import lambda_handlers, spend_notice

NOW = datetime(2026, 12, 17, 23, 55, tzinfo=UTC)
RENEWAL = datetime(2026, 12, 26, tzinfo=UTC)


@pytest.fixture
def services(monkeypatch, dynamodb_client, table_names):
    _, core, statistics = table_names
    source, worker = Mock(), Mock()
    worker.invoke.return_value = {"StatusCode": 202}
    clients = {"dynamodb": dynamodb_client, "lambda": worker, "ssm": Mock()}
    monkeypatch.setenv("SOURCE_TABLE_NAME", core)
    monkeypatch.setenv("STATISTICS_TABLE_NAME", statistics)
    monkeypatch.setenv("SPEND_NOTICE_FUNCTION_NAME", "publisher")
    monkeypatch.setenv("SHITTIM_RUNTIME_CONFIG_PARAMETER", "runtime")
    monkeypatch.setattr(spend_notice.boto3, "client", lambda name, **kwargs: clients[name])
    monkeypatch.setattr(lambda_handlers, "_openai_cost_source", lambda: source)

    class Clock(datetime):
        at = NOW

        @classmethod
        def now(cls, tz=None):
            assert tz is UTC
            return cls.at

    monkeypatch.setattr(spend_notice, "datetime", Clock)
    monkeypatch.setattr(lambda_handlers, "datetime", Clock)
    config = Mock(return_value=(object(), "synthetic"))
    resolve = Mock(return_value=AnnouncementTarget("1", "2", "tic-disorders", "3", "Bot"))
    monkeypatch.setattr(spend_notice, "load_discord_config", config)
    monkeypatch.setattr(spend_notice, "resolve_target_channel", resolve)
    messages = []

    def respond(request):
        assert request.url.path.startswith("/channels/2/messages")
        if request.method == "POST":
            body = uploaded_announcement(request)
            assert body["allowed_mentions"] == {"parse": []} and body["enforce_nonce"] is True
            message = {
                **body,
                "id": str(len(messages) + 4),
                "channel_id": "2",
                "author": {"id": "3"},
                "embeds": [],
            }
            messages.append(message)
            if source.timeout is True:
                raise httpx.ReadTimeout("private-timeout-details")
            return httpx.Response(200, json=message)
        if request.url.path.endswith("/messages"):
            return httpx.Response(200, json=messages)
        return httpx.Response(200, json=messages[-1])

    def discord(_token):
        return httpx.Client(transport=httpx.MockTransport(respond), base_url="https://discord.com")

    monkeypatch.setattr(spend_notice, "create_discord_client", discord)
    return Clock, source, worker, config, messages


def poll():
    return lambda_handlers.cost_handler({"mode": "openai_spend"}, None)


def test_exact_limit_closes_once_without_saving_amount_and_reopens_next_period(
    services, dynamodb_client, table_names
):
    clock, source, worker, config, messages = services
    source.organization_spend.side_effect = [
        Decimal("94.999999"),
        Decimal("95"),
        Decimal("0"),
        Decimal("95.000001"),
    ]
    assert poll() == {"mode": "openai_spend", "reached": False}
    source.organization_spend.assert_called_once_with(
        start=date(2026, 11, 26), end=date(2026, 12, 18)
    )
    worker.invoke.assert_not_called()
    assert spend_notice.handler({"reached": True}, None) == {"state": "not_reached"}
    config.assert_not_called()
    assert poll()["reached"]
    worker.invoke.assert_called_once_with(
        FunctionName="publisher", InvocationType="Event", Payload=b"{}"
    )
    marker = dynamodb_client.get_item(
        TableName=table_names[1], Key=marshal_item(spend_limit_key(NOW)), ConsistentRead=True
    )
    assert unmarshal_item(marker["Item"]) == {
        "PK": "CONTROL#OPENAI_SPEND",
        "SK": "2026-11-26",
        "schema_version": 1,
        "reached_at": NOW.isoformat(),
    }
    assert spend_notice.handler({"content": "untrusted"}, None) == {"state": "posted_and_verified"}
    assert messages[0]["content"] == recharge_notice(NOW)
    clock.at = RENEWAL - datetime.resolution
    assert poll()["reached"]
    assert spend_notice.handler({}, None) == {"state": "already_posted"}
    assert config.call_count == worker.invoke.call_count == len(messages) == 1
    assert source.organization_spend.call_count == 2
    clock.at = RENEWAL
    assert spend_notice.handler({}, None) == {"state": "not_reached"}
    assert not poll()["reached"]
    source.organization_spend.assert_called_with(start=date(2026, 12, 26), end=date(2026, 12, 27))
    assert poll()["reached"]
    assert spend_notice.handler({}, None) == {"state": "posted_and_verified"}
    assert messages[1]["nonce"] != messages[0]["nonce"]


def test_ambiguous_send_uses_attempt_day_and_recovers_without_another_post(services, caplog):
    clock, source, _, _, messages = services
    source.organization_spend.return_value = Decimal("95")
    assert poll()["reached"]
    clock.at += timedelta(minutes=10)
    source.timeout = True
    with pytest.raises(RuntimeError, match="SPEND_NOTICE_FAILED"):
        spend_notice.handler({}, None)
    assert "private-timeout-details" not in caplog.text
    assert messages[0]["content"] == recharge_notice(clock.at)
    clock.at += timedelta(days=1)
    assert poll()["reached"]
    assert spend_notice.handler({}, None) == {"state": "already_posted"}
    assert len(messages) == 1


def test_provider_failure_does_not_close_and_invocation_failure_does_not_reopen(services, caplog):
    _, source, worker, config, messages = services
    source.organization_spend.side_effect = [ValueError("private-details"), Decimal("96")]
    with pytest.raises(RuntimeError, match="OPENAI_SPEND_CHECK_FAILED"):
        poll()
    assert spend_notice.handler({}, None) == {"state": "not_reached"}
    config.assert_not_called()
    worker.invoke.side_effect = [{"StatusCode": 500}, {"StatusCode": 202}]
    with pytest.raises(RuntimeError, match="OPENAI_SPEND_CHECK_FAILED"):
        poll()
    assert poll()["reached"]
    assert worker.invoke.call_count == 2
    assert source.organization_spend.call_count == 2
    assert spend_notice.handler({}, None) == {"state": "posted_and_verified"}
    assert len(messages) == 1
    assert "private-details" not in caplog.text
