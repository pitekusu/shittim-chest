"""Preview boundaries use fictional data and never invoke Discord or live AWS."""

from __future__ import annotations

import asyncio
import base64
from dataclasses import replace
from datetime import datetime
from io import BytesIO
from pathlib import Path
from typing import Any

import boto3
import pytest
import regex
from botocore.stub import Stubber
from PIL import Image, ImageChops

from shittim_records.ogp import RecordPreview, preview_text
from shittim_records.ogp_adapters import (
    META_ATTRIBUTES,
    PROFILE_ATTRIBUTES,
    AwsPreviewStore,
    LambdaPreviewPreparer,
)
from shittim_records.ogp_http import PreviewService
from shittim_records.ogp_render import ASSETS, PreviewRenderer

ROOT = Path(__file__).resolve().parents[3]
ORIGIN = "https://shittim.pitekusu.dev"
PREVIEW = RecordPreview(
    "a" * 43,
    "架空の相談 <script>alert(1)</script>",
    "架空の依頼者",
    datetime.fromisoformat("2026-09-08T16:00:00+00:00"),
)


class MemoryStore:
    def __init__(self) -> None:
        self.images: dict[str, bytes] = {}
        self.fail = False
        self.value: RecordPreview | None = PREVIEW

    def preview(self, record_id: str) -> RecordPreview | None:
        if self.fail:
            raise RuntimeError("must not be returned")
        return self.value if record_id == PREVIEW.record_id else None

    def index_html(self) -> str:
        return (ROOT / "apps/records-web/index.html").read_text()

    def cached_image(self, key: str) -> bytes | None:
        return self.images.get(key)

    def save_image(self, key: str, image: bytes) -> bytes:
        return self.images.setdefault(key, image)

    def avatar(self, key: str) -> bytes | None:
        return None


class CountingRenderer:
    def __init__(self) -> None:
        self.calls = 0

    def render(self, preview: RecordPreview, avatar: bytes | None = None) -> bytes:
        self.calls += 1
        return b"test-png"


def request(path: str, method: str = "GET") -> dict[str, Any]:
    return {"rawPath": path, "requestContext": {"http": {"method": method}}}


def test_public_html_escapes_preview_preserves_spa_assets_and_png_is_cached() -> None:
    store, renderer = MemoryStore(), CountingRenderer()
    service = PreviewService(store, renderer, ORIGIN)
    response = service.handle(request(f"/records/{PREVIEW.record_id}"))
    html = response["body"]
    assert response["statusCode"] == 200
    assert response["headers"]["X-Robots-Tag"] == "noindex, nofollow"
    assert html.count('property="og:image"') == 1
    assert html.count('property="og:image:secure_url"') == 1
    assert html.count("Shittim Chest Archive。") == 2
    assert html.count("シッテムの箱 議事録") >= 3
    assert "THE SHITTIM" not in html
    assert html.count('rel="canonical"') == 1
    assert html.count("<title>") == 1
    assert "&lt;script&gt;" in html and "<script>alert" not in html
    assert "/src/main.tsx" in html and 'id="root"' in html
    assert ORIGIN + PREVIEW.image_path in html
    assert "2026年9月9日" in html
    assert "requester_key" not in html and "initialOpinions" not in html
    assert renderer.calls == 0  # Old records are lazy; HTML does not render images.
    image = service.handle(request(PREVIEW.image_path))
    assert base64.b64decode(image["body"]) == b"test-png"
    assert image["headers"]["Content-Type"] == "image/png"
    assert "immutable" in image["headers"]["Cache-Control"]
    assert service.handle(request(PREVIEW.image_path, "HEAD"))["body"] == ""
    assert renderer.calls == 1
    assert service.handle({"recordId": PREVIEW.record_id}) == {"prepared": True}
    assert renderer.calls == 1
    assert service.handle(request(f"/records/{PREVIEW.record_id}", "HEAD"))["body"] == ""


@pytest.mark.parametrize("denied", [False, True])
def test_preparer_waits_for_generation_and_reports_access_denial_without_provider_details(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, denied: bool
) -> None:
    client = boto3.client(
        "lambda",
        region_name="ap-northeast-1",
        aws_access_key_id="testing",
        aws_secret_access_key="testing",  # noqa: S106 - offline Stubber credentials.
    )

    def create_client(*args: object, **kwargs: Any) -> Any:
        assert kwargs["config"].read_timeout == 19
        return client

    monkeypatch.setattr("shittim_records.ogp_adapters.boto3.client", create_client)
    body = BytesIO(b'{"prepared": true}')
    with Stubber(client) as stub:
        expected = {
            "FunctionName": "preview:live",
            "InvocationType": "RequestResponse",
            "Payload": ('{"recordId": "' + PREVIEW.record_id + '"}').encode(),
        }
        if denied:
            stub.add_client_error(
                "invoke",
                service_error_code="AccessDeniedException",
                service_message="private-provider-detail",
                http_status_code=403,
                expected_params=expected,
            )
        else:
            stub.add_response("invoke", {"StatusCode": 200, "Payload": body}, expected)
        preparer = LambdaPreviewPreparer("preview:live")
        if denied:
            with pytest.raises(ValueError, match="preview preparation unavailable") as caught:
                asyncio.run(preparer.prepare(PREVIEW.record_id))
            assert "preview_preparation_access_denied" in caplog.text
            assert "private-provider-detail" not in caplog.text + str(caught.value)
        else:
            assert asyncio.run(preparer.prepare(PREVIEW.record_id)) is None
            assert body.closed
        stub.assert_no_pending_responses()


def test_failure_falls_back_without_long_caching_or_internal_http_route() -> None:
    store = MemoryStore()
    service = PreviewService(store, CountingRenderer(), ORIGIN)
    store.fail = True
    response = service.handle(request(f"/records/{PREVIEW.record_id}"))
    assert "must not be returned" not in response["body"]
    assert "archive-og" in response["body"]
    assert response["headers"]["Cache-Control"] == "no-store"
    response = service.handle(request(PREVIEW.image_path))
    assert response["statusCode"] == 302
    assert response["headers"]["Location"].startswith(ORIGIN + "/assets/")
    assert response["headers"]["Cache-Control"] == "no-store"
    assert service.handle({"recordId": PREVIEW.record_id}) == {"prepared": False}
    assert service.handle({"recordId": PREVIEW.record_id, "question": "injected"}) == {
        "prepared": False
    }
    assert service.handle(request("/prepare", "POST"))["statusCode"] == 404


def test_versions_bind_display_information_and_reject_unknown_version_generation() -> None:
    store, renderer = MemoryStore(), CountingRenderer()
    service = PreviewService(store, renderer, ORIGIN)
    assert service.image(PREVIEW.record_id, "0" * 32) is None
    assert renderer.calls == 0
    for changes in (
        {"question": "別の架空の相談"},
        {"requester_name": "別名"},
        {"avatar_key": "requesters/new/avatar.webp"},
    ):
        assert replace(PREVIEW, **changes).version != PREVIEW.version
    assert preview_text("e\u0301" * 200, 160).endswith("e\u0301…")


def test_cached_previous_template_survives_the_new_image_version(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store, renderer = MemoryStore(), CountingRenderer()
    service = PreviewService(store, renderer, ORIGIN)
    with monkeypatch.context() as old:
        old.setattr("shittim_records.ogp.TEMPLATE_VERSION", "record-preview-v4")
        previous_path = PREVIEW.image_path
        store.images[PREVIEW.cache_key] = b"original"
    assert previous_path != PREVIEW.image_path
    assert base64.b64decode(service.handle(request(previous_path))["body"]) == b"original"
    assert renderer.calls == 0
    assert base64.b64decode(service.handle(request(PREVIEW.image_path))["body"]) == b"test-png"
    assert renderer.calls == 1
    assert len(store.images) == 2


def test_question_preserves_phrases_units_and_a_readable_last_line() -> None:
    renderer = PreviewRenderer(assets=ROOT / "apps/records-web/src/assets/fonts")
    size, lines = renderer.question("図書室に一冊だけ贈るなら、どんな本を選びますか？")  # noqa: RUF001
    assert size == 51
    assert lines == ["図書室に一冊だけ贈るなら、", "どんな本を選びますか？"]  # noqa: RUF001
    for text, phrase in (
        ("「星空観察会」を12月24日に開くなら、準備は何から始めようか。", "12月24日"),
        ("学園祭のライブをWebで配信するなら、Wi-Fiと5Gのどちらが安心か。", "Wi-Fi"),
        ("こどもたちが「これは、なんだろう？」とわくわくする本ってどんな本？", "わくわく"),  # noqa: RUF001
    ):
        size, lines = renderer.question(text)
        assert "".join(lines) == text
        assert any(phrase in line for line in lines)
        assert all(renderer.width(line, size) <= 667 for line in lines)
        assert len(lines[-1]) > 1
    size, lines = renderer.question("放課後に読む本を図書室で一緒に探す。" * 8)
    assert size == 42 and len(lines) == 4
    assert lines[-1].endswith("…") and len(lines[-1]) > 1
    assert renderer.question("「" * 140)[1] == ["…"]


def test_record_artwork_preserves_cover_and_paper_margins() -> None:
    renderer = PreviewRenderer(assets=ROOT / "apps/records-web/src/assets/fonts")
    record = replace(
        PREVIEW,
        question="図書室の「放課後の読書会」の企画案。" * 8,
        requester_name="架空の依頼者" * 20,
    )
    with (
        Image.open(ASSETS / "ogp-book.png") as template,
        Image.open(BytesIO(renderer.render(record))) as image,
    ):
        assert template.size == image.size == (1200, 630)
        assert template.getpixel((30, 0)) != template.getpixel((1199, 0))
        assert template.crop((440, 0, 1200, 630)).getcolors(1)
        assert (200, 229, 239) in template.crop((45, 475, 170, 565)).get_flattened_data()
        for y, color in [(100, (72, 181, 207)), (180, (231, 136, 172)), (250, (158, 139, 224))]:
            assert image.getpixel((430, y)) == color
        # The navy book stays untouched. All printed areas on the paper fit inside the outer margin.
        ink = ImageChops.difference(image, template.convert("RGB")).getbbox()
        assert ink is not None
        left, top, right, bottom = ink
        assert 440 <= left < 480 and 48 <= top < 175
        assert 1100 <= right <= 1152 and 550 <= bottom <= 582


def test_renderer_handles_long_japanese_combined_emoji_and_bad_avatar() -> None:
    renderer = PreviewRenderer(
        assets=ROOT / "apps/records-web/src/assets/fonts",
        emoji_path=ROOT / "services/records/third_party/noto-emoji/NotoColorEmoji.ttf",
    )
    value = replace(
        PREVIEW,
        question="架空の長い議題です。" * 25,
        requester_name="架空 \U0001f468\u200d\U0001f469\u200d\U0001f467 \U0001f1ef\U0001f1f5",
    )
    image = renderer.render(value, b"not an image")
    with Image.open(BytesIO(image)) as result:
        assert result.size == (1200, 630)
    assert len(image) < 4 * 1024 * 1024
    assert renderer.width(renderer.ellipsize(value.requester_name * 10, 26, 595), 26) <= 595
    assert len(renderer.wrap(value.question, 34, 1000, 4)) <= 4


def test_small_kana_punctuation_and_descenders_keep_their_vertical_positions() -> None:
    renderer = PreviewRenderer(assets=ROOT / "apps/records-web/src/assets/fonts")
    canvas = Image.new("RGB", (490, 100))
    bounds = {}
    for index, character in enumerate("あっー、。Ag"):
        renderer.line(canvas, character, index * 70, 0, 48, "white")
        box = canvas.crop((index * 70, 0, (index + 1) * 70, 100)).getbbox()
        assert box is not None
        bounds[character] = box
    assert bounds["っ"][1] > bounds["あ"][1] + 8
    assert bounds["ー"][1] > bounds["あ"][1] + 8
    assert bounds["、"][1] > bounds["っ"][1] + 8
    assert bounds["。"][1] > bounds["っ"][1] + 8
    assert bounds["g"][1] > bounds["A"][1]
    assert bounds["g"][3] > bounds["A"][3]


def test_japanese_wrap_keeps_phrases_and_ellipsis_inside_the_panel() -> None:
    renderer = PreviewRenderer(assets=ROOT / "apps/records-web/src/assets/fonts")
    text = "ちょっと休憩。コーヒーとクッキーで、ゆっくり過ごそう!"
    lines = renderer.wrap(text, 48, 1000, 4)
    assert "".join(lines) == text
    assert any("ゆっくり" in line for line in lines)
    assert all(renderer.width(line, 48) <= 1000 for line in lines)
    long = renderer.wrap("カタカナ" * 100, 34, 1000, 4)
    assert len(long) == 4 and long[-1].endswith("…")
    assert all(renderer.width(line, 34) <= 1000 for line in long)
    assert renderer.wrap("(" * 100, 34, 1000, 4) == ["…"]


@pytest.mark.parametrize(
    "text",
    [
        "あっちへ行こう、コーヒーを飲もう。",
        "今日は「ゆっくり休もう」。明日も楽しもう。",
        "星空の旅人👨‍👩‍👧‍👦と日本🇯🇵でカフェに行こう。",
    ],
)
def test_japanese_wrap_obeys_kinsoku_without_splitting_graphemes(text: str) -> None:
    renderer = PreviewRenderer(assets=ROOT / "apps/records-web/src/assets/fonts")
    lines = renderer.wrap(text, 32, 240, 20)
    assert "".join(lines) == text
    assert [part for line in lines for part in regex.findall(r"\X", line)] == regex.findall(
        r"\X", text
    )
    for line in lines:
        assert renderer.width(line, 32) <= 240
        assert line[0] not in "、。）」っー"  # noqa: RUF001 - Japanese kinsoku characters
        assert line[-1] not in "（「("  # noqa: RUF001 - Japanese kinsoku characters


def test_aws_reads_project_only_public_attributes_and_missing_cache_without_list_permission() -> (
    None
):
    dynamodb = boto3.resource(
        "dynamodb",
        region_name="ap-northeast-1",
        aws_access_key_id="test",
        aws_secret_access_key="test",  # noqa: S106 - local Stubber, no network
    )
    s3 = boto3.client(
        "s3",
        region_name="ap-northeast-1",
        aws_access_key_id="test",
        aws_secret_access_key="test",  # noqa: S106 - local Stubber, no network
    )
    store = AwsPreviewStore(
        dynamodb.Table("archive"),
        dynamodb.Table("profiles"),
        s3,
        media_bucket="media",
        web_bucket="web",
    )
    with Stubber(dynamodb.meta.client) as stub:
        meta = {
            "PK": {"S": "RECORD#" + PREVIEW.record_id},
            "SK": {"S": "META"},
            "schema_version": {"N": "3"},
            "record_type": {"S": "archive_meta"},
            "record_id": {"S": PREVIEW.record_id},
            "question": {"S": "架空"},
            "requester_key": {"S": "b" * 43},
            "requester_display_name": {"S": "保存済みの名前"},
            "completed_at": {"S": "2026-09-08T12:00:00+00:00"},
        }
        for table, key, attributes, response in (
            (
                "archive",
                {"PK": "RECORD#" + PREVIEW.record_id, "SK": "META"},
                META_ATTRIBUTES,
                {"Item": meta},
            ),
            ("profiles", {"PK": "PROFILE#REQUESTER", "SK": "b" * 43}, PROFILE_ATTRIBUTES, {}),
        ):
            names = {f"#a{i}": attr for i, attr in enumerate(attributes)}
            stub.add_response(
                "get_item",
                response,
                {
                    "TableName": table,
                    "Key": key,
                    "ConsistentRead": True,
                    "ProjectionExpression": ", ".join(names),
                    "ExpressionAttributeNames": names,
                },
            )
        result = store.preview(PREVIEW.record_id)
        assert result is not None and result.requester_name == "保存済みの名前"
        assert result.avatar_key is None
        stub.assert_no_pending_responses()
    with Stubber(s3) as stub:
        stub.add_client_error("get_object", service_error_code="AccessDenied", http_status_code=403)
        assert store.cached_image(PREVIEW.cache_key) is None
    with Stubber(s3) as stub:
        stub.add_client_error(
            "put_object",
            service_error_code="PreconditionFailed",
            http_status_code=412,
            expected_params={
                "Bucket": "media",
                "Key": PREVIEW.cache_key,
                "Body": b"new",
                "ContentType": "image/png",
                "CacheControl": "public, max-age=31536000, immutable",
                "ServerSideEncryption": "AES256",
                "IfNoneMatch": "*",
            },
        )
        stub.add_response(
            "get_object",
            {"Body": BytesIO(b"winner"), "ContentLength": 6},
            {"Bucket": "media", "Key": PREVIEW.cache_key},
        )
        assert store.save_image(PREVIEW.cache_key, b"new") == b"winner"
    with pytest.raises(ValueError, match="invalid preview record"):
        store.preview("../secrets")
