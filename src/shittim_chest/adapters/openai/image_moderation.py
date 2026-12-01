"""Allowlist structured image moderation diagnostics supplied by OpenAI."""

_CATEGORIES = {"harassment", "self-harm", "sexual", "violence"}


def read_image_moderation_details(body: object) -> tuple[str, set[str]]:
    details = body.get("moderation_details") if isinstance(body, dict) else None
    if not isinstance(details, dict):
        return "unknown", set()

    stage = details.get("moderation_stage")
    if not isinstance(stage, str) or stage not in {"input", "output"}:
        stage = "unknown"
    categories = details.get("categories")
    known_categories = (
        {item for item in categories if isinstance(item, str) and item in _CATEGORIES}
        if isinstance(categories, list)
        else set()
    )
    return stage, known_categories
