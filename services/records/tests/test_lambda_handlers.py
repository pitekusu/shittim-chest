"""Content-free Lambda handler tests."""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import subprocess
import sys
import traceback
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Annotated, Any, cast
from urllib.parse import parse_qs, urlsplit

import pytest
from botocore.exceptions import ClientError
from botocore.httpsession import URLLib3Session
from pydantic import BaseModel, Field, ValidationError

from shittim_records import auth_handler as auth_lambda
from shittim_records import lambda_handlers
from shittim_records import read_handler as read_lambda
from shittim_records.contracts import MemorialUploadResponse
from shittim_records.costs import (
    CollectionSummary,
    CostCollectionFailed,
    CostProviderUnavailable,
)
from shittim_records.inspector_translations import InspectorTranslationUnavailable
from shittim_records.memorial import (
    MAX_UPLOAD_BYTES,
    MemorialUploadReservation,
)
from shittim_records.memorial_adapters import (
    MEMORIAL_PARTICIPANT_REFERENCE_ASSET_KEYS,
    MEMORIAL_UPLOAD_TTL,
    S3MemorialAssetStore,
)
from shittim_records.memorial_http import _upload_response
from shittim_records.projector import BackfillResult, ProjectionResult


def test_lambda_handlers_import_without_boto3_type_stubs() -> None:
    script = """
import builtins

original_import = builtins.__import__


def reject_type_stubs(name, globals=None, locals=None, fromlist=(), level=0):
    if name.startswith("mypy_boto3_"):
        raise ModuleNotFoundError(name)
    return original_import(name, globals, locals, fromlist, level)


builtins.__import__ = reject_type_stubs
import shittim_records.auth_handler
import shittim_records.lambda_handlers
import shittim_records.read_handler
"""

    result = subprocess.run(  # noqa: S603 - fixed interpreter and local script.
        [sys.executable, "-c", script],
        check=False,
        capture_output=True,
        text=True,
    )

    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize("handler", ("auth_handler", "lambda_handlers", "read_handler"))
def test_lambda_entry_points_avoid_unrelated_imports(handler: str) -> None:
    script = """
import importlib
import sys

entry = importlib.import_module("shittim_records." + sys.argv[1])
unrelated = {
    "firebase_admin",
    "openai",
    "PIL",
    "shittim_records.momotalk_adapters",
}
if sys.argv[1] != "lambda_handlers":
    unrelated.add("shittim_records.lambda_handlers")
assert not unrelated.intersection(sys.modules), unrelated.intersection(sys.modules)

if sys.argv[1] == "lambda_handlers":
    # The first state request resolves the shared Memorial adapters after module import.
    entry.boto3.client = lambda *args, **kwargs: object()
    entry._regional_s3_client = object
    entry._environment = lambda name: "test"
    entry.MemorialSecurityConfigurationRepository.load = lambda self: object()
    entry._memorial_api_controller()
    generation_only = {"openai", "httpx2"}
    assert not generation_only.intersection(sys.modules), generation_only.intersection(sys.modules)
"""
    result = subprocess.run(  # noqa: S603 - fixed interpreter and local script.
        [sys.executable, "-X", "lazy_imports=normal", "-c", script, handler],
        check=False,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stderr


class FakeProjector:
    def __init__(self, *, fail: bool = False) -> None:
        self.fail = fail
        self.partitions: list[str] = []

    def project_partition(self, partition_key: str, *, now: object) -> ProjectionResult:
        del now
        self.partitions.append(partition_key)
        if self.fail:
            raise ValueError("invalid source")
        return ProjectionResult(created=True)


class FakeBackfill:
    def run_page(self, *, apply: bool, now: object, page_limit: int) -> BackfillResult:
        del now
        assert apply is False
        assert page_limit == 25
        return BackfillResult(
            candidates=2,
            validated=2,
            projected=0,
            skipped=0,
            complete=False,
        )


class FakeRanking:
    def refresh(self, *, now: object) -> object:
        del now
        return SimpleNamespace(
            archive_count=54,
            wins=(object(), object(), object()),
            requests=(object(), object()),
        )


class FakeCosts:
    def __init__(self, *, fail: bool = False) -> None:
        self.fail = fail
        self.modes: list[str] = []

    def refresh(self, *, mode: str, now: object) -> tuple[CollectionSummary, ...]:
        del now
        self.modes.append(mode)
        if self.fail:
            raise CostCollectionFailed(
                summaries=(CollectionSummary("FRANKFURTER", 1, 7, True),),
                failures=(CostProviderUnavailable("AWS", "provider_unavailable"),),
            )
        source = "OPENAI" if mode == "openai" else "AWS"
        return (CollectionSummary(cast(Any, source), 2, 60, True),)


class FakeHttpController:
    def handle(self, event: object, *, now: object) -> dict[str, object]:
        del now
        return {"statusCode": 200, "event": event}


def stream_event() -> dict[str, object]:
    return {
        "Records": [
            {
                "eventID": "opaque-stream-event",
                "eventName": "MODIFY",
                "dynamodb": {
                    "SequenceNumber": "opaque-stream-sequence",
                    "NewImage": {
                        "PK": {"S": "DEBATE#opaque"},
                        "record_type": {"S": "debate_meta"},
                        "current_phase": {"S": "completed"},
                    },
                },
            }
        ]
    }


def affection_stream_event() -> dict[str, object]:
    return {
        "Records": [
            {
                "eventID": "opaque-affection-event",
                "eventName": "MODIFY",
                "dynamodb": {
                    "SequenceNumber": "opaque-affection-sequence",
                    "NewImage": {
                        "PK": {"S": "AFFECTION#REQUESTER#private"},
                        "SK": {"S": "PROFILE"},
                        "record_type": {"S": "affection_profile"},
                        "schema_version": {"N": "8"},
                    },
                },
            }
        ]
    }


def test_projector_handler_returns_empty_partial_failure_list(
    monkeypatch: Any, caplog: pytest.LogCaptureFixture
) -> None:
    class LoggingProjector(FakeProjector):
        def project_partition(self, partition_key: str, *, now: object) -> ProjectionResult:
            logging.getLogger("httpx").info("HTTP Request: /channels/private-channel/messages")
            return super().project_partition(partition_key, now=now)

    service = LoggingProjector()
    monkeypatch.setattr(lambda_handlers, "_PROJECTOR", cast(Any, service))

    with caplog.at_level(logging.INFO, logger="httpx"):
        result = lambda_handlers.projector_handler(stream_event(), object())

    assert result == {"batchItemFailures": []}
    assert service.partitions == ["DEBATE#opaque"]
    assert "private-channel" not in caplog.text


def test_projector_handler_routes_affection_profile_without_logging_private_identity(
    monkeypatch: Any,
) -> None:
    class FakeAffectionProjector:
        def __init__(self) -> None:
            self.partition_count = 0

        def project_partition(self, partition_key: str) -> ProjectionResult:
            assert partition_key.startswith("AFFECTION#REQUESTER#")
            self.partition_count += 1
            return ProjectionResult(created=True)

    service = FakeAffectionProjector()
    monkeypatch.setattr(lambda_handlers, "_AFFECTION_PROJECTOR", cast(Any, service))

    result = lambda_handlers.projector_handler(affection_stream_event(), object())

    assert result == {"batchItemFailures": []}
    assert service.partition_count == 1


@pytest.mark.parametrize("profile_schema", [9, 10, 11])
def test_projector_handler_routes_opaque_affection_profile(
    monkeypatch: Any,
    profile_schema: int,
) -> None:
    class FakeAffectionProjector:
        def project_partition(self, partition_key: str) -> ProjectionResult:
            assert partition_key == f"AFFECTION#REQUESTER#{'a' * 43}"
            return ProjectionResult(created=True)

    event = cast(dict[str, Any], affection_stream_event())
    image = event["Records"][0]["dynamodb"]["NewImage"]
    image["PK"] = {"S": f"AFFECTION#REQUESTER#{'a' * 43}"}
    image["schema_version"] = {"N": str(profile_schema)}
    monkeypatch.setattr(
        lambda_handlers,
        "_AFFECTION_PROJECTOR",
        cast(Any, FakeAffectionProjector()),
    )

    assert lambda_handlers.projector_handler(event, object()) == {"batchItemFailures": []}


def test_projector_handler_skips_late_legacy_affection_delete(monkeypatch: Any) -> None:
    event = cast(dict[str, Any], affection_stream_event())
    record = event["Records"][0]
    record["eventName"] = "REMOVE"
    image = record["dynamodb"].pop("NewImage")
    record["dynamodb"]["Keys"] = {
        "PK": {"S": "AFFECTION#REQUESTER#" + "123456789" + "012345678"},
        "SK": image["SK"],
    }
    monkeypatch.setattr(lambda_handlers, "_AFFECTION_PROJECTOR", None)

    assert lambda_handlers.projector_handler(event, object()) == {"batchItemFailures": []}


def test_projector_handler_does_not_skip_unknown_or_debate_delete() -> None:
    event = cast(dict[str, Any], affection_stream_event())
    record = event["Records"][0]
    record["eventName"] = "REMOVE"
    record["dynamodb"].pop("NewImage")
    record["dynamodb"]["Keys"] = {
        "PK": {"S": "DEBATE#opaque"},
        "SK": {"S": "META"},
    }

    result = lambda_handlers.projector_handler(event, object())

    assert result == {"batchItemFailures": [{"itemIdentifier": "opaque-affection-sequence"}]}


@pytest.mark.parametrize("suffix", ("a" * 43, "not-a-discord-snowflake", "1234"))
def test_projector_handler_does_not_skip_current_or_malformed_profile_delete(
    suffix: str,
) -> None:
    event = cast(dict[str, Any], affection_stream_event())
    record = event["Records"][0]
    record["eventName"] = "REMOVE"
    record["dynamodb"].pop("NewImage")
    record["dynamodb"]["Keys"] = {
        "PK": {"S": f"AFFECTION#REQUESTER#{suffix}"},
        "SK": {"S": "PROFILE"},
    }

    result = lambda_handlers.projector_handler(event, object())

    assert result == {"batchItemFailures": [{"itemIdentifier": "opaque-affection-sequence"}]}


def test_projector_handler_returns_only_failed_stream_sequence(monkeypatch: Any) -> None:
    service = FakeProjector(fail=True)
    monkeypatch.setattr(lambda_handlers, "_PROJECTOR", cast(Any, service))

    result = lambda_handlers.projector_handler(stream_event(), object())

    assert result == {"batchItemFailures": [{"itemIdentifier": "opaque-stream-sequence"}]}


def test_projector_handler_fails_closed_on_non_completed_event(monkeypatch: Any) -> None:
    service = FakeProjector()
    monkeypatch.setattr(lambda_handlers, "_PROJECTOR", cast(Any, service))
    event = cast(dict[str, Any], stream_event())
    event["Records"][0]["dynamodb"]["NewImage"]["current_phase"] = {"S": "failed"}

    result = lambda_handlers.projector_handler(event, object())

    assert result["batchItemFailures"] == [{"itemIdentifier": "opaque-stream-sequence"}]
    assert service.partitions == []


def test_projector_handler_rejects_missing_stream_sequence(monkeypatch: Any) -> None:
    service = FakeProjector(fail=True)
    monkeypatch.setattr(lambda_handlers, "_PROJECTOR", cast(Any, service))
    event = cast(dict[str, Any], stream_event())
    del event["Records"][0]["dynamodb"]["SequenceNumber"]

    with pytest.raises(ValueError, match="sequence number"):
        lambda_handlers.projector_handler(event, object())


def test_projection_failure_fields_keep_only_content_free_client_codes() -> None:
    error = ClientError(
        {
            "Error": {"Code": "AccessDeniedException", "Message": "private detail"},
            "CancellationReasons": [
                {"Code": "ConditionalCheckFailed", "Message": "private item"},
                {"Code": "None"},
            ],
        },
        "TransactWriteItems",
    )

    fields = lambda_handlers._projection_failure_fields(error)

    assert fields == {
        "error_type": "ClientError",
        "client_error_code": "AccessDeniedException",
        "cancellation_reason_codes": ["ConditionalCheckFailed", "None"],
    }
    assert "private" not in str(fields)


def test_backfill_handler_returns_only_content_free_counts(monkeypatch: Any) -> None:
    monkeypatch.setattr(lambda_handlers, "_BACKFILL", cast(Any, FakeBackfill()))

    result = lambda_handlers.backfill_handler(
        {"mode": "dry-run", "page_limit": 25},
        object(),
    )

    assert result == {
        "mode": "dry-run",
        "candidates": 2,
        "validated": 2,
        "projected": 0,
        "skipped": 0,
        "complete": False,
    }


def test_backfill_handler_rejects_boolean_page_limit() -> None:
    with pytest.raises(ValueError, match="integer"):
        lambda_handlers.backfill_handler(
            {"mode": "dry-run", "page_limit": True},
            object(),
        )


def test_ranking_handler_returns_only_content_free_counts(monkeypatch: Any) -> None:
    monkeypatch.setattr(lambda_handlers, "_RANKING", cast(Any, FakeRanking()))

    result = lambda_handlers.ranking_handler({}, object())

    assert result == {"archive_count": 54, "win_entries": 3, "request_entries": 2}


def test_cost_handler_returns_only_content_free_counts(monkeypatch: Any) -> None:
    service = FakeCosts()
    monkeypatch.setattr(lambda_handlers, "_COSTS", cast(Any, service))

    result = lambda_handlers.cost_handler({"mode": "openai"}, object())

    assert result == {
        "mode": "openai",
        "sources": 1,
        "windows": 2,
        "days": 60,
        "complete": True,
    }
    assert service.modes == ["openai"]


def test_cost_handler_preserves_independent_success_then_raises(monkeypatch: Any) -> None:
    service = FakeCosts(fail=True)
    monkeypatch.setattr(lambda_handlers, "_COSTS", cast(Any, service))

    with pytest.raises(CostCollectionFailed):
        lambda_handlers.cost_handler({"mode": "aws_fx"}, object())

    assert service.modes == ["aws_fx"]


def test_cost_handler_suppresses_httpx_request_metadata(
    monkeypatch: Any,
    caplog: pytest.LogCaptureFixture,
) -> None:
    class LoggingCosts(FakeCosts):
        def refresh(self, *, mode: str, now: object) -> tuple[CollectionSummary, ...]:
            logging.getLogger("httpx").info("private project query metadata")
            return super().refresh(mode=mode, now=now)

    monkeypatch.setattr(lambda_handlers, "_COSTS", cast(Any, LoggingCosts()))

    with caplog.at_level(logging.INFO, logger="httpx"):
        lambda_handlers.cost_handler({"mode": "openai"}, object())

    assert "private project query metadata" not in caplog.text


def test_cost_handler_rejects_unknown_mode() -> None:
    with pytest.raises(ValueError, match="mode"):
        lambda_handlers.cost_handler({"mode": "private-identifier"}, object())


def test_inspector_translation_handler_returns_only_content_free_counts(
    monkeypatch: Any,
) -> None:
    service = SimpleNamespace(
        refresh=lambda *, now: SimpleNamespace(
            discovered=54,
            cached=4,
            translated=50,
            remaining=0,
        )
    )
    monkeypatch.setattr(lambda_handlers, "_INSPECTOR_TRANSLATIONS", cast(Any, service))

    result = lambda_handlers.inspector_translation_handler({}, object())

    assert result == {
        "discovered": 54,
        "cached": 4,
        "translated": 50,
        "remaining": 0,
    }


def test_inspector_translation_handler_suppresses_provider_exception_chain(
    monkeypatch: Any,
    caplog: pytest.LogCaptureFixture,
) -> None:
    sensitive_output = "untrusted provider output must not reach CloudWatch"

    def fail_refresh(*, now: object) -> object:
        del now
        try:
            raise ValueError(sensitive_output)
        except ValueError as error:
            raise InspectorTranslationUnavailable("provider_output_invalid") from error

    monkeypatch.setattr(
        lambda_handlers,
        "_INSPECTOR_TRANSLATIONS",
        cast(Any, SimpleNamespace(refresh=fail_refresh)),
    )

    with pytest.raises(InspectorTranslationUnavailable) as caught:
        lambda_handlers.inspector_translation_handler({}, object())

    rendered = "".join(traceback.format_exception(caught.value))
    assert caught.value.code == "provider_output_invalid"
    assert caught.value.__cause__ is None
    assert caught.value.__suppress_context__ is True
    assert sensitive_output not in rendered
    assert sensitive_output not in caplog.text


def test_read_handler_storage_failure_does_not_expose_bearer_or_exception_details(
    monkeypatch: Any, caplog: pytest.LogCaptureFixture
) -> None:
    private_token = "private-mobile-token"  # noqa: S105 - inert failure-path test value.
    private_payload = "private-session-payload"

    def fail(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError(f"{private_token}: {private_payload}")

    monkeypatch.setattr(read_lambda, "_READ_CONTROLLER", SimpleNamespace(handle=fail))
    with caplog.at_level(logging.INFO, logger=read_lambda.LOGGER.name):
        response = read_lambda.read_handler(
            {
                "routeKey": "GET /api/v1/records",
                "requestContext": {"requestId": "opaque-request"},
                "headers": {"authorization": f"Bearer {private_token}"},
            },
            object(),
        )
    assert response["statusCode"] == 503
    assert response["headers"]["Cache-Control"] == "private, no-store"
    assert "RECORDS_UNAVAILABLE" in response["body"]
    assert "records_read_request_failed" in caplog.text
    assert private_token not in response["body"] + caplog.text
    assert private_payload not in response["body"] + caplog.text


def test_auth_factory_connects_mobile_routes_with_existing_configuration(monkeypatch: Any) -> None:
    from tests.test_auth import configuration
    from tests.test_http_api import event
    from tests.test_mobile_http import start_event

    writes = []
    database = SimpleNamespace(put_item=lambda **kwargs: writes.append(kwargs))
    clients = []
    resources = []
    tables = []

    def client(service, **kwargs):
        assert service in {"dynamodb", "ssm"}
        assert kwargs == {"config": auth_lambda.SDK_CONFIG}
        clients.append(service)
        return database if service == "dynamodb" else object()

    def table(name):
        tables.append(name)
        return SimpleNamespace(name=name)

    def resource(service, **kwargs):
        assert service == "dynamodb"
        assert kwargs == {"config": auth_lambda.SDK_CONFIG}
        resources.append(service)
        return SimpleNamespace(Table=table, meta=SimpleNamespace(client=database))

    monkeypatch.setattr(auth_lambda, "_AUTH_CONTROLLER", None)
    monkeypatch.setattr(auth_lambda, "environment", lambda name: name.lower())
    monkeypatch.setattr(auth_lambda.boto3, "client", client)
    monkeypatch.setattr(auth_lambda.boto3, "resource", resource)
    monkeypatch.setattr(auth_lambda, "regional_s3_client", lambda: object())
    monkeypatch.setattr(
        auth_lambda,
        "AuthConfigurationRepository",
        lambda *args, **kwargs: SimpleNamespace(load=configuration),
    )
    response = auth_lambda.auth_handler(start_event(), object())
    assert response["statusCode"] == 200
    assert len(writes) == 1 and writes[0]["Item"]["PK"]["S"].startswith("MOBILE#")
    assert writes[0]["TableName"] == "session_table_name"
    denied = auth_lambda.auth_handler(event("GET /api/v1/auth/mobile/session"), object())
    assert denied["statusCode"] == 401
    assert clients == ["ssm", "dynamodb"]  # Cached factory, no new credential source.
    assert resources == []
    assert tables == []


def test_auth_and_read_handlers_delegate_without_logging_request_content(monkeypatch: Any) -> None:
    controller = cast(Any, FakeHttpController())
    monkeypatch.setattr(auth_lambda, "_AUTH_CONTROLLER", controller)
    monkeypatch.setattr(read_lambda, "_READ_CONTROLLER", controller)
    monkeypatch.setattr(lambda_handlers, "_ADMIN_CONFIG_CONTROLLER", controller)
    monkeypatch.setattr(lambda_handlers, "_MEMORIAL_API_CONTROLLER", controller)
    event = {"routeKey": "GET /api/v1/session"}

    assert auth_lambda.auth_handler(event, object()) == {
        "statusCode": 200,
        "event": event,
    }
    assert read_lambda.read_handler(event, object()) == {
        "statusCode": 200,
        "event": event,
    }
    assert lambda_handlers.admin_config_handler(event, object()) == {
        "statusCode": 200,
        "event": event,
    }
    assert lambda_handlers.memorial_api_handler(event, object()) == {
        "statusCode": 200,
        "event": event,
    }


def test_auth_handler_suppresses_transport_metadata(monkeypatch: Any, caplog: Any) -> None:
    class Controller:
        def handle(self, event, *, now):
            logging.getLogger("httpx2").info("private member request path")
            logging.getLogger("httpcore").debug("private authorization header")
            return {"statusCode": 200}

    monkeypatch.setattr(auth_lambda, "_AUTH_CONTROLLER", Controller())
    with (
        caplog.at_level(logging.DEBUG, logger="httpx2"),
        caplog.at_level(logging.DEBUG, logger="httpcore"),
    ):
        assert auth_lambda.auth_handler({}, object())["statusCode"] == 200
    assert "private member" not in caplog.text
    assert "private authorization" not in caplog.text


@pytest.mark.parametrize(
    ("module", "factory_name", "handler_name", "expected_code"),
    (
        (auth_lambda, "_auth_controller", "auth_handler", "RECORDS_UNAVAILABLE"),
        (read_lambda, "_read_controller", "read_handler", "RECORDS_UNAVAILABLE"),
        (
            lambda_handlers,
            "_admin_config_controller",
            "admin_config_handler",
            "PROMPT_CONFIGURATION_UNAVAILABLE",
        ),
        (
            lambda_handlers,
            "_admin_status_controller",
            "admin_status_handler",
            "ADMIN_STATUS_UNAVAILABLE",
        ),
        (
            lambda_handlers,
            "_memorial_api_controller",
            "memorial_api_handler",
            "MEMORIAL_UNAVAILABLE",
        ),
    ),
)
def test_http_handler_controller_validation_failure_is_content_free(
    monkeypatch: Any,
    caplog: pytest.LogCaptureFixture,
    module: Any,
    factory_name: str,
    handler_name: str,
    expected_code: str,
) -> None:
    private_user_id = "123456789" + "01234567"

    class PrivateConfiguration(BaseModel):
        admin_id: Annotated[str, Field(max_length=1)]

    with pytest.raises(ValidationError) as validation:
        PrivateConfiguration.model_validate({"admin_id": private_user_id})

    def fail() -> None:
        raise validation.value

    monkeypatch.setattr(module, factory_name, fail)
    handler = getattr(module, handler_name)

    response = handler(
        {
            "routeKey": "GET /api/v1/admin/status",
            "requestContext": {"requestId": "opaque-request"},
        },
        object(),
    )

    assert response["statusCode"] == 503
    assert expected_code in response["body"]
    assert private_user_id not in response["body"]
    assert private_user_id not in caplog.text


def test_memorial_worker_handles_success_skip_and_partial_failure_without_content_leak(
    monkeypatch: Any,
    caplog: pytest.LogCaptureFixture,
) -> None:
    private_requester = "a" * 43
    calls: list[tuple[str, int, int]] = []

    class Worker:
        def process(
            self,
            *,
            requester_key: str,
            cycle: int,
            receive_count: int,
            now: object,
            deadline: object,
        ) -> object | None:
            assert isinstance(now, datetime)
            assert isinstance(deadline, datetime)
            assert deadline - now == timedelta(seconds=280)
            calls.append((requester_key, cycle, receive_count))
            if cycle == 2:
                return None
            if cycle == 3:
                raise RuntimeError("private " + requester_key)
            return object()

    monkeypatch.setattr(lambda_handlers, "_MEMORIAL_WORKER", cast(Any, Worker()))
    caplog.set_level(logging.INFO)
    event = {
        "Records": [
            {
                "messageId": f"message-{cycle}",
                "body": f'{{"cycle":{cycle},"requesterKey":"{private_requester}"}}',
                "attributes": {"ApproximateReceiveCount": str(cycle)},
            }
            for cycle in (1, 2, 3)
        ]
    }

    result = lambda_handlers.memorial_worker_handler(
        event,
        SimpleNamespace(get_remaining_time_in_millis=lambda: 280_000),
    )

    assert result == {"batchItemFailures": [{"itemIdentifier": "message-3"}]}
    assert calls == [
        (private_requester, 1, 1),
        (private_requester, 2, 2),
        (private_requester, 3, 3),
    ]
    assert private_requester not in caplog.text
    assert "private" not in caplog.text
    assert '"processed":1' in caplog.text
    assert '"skipped":1' in caplog.text
    assert '"failed":1' in caplog.text


def test_memorial_worker_rejects_private_or_malformed_queue_content_without_logging_it(
    monkeypatch: Any,
    caplog: pytest.LogCaptureFixture,
) -> None:
    private_body = '{"requesterKey":"private-raw-user","cycle":1,"extra":"secret"}'
    monkeypatch.setattr(
        lambda_handlers,
        "_MEMORIAL_WORKER",
        cast(Any, SimpleNamespace(process=lambda **_kwargs: object())),
    )
    caplog.set_level(logging.INFO)

    result = lambda_handlers.memorial_worker_handler(
        {
            "Records": [
                {
                    "messageId": "message-invalid",
                    "body": private_body,
                    "attributes": {"ApproximateReceiveCount": "1"},
                }
            ]
        },
        SimpleNamespace(get_remaining_time_in_millis=lambda: 280_000),
    )

    assert result == {"batchItemFailures": [{"itemIdentifier": "message-invalid"}]}
    assert private_body not in caplog.text
    assert "private-raw-user" not in caplog.text
    assert "secret" not in caplog.text


def test_memorial_worker_accepts_the_fourth_recovery_delivery(
    monkeypatch: Any,
) -> None:
    private_requester = "a" * 43
    received: list[int] = []

    class Worker:
        def process(self, **kwargs: Any) -> None:
            received.append(kwargs["receive_count"])

    monkeypatch.setattr(lambda_handlers, "_MEMORIAL_WORKER", cast(Any, Worker()))

    result = lambda_handlers.memorial_worker_handler(
        {
            "Records": [
                {
                    "messageId": "message-recovery",
                    "body": f'{{"cycle":1,"requesterKey":"{private_requester}"}}',
                    "attributes": {"ApproximateReceiveCount": "4"},
                }
            ]
        },
        SimpleNamespace(get_remaining_time_in_millis=lambda: 280_000),
    )

    assert result == {"batchItemFailures": []}
    assert received == [4]


@pytest.mark.parametrize("remaining", [None, True, 0, -1, 1.0])
def test_memorial_worker_fails_closed_without_a_valid_lambda_deadline(
    monkeypatch: Any,
    remaining: object,
) -> None:
    private_requester = "a" * 43
    worker = SimpleNamespace(process=lambda **_kwargs: object())
    monkeypatch.setattr(lambda_handlers, "_MEMORIAL_WORKER", cast(Any, worker))
    context = (
        object()
        if remaining is None
        else SimpleNamespace(get_remaining_time_in_millis=lambda: remaining)
    )

    result = lambda_handlers.memorial_worker_handler(
        {
            "Records": [
                {
                    "messageId": "message-deadline",
                    "body": f'{{"cycle":1,"requesterKey":"{private_requester}"}}',
                    "attributes": {"ApproximateReceiveCount": "1"},
                }
            ]
        },
        context,
    )

    assert result == {"batchItemFailures": [{"itemIdentifier": "message-deadline"}]}


def test_s3_presigning_client_uses_the_lambda_region_endpoint(monkeypatch: Any) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    client = object()

    def fake_client(service: str, **kwargs: Any) -> object:
        calls.append((service, kwargs))
        return client

    monkeypatch.setenv("AWS_REGION", "ap-northeast-1")
    monkeypatch.setattr(lambda_handlers.boto3, "client", fake_client)

    assert lambda_handlers._regional_s3_client() is client
    assert calls == [
        (
            "s3",
            {
                "region_name": "ap-northeast-1",
                "endpoint_url": "https://s3.ap-northeast-1.amazonaws.com",
                "config": lambda_handlers.S3_SDK_CONFIG,
            },
        )
    ]


def test_s3_presigning_client_produces_the_memorial_upload_contract(monkeypatch: Any) -> None:
    def reject_network(*_args: object, **_kwargs: object) -> None:
        pytest.fail("Presigning must not send network requests")

    monkeypatch.setattr(URLLib3Session, "send", reject_network)
    monkeypatch.setenv("AWS_REGION", "ap-northeast-1")
    monkeypatch.setenv("AWS_CONFIG_FILE", "/dev/null")
    monkeypatch.setenv("AWS_SHARED_CREDENTIALS_FILE", "/dev/null")
    monkeypatch.delenv("AWS_PROFILE", raising=False)
    monkeypatch.setattr(
        lambda_handlers.boto3,
        "DEFAULT_SESSION",
        lambda_handlers.boto3.Session(
            aws_access_key_id="testing",
            aws_secret_access_key="testing",  # noqa: S106 - dummy offline signing credentials.
            aws_session_token="testing",  # noqa: S106 - exercise Lambda temporary credentials.
        ),
    )
    client = lambda_handlers._regional_s3_client()
    assets = S3MemorialAssetStore(
        client,
        upload_bucket_name="test-memorial-upload",
        media_bucket_name="test-memorial-media",
        participant_asset_keys=MEMORIAL_PARTICIPANT_REFERENCE_ASSET_KEYS,
    )
    source = b"synthetic-source"
    digest = hashlib.sha256(source).digest()
    reservation = MemorialUploadReservation(
        requester_key="a" * 43,
        cycle=1,
        asset_key=f"uploads/{'b' * 43}.bin",
        content_type="image/png",
        size_bytes=len(source),
        sha256=digest.hex(),
        expires_at=datetime.now(UTC) + MEMORIAL_UPLOAD_TTL,
    )

    ticket = assets.create_upload_ticket(reservation)
    response = _upload_response(cycle=reservation.cycle, ticket=ticket)
    payload = MemorialUploadResponse.model_validate_json(response["body"])

    assert response["statusCode"] == 200
    assert payload.cycle == reservation.cycle
    assert payload.expires_at == reservation.expires_at
    assert payload.fields.algorithm == "AWS4-HMAC-SHA256"
    assert payload.fields.security_token is not None
    assert payload.fields.content_type == reservation.content_type
    assert payload.fields.checksum_sha256 == base64.b64encode(digest).decode()
    assert urlsplit(payload.upload_url).hostname == (
        "test-memorial-upload.s3.ap-northeast-1.amazonaws.com"
    )
    policy = json.loads(base64.b64decode(payload.fields.policy))
    assert {"Content-Type": reservation.content_type} in policy["conditions"]
    assert {"x-amz-checksum-sha256": payload.fields.checksum_sha256} in policy["conditions"]
    assert {"key": reservation.asset_key} in policy["conditions"]
    assert ["content-length-range", 1, MAX_UPLOAD_BYTES] in policy["conditions"]
    signed_at = datetime.strptime(payload.fields.signing_date, "%Y%m%dT%H%M%SZ").replace(tzinfo=UTC)
    expires_at = datetime.fromisoformat(policy["expiration"])
    assert timedelta(0) < expires_at - signed_at <= MEMORIAL_UPLOAD_TTL

    download = urlsplit(
        client.generate_presigned_url(
            "get_object",
            Params={"Bucket": "test-memorial-media", "Key": "memorials/test.png"},
            ExpiresIn=300,
        ),
    )
    assert download.hostname == "test-memorial-media.s3.ap-northeast-1.amazonaws.com"
    assert parse_qs(download.query)["X-Amz-Algorithm"] == ["AWS4-HMAC-SHA256"]


def test_admin_status_s3_client_allows_bucket_region_redirects(monkeypatch: Any) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []
    client = object()

    def fake_client(service: str, **kwargs: Any) -> object:
        calls.append((service, kwargs))
        return client

    monkeypatch.setenv("AWS_REGION", "ap-northeast-1")
    monkeypatch.setattr(lambda_handlers.boto3, "client", fake_client)

    assert lambda_handlers._admin_status_s3_client() is client
    assert calls == [
        (
            "s3",
            {
                "region_name": "ap-northeast-1",
                "config": lambda_handlers.S3_SDK_CONFIG,
            },
        )
    ]
