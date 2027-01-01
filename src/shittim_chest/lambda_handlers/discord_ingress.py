"""Thin composition root for Discord's signed HTTP interaction endpoint."""

from __future__ import annotations

import asyncio
import logging
import os
import time
from collections.abc import Awaitable, Callable, Generator, Mapping
from contextlib import contextmanager
from datetime import datetime
from typing import Final, Literal, cast

from shittim_chest.adapters.aws.activity import ActivityVoiceCheck
from shittim_chest.adapters.aws.clients import (
    DISCORD_INITIAL_RESPONSE_DEADLINE_SECONDS,
    INGRESS_CONNECT_TIMEOUT_SECONDS,
    INGRESS_READ_TIMEOUT_SECONDS,
    INGRESS_RESPONSE_MARGIN_SECONDS,
    IngressSdkCancellationGate,
    activate_ingress_sdk_cancellation_gate,
    create_activity_lambda_client,
    create_ingress_dynamodb_client,
    create_ssm_client,
)
from shittim_chest.adapters.aws.ssm import SsmParameterReader
from shittim_chest.adapters.discord_http import (
    ApiGatewayV2Response,
    DiscordHttpBoundary,
    DiscordRequestVerifier,
    activity_response,
    follow_up_modal_response,
    ingress_response,
    ingress_unavailable_response,
    student_gacha_response,
    verified_ingress_unavailable_response,
)
from shittim_chest.adapters.dynamodb.debate_lookup import DynamoDbDebateAuthorizationLookup
from shittim_chest.adapters.dynamodb.ingress import DynamoDbIngressRepository
from shittim_chest.adapters.dynamodb.student_gacha import DynamoDbStudentGachaRepository
from shittim_chest.application.discord_http import (
    ActivityLaunch,
    ActivityStatus,
    DiscordFollowUpOperation,
    DiscordHttpOperation,
)
from shittim_chest.application.ingress import (
    DiscordIngressApplication,
    IngressAcceptance,
    IngressOutcome,
)
from shittim_chest.application.ports import (
    Clock,
    IngressExecutionDeadlineExceeded,
    ParameterReadUnavailable,
    RepositoryConflict,
    RepositoryUnavailable,
)
from shittim_chest.application.student_gacha_discord import (
    DiscordStudentGachaOperation,
    GachaInteractionOutcome,
    GachaInteractionResult,
    StudentGachaInteractions,
)
from shittim_chest.config.ingress import (
    load_ingress_bootstrap_settings,
    load_ingress_runtime_settings,
)
from shittim_chest.config.models import StartupConfigurationError
from shittim_chest.runtime.primitives import SystemClock

LOGGER = logging.getLogger(__name__)

# Stop durable acceptance at 2.0s from Lambda entry. A currently active AWS SDK
# call may take up to 0.4s to unwind, reserving 0.6s for API Gateway and Discord
# before the 3.0s initial-response deadline. SnapStart restore and warm handler
# timings are measured separately. Stop
# admitting new SDK calls 0.1s before cancellation to absorb scheduling jitter.
# The Lambda hard timeout remains 5s.
DISCORD_INGRESS_MAX_ACTIVE_SDK_CALL_SECONDS: Final = (
    INGRESS_CONNECT_TIMEOUT_SECONDS + INGRESS_READ_TIMEOUT_SECONDS
)
DISCORD_INGRESS_RESPONSE_MARGIN_SECONDS: Final = INGRESS_RESPONSE_MARGIN_SECONDS
DISCORD_INGRESS_SDK_GATE_LEAD_SECONDS: Final = 0.1
DISCORD_INGRESS_SOFT_DEADLINE_SECONDS: Final = (
    DISCORD_INITIAL_RESPONSE_DEADLINE_SECONDS
    - DISCORD_INGRESS_MAX_ACTIVE_SDK_CALL_SECONDS
    - DISCORD_INGRESS_RESPONSE_MARGIN_SECONDS
)

_IngressTimingStage = Literal[
    "boundary",
    "application_prepare",
    "durable_acceptance",
    "response_build",
]


class _IngressStageTimings:
    """Content-free stage durations for one Discord ingress invocation."""

    __slots__ = (
        "_clock_ns",
        "_started_ns",
        "application_prepare_ms",
        "boundary_ms",
        "durable_acceptance_ms",
        "response_build_ms",
    )

    def __init__(
        self,
        *,
        started_ns: int,
        clock_ns: Callable[[], int] | None = None,
    ) -> None:
        self._started_ns = started_ns
        self._clock_ns = time.monotonic_ns if clock_ns is None else clock_ns
        self.boundary_ms = -1
        self.application_prepare_ms = -1
        self.durable_acceptance_ms = -1
        self.response_build_ms = -1

    @contextmanager
    def measure(self, stage: _IngressTimingStage) -> Generator[None]:
        """Record one stage even when that stage raises."""

        started_ns = self._clock_ns()
        try:
            yield
        finally:
            duration_ms = max(0, (self._clock_ns() - started_ns) // 1_000_000)
            setattr(self, f"{stage}_ms", duration_ms)

    def total_ms(self) -> int:
        """Return elapsed handler time without request-dependent content."""

        return max(0, (self._clock_ns() - self._started_ns) // 1_000_000)


@contextmanager
def _measure_stage(
    timings: _IngressStageTimings | None,
    stage: _IngressTimingStage,
) -> Generator[None]:
    if timings is None:
        yield
        return
    with timings.measure(stage):
        yield


class DiscordIngressDeadlineExceeded(TimeoutError):
    """Content-free signal that the initial-response safety budget expired."""

    def __init__(self) -> None:
        super().__init__("discord_ingress_deadline_exceeded")


class DiscordVerifiedIngressFailure(RuntimeError):
    """Content-free failure after Discord authentication has succeeded."""

    __slots__ = ("category",)

    def __init__(self, category: str) -> None:
        super().__init__("discord_verified_ingress_failed")
        self.category = category


class DiscordIngressLambda:
    """Verify the raw request before invoking either application."""

    __slots__ = (
        "_application",
        "_boundary",
        "_clock",
        "_soft_deadline_seconds",
        "_student_gacha",
        "_voice_check",
    )

    def __init__(
        self,
        *,
        boundary: DiscordHttpBoundary,
        application: Callable[[], DiscordIngressApplication],
        clock: Clock,
        student_gacha: Callable[[], StudentGachaInteractions] | None = None,
        voice_check: Callable[[ActivityLaunch], Awaitable[ActivityStatus]] | None = None,
        soft_deadline_seconds: float = DISCORD_INGRESS_SOFT_DEADLINE_SECONDS,
    ) -> None:
        if (
            isinstance(soft_deadline_seconds, bool)
            or not isinstance(soft_deadline_seconds, int | float)
            or not 0 < soft_deadline_seconds <= DISCORD_INGRESS_SOFT_DEADLINE_SECONDS
        ):
            raise ValueError("Discord ingress soft deadline is invalid")
        self._boundary = boundary
        self._application = application
        self._clock = clock
        self._student_gacha = student_gacha
        self._voice_check = voice_check
        self._soft_deadline_seconds = float(soft_deadline_seconds)

    def handle(
        self,
        event: Mapping[str, object],
        *,
        received_at: datetime | None = None,
        timings: _IngressStageTimings | None = None,
    ) -> dict[str, object]:
        """Return one API Gateway v2 response without retaining the request payload."""

        entry_at = self._clock.now() if received_at is None else received_at
        with _measure_stage(timings, "boundary"):
            reception = self._boundary.receive(event, now=entry_at)
        if reception.response is not None:
            with _measure_stage(timings, "response_build"):
                return reception.response.as_event()
        operation = reception.interaction
        if not isinstance(
            operation,
            (
                DiscordHttpOperation,
                DiscordFollowUpOperation,
                DiscordStudentGachaOperation,
                ActivityLaunch,
            ),
        ):
            raise AssertionError("verified Discord reception has no result")
        try:
            remaining_seconds = self._remaining_seconds(entry_at)
            if remaining_seconds <= 0:
                raise DiscordIngressDeadlineExceeded
            # Select the prebuilt application before starting the event loop,
            # then remeasure the budget before any SDK request can start.
            with _measure_stage(timings, "application_prepare"):
                accept = self._prepare_accept(operation)
            remaining_seconds = self._remaining_seconds(entry_at)
            if remaining_seconds <= 0:
                raise DiscordIngressDeadlineExceeded
            gate = IngressSdkCancellationGate()
            with (
                activate_ingress_sdk_cancellation_gate(gate),
                _measure_stage(timings, "durable_acceptance"),
            ):
                result = asyncio.run(
                    self._accept(
                        accept,
                        gate=gate,
                        timeout_seconds=remaining_seconds,
                    )
                )
        except Exception as error:
            raise DiscordVerifiedIngressFailure(_failure_category(error)) from None
        with _measure_stage(timings, "response_build"):
            response = (
                ingress_response(result.outcome, received_at=entry_at)
                if isinstance(result, IngressAcceptance)
                else result
            )
            return response.as_event()

    def _prepare_accept(
        self,
        operation: DiscordHttpOperation
        | DiscordFollowUpOperation
        | DiscordStudentGachaOperation
        | ActivityLaunch,
    ) -> Callable[[], Awaitable[IngressAcceptance | ApiGatewayV2Response]]:
        if isinstance(operation, ActivityLaunch):

            async def launch() -> ApiGatewayV2Response:
                status = (
                    await self._voice_check(operation)
                    if self._voice_check
                    else ActivityStatus.UNAVAILABLE
                )
                return activity_response(status)

            return launch
        if isinstance(operation, DiscordHttpOperation):
            application = self._application()
            return lambda: application.accept(operation)
        if isinstance(operation, DiscordFollowUpOperation):
            application = self._application()

            async def follow_up() -> IngressAcceptance | ApiGatewayV2Response:
                if operation.is_modal:
                    return await application.accept_follow_up(operation)
                if not await application.can_follow_up(operation):
                    return IngressAcceptance(IngressOutcome.NOT_ALLOWED)
                return follow_up_modal_response(operation.binding)

            return follow_up

        student_gacha = None if self._student_gacha is None else self._student_gacha()

        async def accept() -> ApiGatewayV2Response:
            result = (
                GachaInteractionResult(GachaInteractionOutcome.UNAVAILABLE)
                if student_gacha is None
                else await student_gacha.accept(operation)
            )
            return student_gacha_response(operation, result)

        return accept

    def _remaining_seconds(self, entry_at: datetime) -> float:
        elapsed_seconds = max(0.0, (self._clock.now() - entry_at).total_seconds())
        return self._soft_deadline_seconds - elapsed_seconds

    async def _accept(
        self,
        accept: Callable[[], Awaitable[IngressAcceptance | ApiGatewayV2Response]],
        *,
        gate: IngressSdkCancellationGate,
        timeout_seconds: float,
    ) -> IngressAcceptance | ApiGatewayV2Response:
        loop = asyncio.get_running_loop()
        gate_lead_seconds = min(
            DISCORD_INGRESS_SDK_GATE_LEAD_SECONDS,
            timeout_seconds / 2,
        )
        gate_timer = loop.call_later(
            timeout_seconds - gate_lead_seconds,
            gate.cancel,
        )
        try:
            async with asyncio.timeout(timeout_seconds):
                gate.raise_if_cancelled()
                return await accept()
        except IngressExecutionDeadlineExceeded, TimeoutError:
            raise DiscordIngressDeadlineExceeded from None
        finally:
            gate_timer.cancel()
            gate.cancel()


_handler: DiscordIngressLambda | None = None
_first_invocation = True


def lambda_handler(event: object, context: object) -> dict[str, object]:
    """AWS entrypoint with entry-time budgeting and content-free failure telemetry."""

    started_ns = time.monotonic_ns()
    timings = _IngressStageTimings(started_ns=started_ns)
    invocation_kind = _consume_invocation_kind(os.environ)
    received_at = SystemClock().now()
    request_id = _request_id(context)
    try:
        if not isinstance(event, Mapping) or any(not isinstance(key, str) for key in event):
            LOGGER.error(
                "discord_ingress_failure category=invalid_event request_id=%s",
                request_id,
            )
            with timings.measure("response_build"):
                return ingress_unavailable_response().as_event()
        return _get_handler().handle(
            cast(Mapping[str, object], event),
            received_at=received_at,
            timings=timings,
        )
    except DiscordVerifiedIngressFailure as error:
        LOGGER.error(
            "discord_ingress_failure category=%s request_id=%s",
            error.category,
            request_id,
        )
        with timings.measure("response_build"):
            return verified_ingress_unavailable_response().as_event()
    except Exception as error:
        LOGGER.error(
            "discord_ingress_failure category=%s request_id=%s",
            _failure_category(error),
            request_id,
        )
        with timings.measure("response_build"):
            return ingress_unavailable_response().as_event()
    finally:
        LOGGER.info(
            "discord_ingress_timing invocation_kind=%s duration_ms=%d "
            "boundary_ms=%d application_prepare_ms=%d durable_acceptance_ms=%d "
            "response_build_ms=%d",
            invocation_kind,
            timings.total_ms(),
            timings.boundary_ms,
            timings.application_prepare_ms,
            timings.durable_acceptance_ms,
            timings.response_build_ms,
        )


def _consume_invocation_kind(environ: Mapping[str, str]) -> str:
    """Classify one restore/cold boundary without retaining request data."""

    global _first_invocation
    if not _first_invocation:
        return "warm"
    _first_invocation = False
    if environ.get("AWS_LAMBDA_INITIALIZATION_TYPE") == "snap-start":
        return "restore"
    return "cold"


def _get_handler() -> DiscordIngressLambda:
    global _handler
    if _handler is None:
        _handler = _build_handler(os.environ)
    return _handler


def _build_handler(environ: Mapping[str, str]) -> DiscordIngressLambda:
    settings = load_ingress_bootstrap_settings(environ)
    ssm = SsmParameterReader(
        client=create_ssm_client(region_name=settings.aws_region),
    )
    runtime = asyncio.run(load_ingress_runtime_settings(settings, ssm))
    # Prepare service clients before the SnapStart snapshot. No DynamoDB or Lambda requests
    # run here. Keep botocore's default refreshable Lambda credential provider.
    dynamodb = create_ingress_dynamodb_client(region_name=settings.aws_region)
    application = DiscordIngressApplication(
        runtime_config=runtime.discord,
        ingress=DynamoDbIngressRepository(client=dynamodb, table_name=settings.table_name),
        debates=DynamoDbDebateAuthorizationLookup(client=dynamodb, table_name=settings.table_name),
    )
    student_gacha = (
        StudentGachaInteractions(
            store=DynamoDbStudentGachaRepository(client=dynamodb, table_name=settings.table_name),
            config=runtime.discord,
        )
        if runtime.student_gacha_enabled
        else None
    )
    return DiscordIngressLambda(
        boundary=DiscordHttpBoundary(
            DiscordRequestVerifier(runtime.public_key_hex),
            student_gacha_verifier=(
                DiscordRequestVerifier(runtime.arona_public_key_hex)
                if runtime.arona_public_key_hex is not None
                else None
            ),
        ),
        application=lambda: application,
        clock=SystemClock(),
        voice_check=ActivityVoiceCheck(
            runtime.discord, create_activity_lambda_client(region_name=settings.aws_region)
        ),
        student_gacha=None if student_gacha is None else lambda: student_gacha,
    )


def _request_id(context: object) -> str:
    value = getattr(context, "aws_request_id", None)
    if not isinstance(value, str) or not value or len(value) > 128:
        return "unknown"
    return value


def _failure_category(error: Exception) -> str:
    if isinstance(error, DiscordIngressDeadlineExceeded):
        return "deadline_exceeded"
    if isinstance(error, (ParameterReadUnavailable, StartupConfigurationError)):
        return "configuration_unavailable"
    if isinstance(error, RepositoryUnavailable):
        return "repository_unavailable"
    if isinstance(error, RepositoryConflict):
        return "repository_state_conflict"
    return "internal_error"


def _initialize_for_lambda(environ: Mapping[str, str]) -> None:
    """Resolve configuration and build ingress applications before taking a snapshot."""

    global _handler
    if environ.get("AWS_LAMBDA_FUNCTION_NAME") and _handler is None:
        _handler = _build_handler(environ)


_initialize_for_lambda(os.environ)


__all__ = (
    "DISCORD_INGRESS_MAX_ACTIVE_SDK_CALL_SECONDS",
    "DISCORD_INGRESS_RESPONSE_MARGIN_SECONDS",
    "DISCORD_INGRESS_SDK_GATE_LEAD_SECONDS",
    "DISCORD_INGRESS_SOFT_DEADLINE_SECONDS",
    "DISCORD_INITIAL_RESPONSE_DEADLINE_SECONDS",
    "DiscordIngressDeadlineExceeded",
    "DiscordIngressLambda",
    "DiscordVerifiedIngressFailure",
    "lambda_handler",
)
