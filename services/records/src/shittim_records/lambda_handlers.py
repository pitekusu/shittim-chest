"""AWS Lambda entry points for Records projection, rankings, auth, and reads."""

from __future__ import annotations

import json
import logging
import os
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from functools import cache, partial
from typing import TYPE_CHECKING, Any

import boto3
import httpx
from botocore.exceptions import ClientError

if TYPE_CHECKING:
    from mypy_boto3_dynamodb.client import DynamoDBClient
    from mypy_boto3_ssm.client import SSMClient

from shittim_chest.adapters.aws import SsmParameterReader
from shittim_chest.adapters.discord import create_discord_status_http_client
from shittim_chest.adapters.dynamodb.codec import unmarshal_item
from shittim_chest.domain import DebateId
lazy from shittim_chest.adapters.openai.prompts import LEGACY_RUNTIME_SYSTEM_PROMPT

from shittim_records.adapters import (
    AffectionProjectionRepository,
    ArchiveRepository,
    ConfigurationRepository,
    SourceDebateRepository,
    StatisticsRepository,
)
from shittim_records.admin import AdminAuthorizer, AdminPromptService
from shittim_records.admin_adapters import (
    AdminSecurityConfigurationRepository,
    DynamoPromptAuditStore,
    SsmLegacyPromptSource,
    SsmPromptRevisionStore,
)
from shittim_records.admin_http import AdminConfigHttpController, AdminStatusHttpController
from shittim_records.admin_status import AdminStatusService
from shittim_records.admin_status_adapters import (
    ADMIN_STATUS_BUDGET_NAMES,
    ADMIN_STATUS_FUNCTION_NAMES,
    ADMIN_STATUS_PARAMETER_NAMES,
    ADMIN_STATUS_STACK_NAMES,
    AwsAdminStatusConfiguration,
    AwsAdminStatusSource,
)
from shittim_records.auth_adapters import DynamoAuthStore
from shittim_records.cost_adapters import (
    AwsCostExplorerSource,
    CostConfigurationRepository,
    DynamoCostLedgerStore,
    FrankfurterRateSource,
    OpenAICostSource,
)
from shittim_records.costs import CostCollectionFailed, CostCollectionService
from shittim_records.inspector_translations import (
    InspectorTranslationService,
    InspectorTranslationUnavailable,
)
from shittim_records.lambda_support import (
    S3_SDK_CONFIG,
    SDK_CONFIG,
    content_free_http_failure,
)
from shittim_records.lambda_support import environment as _environment
from shittim_records.lambda_support import regional_s3_client as _regional_s3_client
from shittim_records.memorial import (
    MemorialAuthorizer,
    MemorialGenerationService,
    MemorialService,
)
from shittim_records.memorial_http import MemorialHttpController
from shittim_records.ogp_adapters import LambdaPreviewPreparer
from shittim_records.projector import (
    LEGACY_AFFECTION_SCHEMA_VERSION,
    OPAQUE_AFFECTION_SCHEMA_VERSIONS,
    AffectionProjectorService,
    BackfillService,
    ProjectorService,
)
from shittim_records.ranking_adapters import DynamoRankingSnapshotStore, DynamoRankingSource
from shittim_records.rankings import RankingService
from shittim_records.record_link_adapters import (
    DiscordRecordLinkGatewayFactory,
    DynamoRecordLinkNotificationStore,
)
from shittim_records.record_link_notifications import RecordLinkNotificationService
lazy from shittim_records.inspector_translation_adapters import (
    AwsInspectorDescriptionSource,
    DynamoInspectorTranslationStore,
    InspectorTranslationConfigurationRepository,
    OpenAIInspectorSummaryTranslator,
)
lazy from shittim_records.memorial_adapters import (
    MEMORIAL_PARTICIPANT_REFERENCE_ASSET_KEYS,
    DynamoMemorialRepository,
    DynamoRecentQuestionSource,
    MemorialConfigurationRepository,
    MemorialSecurityConfigurationRepository,
    OpenAIMemorialContentGenerator,
    S3MemorialAssetStore,
    SqsMemorialJobQueue,
)
lazy from shittim_records.mobile_notification_adapters import SqsMobileNotificationQueue
lazy from shittim_records.spend_notice import check_spend, notice_pending

if TYPE_CHECKING:
    from shittim_records.gallery_projection import GalleryProjector

LOGGER = logging.getLogger(__name__)
LOGGER.setLevel(logging.INFO)
HTTPX_LOGGER = logging.getLogger("httpx")

_PROJECTOR: ProjectorService | None = None
_AFFECTION_PROJECTOR: AffectionProjectorService | None = None
_GALLERY_PROJECTOR: GalleryProjector | None = None
_BACKFILL: BackfillService | None = None
_RANKING: RankingService | None = None
_COSTS: CostCollectionService | None = None
_INSPECTOR_TRANSLATIONS: InspectorTranslationService | None = None
_ADMIN_CONFIG_CONTROLLER: AdminConfigHttpController | None = None
_ADMIN_STATUS_CONTROLLER: AdminStatusHttpController | None = None
_MEMORIAL_API_CONTROLLER: MemorialHttpController | None = None
_MEMORIAL_WORKER: MemorialGenerationService | None = None


def projector_handler(event: Mapping[str, Any], _context: object) -> dict[str, object]:
    """Handle one DynamoDB Streams batch using partial batch failures."""

    HTTPX_LOGGER.setLevel(logging.WARNING)
    failures: list[dict[str, str]] = []
    created = 0
    skipped = 0
    for record in event.get("Records", []):
        sequence_number = _stream_sequence_number(record)
        try:
            gallery_image = _gallery_stream_image(record)
            if gallery_image is not None:
                result = _gallery_projector_service().project_result(unmarshal_item(gallery_image))
                if result.created:
                    created += 1
                else:
                    skipped += 1
                continue
            target, partition_key = _projection_target(record)
            if target == "skip":
                skipped += 1
                continue
            if target == "debate":
                result = _projector_service().project_partition(
                    partition_key, now=datetime.now(UTC)
                )
            else:
                result = _affection_projector_service().project_partition(partition_key)
            if result.created:
                created += 1
            else:
                skipped += 1
        except Exception as error:
            failures.append({"itemIdentifier": sequence_number})
            _log(
                event="records_projection_failed",
                **_projection_failure_fields(error),
            )
    _log(
        event="records_projection_batch",
        received=len(event.get("Records", [])),
        created=created,
        skipped=skipped,
        failed=len(failures),
    )
    return {"batchItemFailures": failures}


def illustration_handler(event: Mapping[str, Any], _context: object) -> dict[str, object]:
    """Publish a validated completed debate after its single illustration attempt."""
    for name in ("httpx", "httpx2", "httpcore", "openai", "boto3", "botocore"):
        logging.getLogger(name).setLevel(logging.WARNING)
    failures = []
    for job in event["Records"]:
        try:
            partition_key = job["body"]
            debate_id = DebateId.parse(partition_key.removeprefix("DEBATE#"))
            if f"DEBATE#{debate_id}" != partition_key:
                raise ValueError("invalid illustration job")
            receives = int(job["attributes"]["ApproximateReceiveCount"])
            _projector_service().project_partition(
                partition_key, now=datetime.now(UTC), last_art_attempt=receives >= 4
            )
        except Exception:
            _log(event="winner_illustration_publication_failed")
            failures.append({"itemIdentifier": job["messageId"]})
    return {"batchItemFailures": failures}


def backfill_handler(event: Mapping[str, Any], context: object) -> dict[str, object]:
    """Run one content-free dry-run or apply backfill page."""

    mode = event.get("mode", "dry-run")
    if mode not in {"dry-run", "apply"}:
        raise ValueError("backfill mode must be dry-run or apply")
    target = event.get("target", "records")
    if target not in {"records", "student-gacha", "follow-up-sources"}:
        raise ValueError("backfill target is invalid")
    page_limit = event.get("page_limit", 25 if target == "student-gacha" else 100)
    if isinstance(page_limit, bool) or not isinstance(page_limit, int):
        raise ValueError("backfill page limit must be an integer")
    if target == "student-gacha":
        cursor = event.get("cursor")
        if cursor is not None and not isinstance(cursor, str):
            raise ValueError("gallery backfill cursor is invalid")
        page = _gallery_projector_service().backfill_page(
            apply=mode == "apply",
            limit=page_limit,
            cursor=cursor,
            deadline=_lambda_deadline(context, now=datetime.now(UTC)),
        )
        _log(
            event="records_gallery_backfill_page",
            mode=mode,
            **{key: value for key, value in page.items() if key != "next_cursor"},
        )
        return {"target": target, "mode": mode, **page}
    service = (
        _follow_up_backfill_service() if target == "follow-up-sources" else _backfill_service()
    )
    result = service.run_page(
        apply=mode == "apply",
        now=datetime.now(UTC),
        page_limit=page_limit,
    )
    response = {
        "mode": mode,
        "candidates": result.candidates,
        "validated": result.validated,
        "projected": result.projected,
        "skipped": result.skipped,
        "complete": result.complete,
    }
    _log(event="records_backfill_page", **response)
    return response


def ranking_handler(_event: Mapping[str, Any], _context: object) -> dict[str, object]:
    """Recompute both ranking snapshots without logging identity data."""

    result = _ranking_service().refresh(now=datetime.now(UTC))
    response = {
        "archive_count": result.archive_count,
        "win_entries": len(result.wins),
        "request_entries": len(result.requests),
    }
    if hasattr(result, "affection_profile_count"):
        response["affection_profiles"] = result.affection_profile_count
    _log(event="records_rankings_refreshed", **response)
    return response


def cost_handler(event: Mapping[str, Any], _context: object) -> dict[str, object]:
    """Collect one bounded provider mode without logging amounts or identifiers."""

    mode = event.get("mode")
    if mode not in {"aws_fx", "openai", "openai_spend"}:
        raise ValueError("invalid cost collection mode")
    HTTPX_LOGGER.setLevel(logging.WARNING)
    if mode == "openai_spend":
        return _check_openai_spend()
    try:
        summaries = _cost_service().refresh(mode=mode, now=datetime.now(UTC))
    except CostCollectionFailed as error:
        _log(
            event="records_cost_collection_failed",
            mode=mode,
            succeeded_sources=len(error.summaries),
            failed_sources=len(error.failures),
            failure_codes=sorted(failure.code for failure in error.failures),
        )
        raise
    response = {
        "mode": mode,
        "sources": len(summaries),
        "windows": sum(summary.windows for summary in summaries),
        "days": sum(summary.days for summary in summaries),
        "complete": all(summary.initial_complete for summary in summaries),
    }
    _log(event="records_cost_collection_completed", **response)
    return response


def inspector_translation_handler(_event: Mapping[str, Any], _context: object) -> dict[str, object]:
    """Translate a bounded set of unseen Inspector descriptions without logging content."""

    try:
        summary = _inspector_translation_service().refresh(now=datetime.now(UTC))
    except InspectorTranslationUnavailable as error:
        _log(
            event="records_inspector_translation_failed",
            failure_code=error.code,
        )
        raise InspectorTranslationUnavailable(error.code) from None
    response = {
        "discovered": summary.discovered,
        "cached": summary.cached,
        "translated": summary.translated,
        "remaining": summary.remaining,
    }
    _log(event="records_inspector_translation_completed", **response)
    return response


def admin_config_handler(event: Mapping[str, Any], _context: object) -> dict[str, Any]:
    """Handle authenticated prompt configuration without logging request content."""

    try:
        return _admin_config_controller().handle(event, now=datetime.now(UTC))
    except Exception as error:
        return content_free_http_failure(
            event,
            code="PROMPT_CONFIGURATION_UNAVAILABLE",
            log_event="records_admin_config_request_failed",
            error=error,
            logger=LOGGER,
        )


def admin_status_handler(event: Mapping[str, Any], _context: object) -> dict[str, Any]:
    """Handle authenticated, sanitized read-only AWS status requests."""

    try:
        return _admin_status_controller().handle(event, now=datetime.now(UTC))
    except Exception as error:
        return content_free_http_failure(
            event,
            code="ADMIN_STATUS_UNAVAILABLE",
            log_event="records_admin_status_request_failed",
            error=error,
            logger=LOGGER,
        )


def memorial_api_handler(event: Mapping[str, Any], _context: object) -> dict[str, Any]:
    """Handle owner-bound Memorial Lobby operations without logging private content."""

    try:
        return _memorial_api_controller().handle(event, now=datetime.now(UTC))
    except Exception as error:
        return content_free_http_failure(
            event,
            code="MEMORIAL_UNAVAILABLE",
            log_event="records_memorial_api_request_failed",
            error=error,
            logger=LOGGER,
        )


def memorial_worker_handler(
    event: Mapping[str, Any],
    context: object,
) -> dict[str, list[dict[str, str]]]:
    """Process Memorial SQS jobs with partial failures and content-free telemetry."""

    records = event.get("Records", [])
    if not isinstance(records, list):
        raise ValueError("Memorial SQS event records are invalid")
    failures: list[dict[str, str]] = []
    processed = 0
    skipped = 0
    for raw_record in records:
        message_id = _memorial_message_id(raw_record)
        try:
            requester_key, cycle, receive_count = _memorial_job(raw_record)
            started_at = datetime.now(UTC)
            result = _memorial_worker_service().process(
                requester_key=requester_key,
                cycle=cycle,
                receive_count=receive_count,
                now=started_at,
                deadline=_lambda_deadline(context, now=started_at),
            )
            if result is None:
                skipped += 1
            else:
                processed += 1
        except Exception as error:
            failures.append({"itemIdentifier": message_id})
            _log(
                event="records_memorial_generation_failed",
                error_type=type(error).__name__,
            )
    _log(
        event="records_memorial_generation_completed",
        records=len(records),
        processed=processed,
        skipped=skipped,
        failed=len(failures),
    )
    return {"batchItemFailures": failures}


def _lambda_deadline(context: object, *, now: datetime) -> datetime:
    remaining_time = getattr(context, "get_remaining_time_in_millis", None)
    if not callable(remaining_time):
        raise ValueError("Lambda remaining time is unavailable")
    remaining_milliseconds = remaining_time()
    if (
        isinstance(remaining_milliseconds, bool)
        or not isinstance(remaining_milliseconds, int)
        or remaining_milliseconds <= 0
    ):
        raise ValueError("Lambda remaining time is invalid")
    return now + timedelta(milliseconds=remaining_milliseconds)


def _projector_service() -> ProjectorService:
    global _PROJECTOR
    if _PROJECTOR is None:
        dynamodb = boto3.client("dynamodb")
        _PROJECTOR = _build_projector(
            dynamodb,
            boto3.client("ssm"),
            enable_record_link_notifications=True,
        )
    return _PROJECTOR


def _affection_projector_service() -> AffectionProjectorService:
    global _AFFECTION_PROJECTOR
    if _AFFECTION_PROJECTOR is None:
        dynamodb = boto3.client("dynamodb")
        ssm = boto3.client("ssm")
        _AFFECTION_PROJECTOR = AffectionProjectorService(
            source=SourceDebateRepository(dynamodb, _environment("SOURCE_TABLE_NAME")),
            statistics=AffectionProjectionRepository(
                dynamodb,
                _environment("STATISTICS_TABLE_NAME"),
            ),
            configuration=ConfigurationRepository(
                ssm,
                identity_hmac_parameter_name=_environment("IDENTITY_HMAC_PARAMETER_NAME"),
                presentation_parameter_name=_environment("PRESENTATION_PARAMETER_NAME"),
            ),
        )
    return _AFFECTION_PROJECTOR


def _backfill_service() -> BackfillService:
    global _BACKFILL
    if _BACKFILL is None:
        dynamodb = boto3.client("dynamodb")
        source = SourceDebateRepository(dynamodb, _environment("SOURCE_TABLE_NAME"))
        _BACKFILL = BackfillService(
            source=source,
            projector=_build_projector(dynamodb, boto3.client("ssm"), source=source),
            statistics=StatisticsRepository(
                dynamodb,
                _environment("STATISTICS_TABLE_NAME"),
            ),
        )
    return _BACKFILL


def _follow_up_backfill_service() -> BackfillService:
    dynamodb = boto3.client("dynamodb", config=SDK_CONFIG)
    source = SourceDebateRepository(dynamodb, _environment("SOURCE_TABLE_NAME"))
    return BackfillService(
        source=source,
        projector=_build_projector(dynamodb, boto3.client("ssm", config=SDK_CONFIG), source=source),
        statistics=StatisticsRepository(
            dynamodb, _environment("STATISTICS_TABLE_NAME"), follow_up_sources_only=True
        ),
        follow_up_sources_only=True,
    )


def _gallery_projector_service() -> GalleryProjector:
    global _GALLERY_PROJECTOR
    if _GALLERY_PROJECTOR is None:
        from shittim_records.auth_adapters import load_oauth_guild
        from shittim_records.gallery_projection import GalleryProjector

        guild_id = load_oauth_guild(
            boto3.client("ssm", config=SDK_CONFIG), _environment("OAUTH_CONFIG_PARAMETER_NAME")
        )
        _GALLERY_PROJECTOR = GalleryProjector(
            boto3.client("dynamodb", config=SDK_CONFIG),
            _regional_s3_client(),
            source_table_name=_environment("SOURCE_TABLE_NAME"),
            statistics_table_name=_environment("STATISTICS_TABLE_NAME"),
            media_bucket_name=_environment("MEDIA_BUCKET_NAME"),
            guild_id=guild_id,
        )
    return _GALLERY_PROJECTOR


def _ranking_service() -> RankingService:
    global _RANKING
    if _RANKING is None:
        dynamodb = boto3.client("dynamodb", config=SDK_CONFIG)
        _RANKING = RankingService(
            source=DynamoRankingSource(
                dynamodb,
                _environment("ARCHIVE_TABLE_NAME"),
                _environment("STATISTICS_TABLE_NAME"),
            ),
            store=DynamoRankingSnapshotStore(
                dynamodb,
                _environment("STATISTICS_TABLE_NAME"),
            ),
        )
    return _RANKING


def _check_openai_spend() -> dict[str, object]:
    try:
        client = boto3.client("dynamodb", config=SDK_CONFIG)
        now = datetime.now(UTC)
        reached = check_spend(_openai_cost_source(), client, _environment("SOURCE_TABLE_NAME"), now)
        if reached and notice_pending(client, _environment("STATISTICS_TABLE_NAME"), now):
            response = boto3.client("lambda", config=SDK_CONFIG).invoke(
                FunctionName=_environment("SPEND_NOTICE_FUNCTION_NAME"),
                InvocationType="Event",
                Payload=b"{}",
            )
            if payload := response.get("Payload"):
                payload.close()
            if response.get("StatusCode") != 202:
                raise RuntimeError("spend_notice_not_accepted")
    except Exception as error:
        _log(event="openai_spend_check_failed", category=type(error).__name__)
        raise RuntimeError("OPENAI_SPEND_CHECK_FAILED") from None
    return {"mode": "openai_spend", "reached": reached}


@cache
def _openai_cost_source() -> OpenAICostSource:
    return OpenAICostSource(
        httpx.Client(timeout=httpx.Timeout(5.0, connect=2.0, read=15.0), follow_redirects=False),
        CostConfigurationRepository(
            boto3.client("ssm", config=SDK_CONFIG),
            admin_key_parameter_name=_environment("OPENAI_ADMIN_KEY_PARAMETER_NAME"),
            project_id_parameter_name=_environment("OPENAI_PROJECT_ID_PARAMETER_NAME"),
        ),
    )


def _cost_service() -> CostCollectionService:
    global _COSTS
    if _COSTS is None:
        dynamodb = boto3.client("dynamodb", config=SDK_CONFIG)
        http = httpx.Client(timeout=httpx.Timeout(5.0, connect=2.0), follow_redirects=False)
        _COSTS = CostCollectionService(
            aws=AwsCostExplorerSource(
                boto3.client("ce", region_name="us-east-1", config=SDK_CONFIG)
            ),
            openai=_openai_cost_source(),
            exchange=FrankfurterRateSource(http),
            store=DynamoCostLedgerStore(
                dynamodb,
                _environment("STATISTICS_TABLE_NAME"),
            ),
        )
    return _COSTS


def _inspector_translation_service() -> InspectorTranslationService:
    global _INSPECTOR_TRANSLATIONS
    if _INSPECTOR_TRANSLATIONS is None:
        region = _environment("AWS_REGION")
        dynamodb = boto3.client("dynamodb", region_name=region, config=SDK_CONFIG)
        _INSPECTOR_TRANSLATIONS = InspectorTranslationService(
            source=AwsInspectorDescriptionSource(
                ecr=boto3.client("ecr", region_name=region, config=SDK_CONFIG),
                inspector=boto3.client("inspector2", region_name=region, config=SDK_CONFIG),
                repository_name=_environment("ECR_REPOSITORY_NAME"),
            ),
            translator=OpenAIInspectorSummaryTranslator(
                InspectorTranslationConfigurationRepository(
                    boto3.client("ssm", region_name=region, config=SDK_CONFIG),
                    _environment("INSPECTOR_TRANSLATION_API_KEY_PARAMETER_NAME"),
                )
            ),
            store=DynamoInspectorTranslationStore(
                dynamodb,
                _environment("STATISTICS_TABLE_NAME"),
            ),
        )
    return _INSPECTOR_TRANSLATIONS


def _admin_config_controller() -> AdminConfigHttpController:
    global _ADMIN_CONFIG_CONTROLLER
    if _ADMIN_CONFIG_CONTROLLER is None:
        dynamodb = boto3.client("dynamodb", config=SDK_CONFIG)
        ssm = boto3.client("ssm", config=SDK_CONFIG)
        _ADMIN_CONFIG_CONTROLLER = AdminConfigHttpController(
            authorizer=AdminAuthorizer(
                store=DynamoAuthStore(dynamodb, _environment("SESSION_TABLE_NAME")),
                configuration=_admin_security_configuration(ssm),
            ),
            prompts=AdminPromptService(
                revisions=SsmPromptRevisionStore(
                    ssm,
                    _environment("RUNTIME_PROMPTS_PARAMETER_ROOT"),
                ),
                legacy=SsmLegacyPromptSource(
                    ssm,
                    system_prompt=LEGACY_RUNTIME_SYSTEM_PROMPT,
                    persona_parameter_names=(
                        _environment("LEGACY_PERSONA_MODERATOR_PARAMETER_NAME"),
                        _environment("LEGACY_PERSONA_PARTICIPANT_A_PARAMETER_NAME"),
                        _environment("LEGACY_PERSONA_PARTICIPANT_B_PARAMETER_NAME"),
                        _environment("LEGACY_PERSONA_PARTICIPANT_C_PARAMETER_NAME"),
                    ),
                ),
                audit=DynamoPromptAuditStore(
                    dynamodb,
                    _environment("STATISTICS_TABLE_NAME"),
                ),
            ),
        )
    return _ADMIN_CONFIG_CONTROLLER


def _admin_status_controller() -> AdminStatusHttpController:
    global _ADMIN_STATUS_CONTROLLER
    if _ADMIN_STATUS_CONTROLLER is None:
        region = _environment("AWS_REGION")
        dynamodb = boto3.client("dynamodb", config=SDK_CONFIG)
        ssm = boto3.client("ssm", config=SDK_CONFIG)
        configuration = AwsAdminStatusConfiguration(
            aws_account_id=_environment("ADMIN_AWS_ACCOUNT_ID"),
            cluster_name=_environment("ECS_CLUSTER_NAME"),
            service_name=_environment("ECS_SERVICE_NAME"),
            container_name=_environment("ECS_CONTAINER_NAME"),
            ecr_repository_name=_environment("ECR_REPOSITORY_NAME"),
            runtime_stack_name=_environment("RUNTIME_STACK_NAME"),
            buckets={
                "web": _environment("WEB_BUCKET_NAME"),
                "media": _environment("MEDIA_BUCKET_NAME"),
                "release": _environment("RELEASE_BUNDLE_BUCKET_NAME"),
                "memorial_upload": _environment("MEMORIAL_UPLOAD_BUCKET_NAME"),
            },
            tables={
                "debate": _environment("SOURCE_TABLE_NAME"),
                "archive": _environment("ARCHIVE_TABLE_NAME"),
                "statistics": _environment("STATISTICS_TABLE_NAME"),
                "session": _environment("SESSION_TABLE_NAME"),
            },
            functions=ADMIN_STATUS_FUNCTION_NAMES,
            records_public_hostname=_environment("RECORDS_PUBLIC_HOSTNAME"),
            projector_dlq_url=_environment("PROJECTOR_DLQ_URL"),
            illustration_queue_url=_environment("ILLUSTRATION_QUEUE_URL"),
            memorial_generation_queue_url=_environment("MEMORIAL_GENERATION_QUEUE_URL"),
            memorial_generation_dlq_url=_environment("MEMORIAL_GENERATION_DLQ_URL"),
            momotalk_generation_queue_url=_environment("MOMOTALK_GENERATION_QUEUE_URL"),
            momotalk_generation_dlq_url=_environment("MOMOTALK_GENERATION_DLQ_URL"),
            mobile_push_queue_url=_environment("MOBILE_PUSH_QUEUE_URL"),
            mobile_push_dlq_url=_environment("MOBILE_PUSH_DLQ_URL"),
            stacks=ADMIN_STATUS_STACK_NAMES,
            static_parameters=ADMIN_STATUS_PARAMETER_NAMES,
            runtime_scheduler_name=_environment("RUNTIME_SCHEDULER_NAME"),
            sns_topic_arn=_environment("SNS_TOPIC_ARN"),
            signing_profile_name=_environment("SIGNING_PROFILE_NAME"),
            budgets=ADMIN_STATUS_BUDGET_NAMES,
            anomaly_subscription_name=_environment("COST_ANOMALY_SUBSCRIPTION_NAME"),
            alarm_prefix=_environment("ADMIN_ALARM_PREFIX"),
        )
        source = AwsAdminStatusSource(
            configuration=configuration,
            ecs=boto3.client("ecs", region_name=region, config=SDK_CONFIG),
            cloudformation=boto3.client(
                "cloudformation",
                region_name=region,
                config=SDK_CONFIG,
            ),
            ecr=boto3.client("ecr", region_name=region, config=SDK_CONFIG),
            inspector=boto3.client("inspector2", region_name=region, config=SDK_CONFIG),
            s3=_admin_status_s3_client(),
            dynamodb=dynamodb,
            lambda_client=boto3.client("lambda", region_name=region, config=SDK_CONFIG),
            cloudfront=boto3.client("cloudfront", region_name="us-east-1", config=SDK_CONFIG),
            acm=boto3.client("acm", region_name="us-east-1", config=SDK_CONFIG),
            sqs=boto3.client("sqs", region_name=region, config=SDK_CONFIG),
            apigateway=boto3.client("apigatewayv2", region_name=region, config=SDK_CONFIG),
            events=boto3.client("events", region_name=region, config=SDK_CONFIG),
            scheduler=boto3.client("scheduler", region_name=region, config=SDK_CONFIG),
            sns=boto3.client("sns", region_name=region, config=SDK_CONFIG),
            ssm=ssm,
            budgets=boto3.client("budgets", region_name="us-east-1", config=SDK_CONFIG),
            cost_explorer=boto3.client("ce", region_name="us-east-1", config=SDK_CONFIG),
            signer=boto3.client("signer", region_name=region, config=SDK_CONFIG),
            cloudwatch=boto3.client("cloudwatch", region_name=region, config=SDK_CONFIG),
            cloudwatch_global=boto3.client(
                "cloudwatch",
                region_name="us-east-1",
                config=SDK_CONFIG,
            ),
            cloudformation_global=boto3.client(
                "cloudformation",
                region_name="us-east-1",
                config=SDK_CONFIG,
            ),
            translations=DynamoInspectorTranslationStore(
                dynamodb,
                _environment("STATISTICS_TABLE_NAME"),
            ),
        )
        _ADMIN_STATUS_CONTROLLER = AdminStatusHttpController(
            authorizer=AdminAuthorizer(
                store=DynamoAuthStore(dynamodb, _environment("SESSION_TABLE_NAME")),
                configuration=_admin_security_configuration(ssm),
            ),
            status=AdminStatusService(source),
        )
    return _ADMIN_STATUS_CONTROLLER


def _memorial_api_controller() -> MemorialHttpController:
    global _MEMORIAL_API_CONTROLLER
    if _MEMORIAL_API_CONTROLLER is None:
        dynamodb = boto3.client("dynamodb", config=SDK_CONFIG)
        ssm = boto3.client("ssm", config=SDK_CONFIG)
        assets = S3MemorialAssetStore(
            _regional_s3_client(),
            upload_bucket_name=_environment("MEMORIAL_UPLOAD_BUCKET_NAME"),
            media_bucket_name=_environment("MEDIA_BUCKET_NAME"),
            participant_asset_keys=MEMORIAL_PARTICIPANT_REFERENCE_ASSET_KEYS,
        )
        _MEMORIAL_API_CONTROLLER = MemorialHttpController(
            authorizer=MemorialAuthorizer(
                store=DynamoAuthStore(dynamodb, _environment("SESSION_TABLE_NAME")),
                configuration=MemorialSecurityConfigurationRepository(
                    ssm,
                    session_key_parameter_name=_environment("SESSION_KEY_PARAMETER_NAME"),
                    oauth_parameter_name=_environment("OAUTH_CONFIG_PARAMETER_NAME"),
                ).load(),
            ),
            memorial=MemorialService(
                repository=DynamoMemorialRepository(
                    dynamodb,
                    source_table_name=_environment("SOURCE_TABLE_NAME"),
                    statistics_table_name=_environment("STATISTICS_TABLE_NAME"),
                ),
                assets=assets,
                queue=SqsMemorialJobQueue(
                    boto3.client("sqs", config=SDK_CONFIG),
                    _environment("MEMORIAL_GENERATION_QUEUE_URL"),
                ),
            ),
        )
    return _MEMORIAL_API_CONTROLLER


def _memorial_worker_service() -> MemorialGenerationService:
    global _MEMORIAL_WORKER
    if _MEMORIAL_WORKER is None:
        dynamodb = boto3.client("dynamodb", config=SDK_CONFIG)
        ssm = boto3.client("ssm", config=SDK_CONFIG)
        assets = S3MemorialAssetStore(
            _regional_s3_client(),
            upload_bucket_name=_environment("MEMORIAL_UPLOAD_BUCKET_NAME"),
            media_bucket_name=_environment("MEDIA_BUCKET_NAME"),
            participant_asset_keys=MEMORIAL_PARTICIPANT_REFERENCE_ASSET_KEYS,
        )
        configuration = MemorialConfigurationRepository(
            ssm,
            api_key_parameter_name=_environment("MEMORIAL_OPENAI_API_KEY_PARAMETER_NAME"),
            runtime_prompt_parameter_root=_environment("RUNTIME_PROMPTS_PARAMETER_ROOT"),
            legacy_persona_parameter_names={
                "participant-a": _environment("LEGACY_PERSONA_PARTICIPANT_A_PARAMETER_NAME"),
                "participant-b": _environment("LEGACY_PERSONA_PARTICIPANT_B_PARAMETER_NAME"),
                "participant-c": _environment("LEGACY_PERSONA_PARTICIPANT_C_PARAMETER_NAME"),
            },
        )
        _MEMORIAL_WORKER = MemorialGenerationService(
            repository=DynamoMemorialRepository(
                dynamodb,
                source_table_name=None,
                statistics_table_name=_environment("STATISTICS_TABLE_NAME"),
            ),
            assets=assets,
            questions=DynamoRecentQuestionSource(
                dynamodb,
                _environment("ARCHIVE_TABLE_NAME"),
            ),
            generator=OpenAIMemorialContentGenerator(
                configuration,
                participant_references=assets,
            ),
        )
    return _MEMORIAL_WORKER


def _admin_security_configuration(ssm: Any) -> Any:
    return AdminSecurityConfigurationRepository(
        ssm,
        identity_parameter_name=_environment("IDENTITY_HMAC_PARAMETER_NAME"),
        session_key_parameter_name=_environment("SESSION_KEY_PARAMETER_NAME"),
        oauth_parameter_name=_environment("OAUTH_CONFIG_PARAMETER_NAME"),
        admin_user_id_parameter_name=_environment("ADMIN_DISCORD_USER_ID_PARAMETER_NAME"),
    ).load()


def _memorial_message_id(record: object) -> str:
    if not isinstance(record, Mapping):
        raise ValueError("Memorial SQS record is invalid")
    value = record.get("messageId")
    if not isinstance(value, str) or not value or len(value) > 256:
        raise ValueError("Memorial SQS message identifier is invalid")
    return value


def _memorial_job(record: object) -> tuple[str, int, int]:
    if not isinstance(record, Mapping):
        raise ValueError("Memorial SQS record is invalid")
    body = record.get("body")
    attributes = record.get("attributes")
    if not isinstance(body, str) or len(body.encode()) > 512:
        raise ValueError("Memorial SQS job body is invalid")
    if not isinstance(attributes, Mapping):
        raise ValueError("Memorial SQS job attributes are invalid")
    try:
        payload = json.loads(body)
    except TypeError, ValueError, json.JSONDecodeError:
        raise ValueError("Memorial SQS job body is invalid") from None
    if not isinstance(payload, Mapping) or set(payload) != {"requesterKey", "cycle"}:
        raise ValueError("Memorial SQS job body is invalid")
    requester_key = payload.get("requesterKey")
    cycle = payload.get("cycle")
    receive_count = attributes.get("ApproximateReceiveCount")
    if (
        not isinstance(requester_key, str)
        or isinstance(cycle, bool)
        or not isinstance(cycle, int)
        or not 1 <= cycle <= 1_000_000_000
        or not isinstance(receive_count, str)
        or not receive_count.isdecimal()
        or str(int(receive_count)) != receive_count
        or not 1 <= int(receive_count) <= 1_000
    ):
        raise ValueError("Memorial SQS job body is invalid")
    return requester_key, cycle, int(receive_count)


def _build_projector(
    dynamodb: DynamoDBClient,
    ssm: SSMClient,
    *,
    source: SourceDebateRepository | None = None,
    enable_record_link_notifications: bool = False,
) -> ProjectorService:
    from shittim_records.illustration_jobs import illustration_queue, winner_illustrations

    statistics_table_name = _environment("STATISTICS_TABLE_NAME")
    queue = illustration_queue()
    record_link_notifications = (
        RecordLinkNotificationService(
            store=DynamoRecordLinkNotificationStore(
                dynamodb,
                statistics_table_name,
            ),
            gateway_factory=DiscordRecordLinkGatewayFactory(
                reader=SsmParameterReader(client=ssm),
                http_client=create_discord_status_http_client(),
                runtime_parameter_name=_environment("SHITTIM_RUNTIME_CONFIG_PARAMETER"),
                moderator_token_parameter_name=_environment("SHITTIM_MODERATOR_TOKEN_PARAMETER"),
            ),
            public_hostname=_environment("RECORDS_PUBLIC_HOSTNAME"),
            preview_preparer=LambdaPreviewPreparer(_environment("OGP_FUNCTION_NAME")),
            follow_ups_enabled=os.environ.get("RECORDS_DEBATE_FOLLOW_UPS_ENABLED") == "true",
        )
        if enable_record_link_notifications
        else None
    )
    illustrate = None
    if record_link_notifications is not None and "ILLUSTRATION_API_KEY_PARAMETER" in os.environ:
        illustrate = partial(
            winner_illustrations().prepare,
            announce_preparation=record_link_notifications.announce_preparation,
        )
    return ProjectorService(
        source=source or SourceDebateRepository(dynamodb, _environment("SOURCE_TABLE_NAME")),
        archive=ArchiveRepository(
            dynamodb,
            _environment("ARCHIVE_TABLE_NAME"),
            write_follow_up_sources=True,
            notification_table_name=(
                statistics_table_name if enable_record_link_notifications else None
            ),
        ),
        configuration=ConfigurationRepository(
            ssm,
            identity_hmac_parameter_name=_environment("IDENTITY_HMAC_PARAMETER_NAME"),
            presentation_parameter_name=_environment("PRESENTATION_PARAMETER_NAME"),
        ),
        illustration_start=queue.start,
        enqueue_illustration=queue.enqueue if enable_record_link_notifications else None,
        illustrate=illustrate,
        record_link_notifications=record_link_notifications,
        mobile_notifications=(
            SqsMobileNotificationQueue(
                boto3.client("sqs", config=SDK_CONFIG), _environment("MOBILE_PUSH_QUEUE_URL")
            )
            if enable_record_link_notifications
            else None
        ),
    )


def _completed_meta_partition(record: Mapping[str, Any]) -> str:
    if record.get("eventName") != "MODIFY":
        raise ValueError("projector accepts only MODIFY stream records")
    dynamodb = record.get("dynamodb")
    if not isinstance(dynamodb, Mapping):
        raise ValueError("stream record has no DynamoDB payload")
    image = dynamodb.get("NewImage")
    if not isinstance(image, Mapping):
        raise ValueError("stream record has no new image")
    expected = {
        "record_type": "debate_meta",
        "current_phase": "completed",
    }
    for field, expected_value in expected.items():
        value = image.get(field)
        if not isinstance(value, Mapping) or value.get("S") != expected_value:
            raise ValueError("stream record is not a completed debate metadata update")
    key = image.get("PK")
    if not isinstance(key, Mapping) or not isinstance(key.get("S"), str):
        raise ValueError("stream record has no source partition key")
    partition_key = key["S"]
    if not partition_key.startswith("DEBATE#"):
        raise ValueError("stream record partition is not a debate")
    return partition_key


def _projection_target(record: Mapping[str, Any]) -> tuple[str, str]:
    dynamodb = record.get("dynamodb")
    if not isinstance(dynamodb, Mapping):
        raise ValueError("stream record has no DynamoDB payload")
    if record.get("eventName") == "REMOVE":
        if _is_legacy_affection_profile_key(dynamodb.get("Keys")):
            return "skip", ""
        raise ValueError("stream remove record is not an obsolete affection profile")
    image = dynamodb.get("NewImage")
    if not isinstance(image, Mapping):
        raise ValueError("stream record has no new image")
    record_type = image.get("record_type")
    raw_type = record_type.get("S") if isinstance(record_type, Mapping) else None
    if raw_type == "debate_meta":
        return "debate", _completed_meta_partition(record)
    if raw_type != "affection_profile" or record.get("eventName") not in {"INSERT", "MODIFY"}:
        raise ValueError("stream record is not projectable")
    current_schema = image.get("schema_version")
    sk = image.get("SK")
    pk = image.get("PK")
    if (
        not isinstance(current_schema, Mapping)
        or current_schema.get("N")
        not in {
            str(LEGACY_AFFECTION_SCHEMA_VERSION),
            *(str(version) for version in OPAQUE_AFFECTION_SCHEMA_VERSIONS),
        }
        or not isinstance(sk, Mapping)
        or sk.get("S") != "PROFILE"
        or not isinstance(pk, Mapping)
        or not isinstance(pk.get("S"), str)
        or not pk["S"].startswith("AFFECTION#REQUESTER#")
    ):
        raise ValueError("stream affection profile identity is invalid")
    return "affection", pk["S"]


def _gallery_stream_image(record: Mapping[str, Any]) -> dict[str, Any] | None:
    if record.get("eventName") != "INSERT":
        return None
    dynamodb = record.get("dynamodb")
    if not isinstance(dynamodb, Mapping):
        return None
    keys = dynamodb.get("Keys")
    if not isinstance(keys, Mapping):
        return None
    for name, prefix in (("PK", "GACHA#GUILD#"), ("SK", "RESULT#")):
        attribute = keys.get(name)
        key = attribute.get("S") if isinstance(attribute, Mapping) else None
        if not isinstance(key, str) or not key.startswith(prefix):
            return None
    image = dynamodb.get("NewImage")
    if not isinstance(image, dict) or any(image.get(name) != keys[name] for name in ("PK", "SK")):
        raise ValueError("gallery_stream_image_invalid")
    return image


def _is_legacy_affection_profile_key(keys: object) -> bool:
    if not isinstance(keys, Mapping):
        return False
    pk = keys.get("PK")
    sk = keys.get("SK")
    if (
        not isinstance(pk, Mapping)
        or not isinstance(pk.get("S"), str)
        or not isinstance(sk, Mapping)
        or sk.get("S") != "PROFILE"
    ):
        return False
    prefix = "AFFECTION#REQUESTER#"
    partition_key = pk["S"]
    requester_id = partition_key.removeprefix(prefix)
    return (
        partition_key.startswith(prefix)
        and 17 <= len(requester_id) <= 20
        and requester_id.isascii()
        and requester_id.isdigit()
    )


def _required_text(record: Mapping[str, Any], field: str) -> str:
    value = record.get(field)
    if not isinstance(value, str) or not value:
        raise ValueError(f"stream record has no {field}")
    return value


def _stream_sequence_number(record: Mapping[str, Any]) -> str:
    dynamodb = record.get("dynamodb")
    if not isinstance(dynamodb, Mapping):
        raise ValueError("stream record has no DynamoDB payload")
    value = dynamodb.get("SequenceNumber")
    if not isinstance(value, str) or not value:
        raise ValueError("stream record has no sequence number")
    return value


def _projection_failure_fields(error: Exception) -> dict[str, object]:
    fields: dict[str, object] = {"error_type": type(error).__name__}
    if not isinstance(error, ClientError):
        return fields
    raw_code = error.response.get("Error", {}).get("Code")
    fields["client_error_code"] = (
        raw_code
        if isinstance(raw_code, str) and raw_code.isascii() and raw_code.isalnum()
        else "unknown"
    )
    raw_reasons = error.response.get("CancellationReasons")
    if isinstance(raw_reasons, list):
        reason_codes = [
            code
            for reason in raw_reasons
            if isinstance(reason, Mapping)
            and isinstance((code := reason.get("Code")), str)
            and code.isascii()
            and code.isalnum()
        ]
        if reason_codes:
            fields["cancellation_reason_codes"] = reason_codes
    return fields


def _admin_status_s3_client() -> Any:
    region = _environment("AWS_REGION")
    return boto3.client(
        "s3",
        region_name=region,
        config=S3_SDK_CONFIG,
    )


def _log(**fields: object) -> None:
    LOGGER.info(json.dumps(fields, sort_keys=True, separators=(",", ":")))
