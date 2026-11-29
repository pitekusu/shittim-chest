"""Shared client settings for Records image generation."""

import httpx2
from openai import DefaultHttpxClient, OpenAI
from shittim_chest.adapters.tls import create_public_tls_context

IMAGE_MODEL = "gpt-image-2.6-sunburst"


def create_records_image_client(api_key: str) -> OpenAI:
    return OpenAI(
        http_client=DefaultHttpxClient(verify=create_public_tls_context()),
        api_key=api_key,
        max_retries=0,
        timeout=httpx2.Timeout(120, connect=5, write=30, pool=5),
    )
