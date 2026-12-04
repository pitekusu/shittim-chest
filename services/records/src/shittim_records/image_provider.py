"""Shared client settings for Records image generation."""

import httpx2
from openai import (
    APIConnectionError,
    APIStatusError,
    APITimeoutError,
    DefaultHttpxClient,
    OpenAI,
    OpenAIError,
)
from shittim_chest.adapters.tls import create_public_tls_context

IMAGE_MODEL = "gpt-image-2.6-sunburst"


# Provider fields are untrusted: only known classifications may reach logs.
PROVIDER_CODES = frozenset(
    {
        "content_policy_violation",
        "moderation_blocked",
        "safety_violations",
        "invalid_image",
        "invalid_request_error",
        "model_not_found",
        "insufficient_quota",
        "rate_limit_exceeded",
        "billing_hard_limit_reached",
        "organization_verification_required",
        "invalid_api_key",
        "unsupported_parameter",
        "server_error",
        "image_generation_failed",
    }
)
PROVIDER_PARAMETERS = frozenset(
    {
        "image",
        "prompt",
        "model",
        "background",
        "size",
        "quality",
        "output_format",
        "complexity",
        "moderation",
        "n",
        "frame_count",
        "frame_duration_ms",
    }
)
PROVIDER_TYPES = frozenset(
    {
        "invalid_request_error",
        "image_generation_user_error",
        "rate_limit_error",
        "server_error",
        "authentication_error",
        "permission_error",
        "insufficient_quota",
    }
)


def provider_failure_fields(error: Exception) -> tuple[str, int | None, str, str, str]:
    category = "invalid_output"
    status = None
    code = "unclassified"
    parameter = "unclassified"
    error_type = "unclassified"
    if isinstance(error, APIStatusError):
        category = "api_status"
        status = error.status_code
        code = error.code if isinstance(error.code, str) and error.code in PROVIDER_CODES else code
        parameter = (
            error.param
            if isinstance(error.param, str) and error.param in PROVIDER_PARAMETERS
            else parameter
        )
        error_type = (
            error.type
            if isinstance(error.type, str) and error.type in PROVIDER_TYPES
            else error_type
        )
    elif isinstance(error, APITimeoutError):
        category = "timeout"
    elif isinstance(error, APIConnectionError):
        category = "connection"
    elif isinstance(error, OpenAIError):
        category = "sdk_error"
    return category, status, code, parameter, error_type


def create_records_image_client(api_key: str) -> OpenAI:
    return OpenAI(
        http_client=DefaultHttpxClient(verify=create_public_tls_context()),
        api_key=api_key,
        max_retries=0,
        timeout=httpx2.Timeout(120, connect=5, write=30, pool=5),
    )
