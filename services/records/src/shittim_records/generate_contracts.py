"""Generate deterministic Records API JSON Schema and OpenAPI documents."""

from __future__ import annotations

import argparse
import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any, get_args

from pydantic import TypeAdapter

from shittim_records.contracts import (
    COST_CONTRACTS,
    DEBATE_CONTRACT_HEADER,
    DEBATE_FOLLOW_UP_IMAGES_CONTRACT,
    GALLERY_CARD_ID_PATTERN,
    GALLERY_COLLECTION_CONTRACT,
    MOMOTALK_ROOM_CONTRACTS,
    PUBLIC_REQUEST_MODELS,
    PUBLIC_RESPONSE_MODELS,
    RECORDS_API_SCHEMA_VERSION,
    ParticipantSlot,
    RecordId,
)
from shittim_records.mobile_auth import MOBILE_WIRE_MODELS, build_mobile_auth_schema

SCHEMA_FILENAME = "records-api.schema.json"
OPENAPI_FILENAME = "openapi.json"
INVARIANTS_FILENAME = "records-invariants.ts"
SCHEMA_ID = "https://shittim-chest.invalid/contracts/records/v1/records-api.schema.json"


def _rewrite_refs(value: Any, *, reference_prefix: str) -> Any:
    if isinstance(value, dict):
        rewritten: dict[str, Any] = {}
        for key, item in value.items():
            if key == "$ref" and isinstance(item, str) and item.startswith("#/$defs/"):
                rewritten[key] = item.replace("#/$defs/", reference_prefix, 1)
            else:
                rewritten[key] = _rewrite_refs(item, reference_prefix=reference_prefix)
        return rewritten
    if isinstance(value, list):
        return [_rewrite_refs(item, reference_prefix=reference_prefix) for item in value]
    return value


def _component_schemas(*, reference_prefix: str, include_mobile: bool = False) -> dict[str, Any]:
    components: dict[str, Any] = {}
    for model in (
        *PUBLIC_RESPONSE_MODELS,
        *PUBLIC_REQUEST_MODELS,
        *(MOBILE_WIRE_MODELS if include_mobile else ()),
    ):
        schema = model.model_json_schema(by_alias=True, mode="serialization")
        definitions = schema.pop("$defs", {})
        rewritten_definitions = _rewrite_refs(
            definitions,
            reference_prefix=reference_prefix,
        )
        for name, definition in rewritten_definitions.items():
            existing = components.get(name)
            if existing is not None and existing != definition:
                raise RuntimeError(f"conflicting generated schema: {name}")
            components[name] = definition
        components[model.__name__] = _rewrite_refs(
            schema,
            reference_prefix=reference_prefix,
        )
    return dict(sorted(components.items()))


def build_json_schema() -> dict[str, Any]:
    definitions = _component_schemas(reference_prefix="#/$defs/")
    return {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "$id": SCHEMA_ID,
        "title": "Shittim Chest Records API v1",
        "oneOf": [
            *[
                {"$ref": f"#/$defs/{model.__name__}"}
                for model in PUBLIC_RESPONSE_MODELS
                if model.__name__ not in {"MomotalkRoomResponse", "MomotalkRoomV3Response"}
            ],
            {
                "anyOf": [
                    {"$ref": "#/$defs/MomotalkRoomResponse"},
                    {"$ref": "#/$defs/MomotalkRoomV3Response"},
                ]
            },
        ],
        "$defs": definitions,
    }


def _response(schema_name: str, description: str) -> dict[str, Any]:
    return {
        "description": description,
        "content": {
            "application/json": {"schema": {"$ref": f"#/components/schemas/{schema_name}"}}
        },
    }


def _request_body(schema_name: str) -> dict[str, Any]:
    return {
        "required": True,
        "content": {
            "application/json": {"schema": {"$ref": f"#/components/schemas/{schema_name}"}}
        },
    }


def _parameter(
    name: str,
    location: str,
    schema: Mapping[str, Any],
    *,
    required: bool = False,
) -> dict[str, Any]:
    return {
        "name": name,
        "in": location,
        "required": required,
        "schema": dict(schema),
    }


def _admin_write_headers() -> list[dict[str, Any]]:
    return [
        _parameter(
            "X-CSRF-Token",
            "header",
            {"type": "string", "minLength": 1},
            required=True,
        ),
        _parameter(
            "X-Idempotency-Key",
            "header",
            {
                "type": "string",
                "pattern": r"^[A-Za-z0-9._~-]{16,128}$",
            },
            required=True,
        ),
    ]


def _memorial_write_headers() -> list[dict[str, Any]]:
    return [
        _parameter(
            "Origin",
            "header",
            {"type": "string", "format": "uri", "pattern": r"^https://"},
            required=True,
        ),
        *_admin_write_headers(),
    ]


def _preview_path(*, image: bool) -> dict[str, Any]:
    parameters = [
        _parameter(
            "recordId", "path", {"type": "string", "pattern": r"^[A-Za-z0-9_-]{43}$"}, required=True
        )
    ]
    if image:
        parameters.append(
            _parameter(
                "version", "path", {"type": "string", "pattern": r"^[a-f0-9]{32}$"}, required=True
            )
        )
    content_type = "image/png" if image else "text/html"
    return {
        method: {
            "summary": "公開プレビュー画像" if image else "議論詳細の公開OGP付きSPA",
            "description": "議題・依頼者名・アイコン・完了日のみ公開。本文APIは認証必須。",
            "security": [],
            "parameters": parameters,
            "responses": {
                "200": {
                    "description": "バージョン付き画像は長期キャッシュ、HTMLは短時間キャッシュ。",
                    **(
                        {"content": {content_type: {"schema": {"type": "string"}}}}
                        if method == "get"
                        else {}
                    ),
                },
                "302": {"description": "共通画像またはSPAへのフォールバック。no-store。"},
                "404": {"description": "存在しない議論。"},
                "503": {"description": "一時的に利用不可。no-store。"},
            },
        }
        for method in ("get", "head")
    }


def _momotalk_paths(error_responses: dict[str, Any]) -> dict[str, Any]:
    result = {}
    for path, operation, schema, path_names in (
        ("/api/v1/momotalk/weeks", "listMomotalkWeeks", "MomotalkWeeksResponse", ()),
        (
            "/api/v1/momotalk/weeks/{weekId}/rooms",
            "listMomotalkRooms",
            "MomotalkRoomsResponse",
            ("weekId",),
        ),
        (
            "/api/v1/momotalk/weeks/{weekId}/rooms/{roomId}",
            "getMomotalkRoom",
            "MomotalkRoomResponse",
            ("weekId", "roomId"),
        ),
    ):
        parameters = [
            _parameter(
                name,
                "path",
                {
                    "type": "string",
                    "pattern": r"^\d{4}-\d{2}-\d{2}$"
                    if name == "weekId"
                    else r"^[A-Za-z0-9_-]{43}$",
                },
                required=True,
            )
            for name in path_names
        ]
        success = _response(schema, "モモトーク")
        if "roomId" not in path_names:
            parameters.extend(
                [
                    _parameter("limit", "query", {"type": "integer", "minimum": 1, "maximum": 50}),
                    _parameter("cursor", "query", {"type": "string", "maxLength": 100}),
                ]
            )
        else:
            parameters.append(
                _parameter(
                    "contract",
                    "query",
                    {"type": "string", "enum": list(MOMOTALK_ROOM_CONTRACTS)},
                )
            )
            old_schema = success["content"]["application/json"]["schema"]
            success["content"]["application/json"]["schema"] = {
                "anyOf": [
                    old_schema,
                    {"$ref": "#/components/schemas/MomotalkRoomV3Response"},
                    {"$ref": "#/components/schemas/MomotalkRoomV4Response"},
                ],
            }
        result[path] = {
            "get": {
                "operationId": operation,
                "security": [{"sessionCookie": []}, {"mobileBearer": []}],
                "parameters": parameters,
                "description": (
                    "Web CookieまたはモバイルBearer認証必須。日曜20時以降のモモトークを返す。"
                    "CookieとAuthorizationの混在を拒否。private, no-store。"
                    + (
                        "contract=momotalk-selfie-v2で各画像のsubjectsに登場人格と個別の表情を返す。"
                        "contract=momotalk-selfie-v3では中立の表情も返し、animatedはfalse。"
                        "contract=momotalk-room-v4ではv3に週次集計時の親愛度が最も高い"
                        "参加者のaffectionLeaderを加える。未完成または記録がない場合はnull。"
                        "過去のGIFは先頭フレームの静止画を閲覧・保存できる。"
                        "週内の完了済み依頼がある新しい部屋は全人格を1枚に含める。"
                        "既存の最大2画像も保持する。"
                        "未指定時はsubjectsを省略し、従来の応答fieldを維持する。"
                        if "roomId" in path_names
                        else ""
                    )
                ),
                "responses": {"200": success, **error_responses},
            }
        }
    return result


def _gallery_paths(error_responses: dict[str, Any]) -> dict[str, Any]:
    card_id = _parameter(
        "cardId", "path", {"type": "string", "pattern": GALLERY_CARD_ID_PATTERN}, required=True
    )
    avatar_contract = _parameter(
        "contract", "query", {"type": "string", "enum": ["gallery-avatars-v1"]}
    )
    paths: dict[str, Any] = {
        f"/api/v1/gallery{suffix}": {
            "get": {
                "operationId": operation,
                "security": [{"sessionCookie": []}, {"mobileBearer": []}],
                "description": description,
                "parameters": parameters,
                "responses": {"200": _response(schema, description), **error_responses},
            }
        }
        for suffix, operation, schema, description, parameters in (
            (
                "",
                "listGalleryCards",
                "GalleryListResponse",
                "投稿済み作品のメタデータを新着順で返す。gallery-avatars-v1で獲得者のアイコン、"
                "gallery-collection-v1でアイコンと図鑑の照合IDを含める。",
                [
                    _parameter("cursor", "query", {"type": "string", "maxLength": 256}),
                    _parameter(
                        "contract",
                        "query",
                        {
                            "type": "string",
                            "enum": ["gallery-avatars-v1", GALLERY_COLLECTION_CONTRACT],
                        },
                    ),
                ],
            ),
            (
                "/{cardId}",
                "getGalleryCard",
                "GalleryDetailResponse",
                "作品のメタデータと原本の寸法を返す。gallery-avatars-v1で獲得者のアイコンを含める。",
                [card_id, avatar_contract],
            ),
            (
                "/thumbnails",
                "getGalleryThumbnails",
                "GalleryThumbnailsResponse",
                "カンマ区切りのIDを最大24件受け取り、取得可能なWebPの短命の署名URLを返す。",
                [_parameter("ids", "query", {"type": "string", "maxLength": 1943}, required=True)],
            ),
            (
                "/{cardId}/original",
                "getGalleryOriginal",
                "GalleryOriginalResponse",
                "PNG、GIF、またはAPNG原本の短命の署名URLを返す。",
                [card_id],
            ),
            (
                "/school-logos",
                "getGallerySchoolLogos",
                "GallerySchoolLogosResponse",
                "登録済みの学校ロゴを正式名に対応付けた小さなWebPとして返す。",
                [],
            ),
            (
                "/roster",
                "getGalleryRoster",
                "GalleryRosterResponse",
                "現行の生徒名簿を返す。星なしと星4の名前と所属は伏せる。",
                [],
            ),
        )
    }
    list_response = paths["/api/v1/gallery"]["get"]["responses"]["200"]
    content = list_response["content"]["application/json"]
    content["schema"] = {
        "oneOf": [
            content["schema"],
            {"$ref": "#/components/schemas/GalleryCollectionListResponse"},
        ]
    }
    return paths


def _mobile_auth_paths(error_responses: dict[str, Any]) -> dict[str, Any]:
    errors = {key: error_responses[key] for key in ("400", "401", "403", "429", "503")}
    result = {}
    for name, request, response in (
        ("start", "MobileStartRequest", "MobileStartResponse"),
        ("exchange", "MobileExchangeRequest", "MobileExchangeResponse"),
    ):
        result[f"/api/v1/auth/mobile/{name}"] = {
            "post": {
                "operationId": f"{name}MobileLogin",
                "security": [],
                "description": (
                    "Cookie・Authorization・queryを受け付けない。JSON bodyは4 KiB以下、"
                    "未知・重複fieldとbase64を拒否。Originがある場合は設定済みoriginと完全一致。"
                    "全応答private, no-store。交換は一回限りコードとS256 verifierを検証する。"
                ),
                "requestBody": _request_body(request),
                "responses": {"200": _response(response, "Mobile login"), **errors},
            }
        }
    result["/api/v1/auth/mobile/authorize"] = {
        "get": {
            "operationId": "authorizeMobileLogin",
            "security": [],
            "description": (
                "transactionのみ受理。専用Cookieでブラウザーを束縛してDiscordへ遷移。no-store。"
            ),
            "parameters": [
                _parameter(
                    "transaction",
                    "query",
                    {
                        "type": "string",
                        "pattern": r"^[A-Za-z0-9_-]{43}$",
                    },
                    required=True,
                )
            ],
            "responses": {"302": {"description": "Discord authorization redirect"}, **errors},
        }
    }
    for name, method in (("session", "get"), ("logout", "post")):
        result[f"/api/v1/auth/mobile/{name}"] = {
            method: {
                "operationId": f"{name}MobileSession",
                "security": [{"mobileBearer": []}],
                "description": (
                    "Cookie・body・queryを拒否。Originがある場合は設定済みoriginと完全一致。"
                    "90日の絶対期限と失効を毎回確認し、全応答private, no-store。"
                    "401はBearer challenge付き。"
                ),
                "responses": {
                    **(
                        {"200": _response("MobileSessionResponse", "Current mobile session")}
                        if name == "session"
                        else {"204": {"description": "Presented token revoked"}}
                    ),
                    **errors,
                },
            }
        }
    result["/api/v1/auth/mobile/notifications/device"] = {
        method: {
            "operationId": f"{method}MobileNotificationDevice",
            "security": [{"mobileBearer": []}],
            "description": (
                "モバイルBearerのみ。Cookie・queryを拒否し、既存セッションの絶対期限へ束縛。"
                "token・bindingIdは応答へ含めず、全応答private, no-store。"
                "DELETEは自身のbindingId/sessionと一致する登録だけ削除。"
            ),
            "requestBody": _request_body("MobileNotificationDeviceRequest"),
            "responses": {
                **(
                    {"200": _response("MobileNotificationDeviceResponse", "Device registered")}
                    if method == "put"
                    else {"204": {"description": "Presented device binding removed"}}
                ),
                **errors,
            },
        }
        for method in ("put", "delete")
    }
    return result


def _mobile_debate_paths(error_responses: dict[str, Any]) -> dict[str, Any]:
    common = {
        "security": [{"mobileBearer": []}],
        "description": (
            "本人の依頼のみ。Cookie混在拒否・private, no-store。"
            "討論の途中本文や内部識別子を返さず、Archive公開後だけrecordIdを返す。"
        ),
    }
    request_parameter = _parameter(
        "requestId", "path", {"type": "string", "format": "uuid"}, required=True
    )
    response_contract_parameter = {
        **_parameter(
            DEBATE_CONTRACT_HEADER,
            "header",
            {"type": "string", "enum": [DEBATE_FOLLOW_UP_IMAGES_CONTRACT]},
        ),
        "description": "更問の添付IDを返す。省略時は更問のattachmentIdsを空配列で返す。",
    }
    upload_parent_parameter = {
        **_parameter("parentRecordId", "query", TypeAdapter(RecordId).json_schema()),
        "description": "更問の元の議事録ID。指定時は元のチャンネルへの投稿権限を確認する。",
    }
    return {
        **{
            f"/api/v1/debate-requests/{{requestId}}/{action}": {
                "post": {
                    **common,
                    "operationId": f"{action}MobileDebate",
                    "parameters": [request_parameter, response_contract_parameter],
                    "requestBody": _request_body("DebateControlRequest"),
                    "responses": {
                        "202": _response("DebateControlResponse", "Durable control receipt"),
                        **error_responses,
                    },
                },
            }
            for action in ("cancel", "retry")
        },
        "/api/v1/debate-requests/{requestId}/operations/{operationId}": {
            "get": {
                **common,
                "operationId": "getMobileDebateOperation",
                "parameters": [
                    request_parameter,
                    _parameter(
                        "operationId", "path", {"type": "string", "format": "uuid"}, required=True
                    ),
                    response_contract_parameter,
                ],
                "responses": {
                    "200": _response("DebateControlResponse", "Own control receipt and progress"),
                    **error_responses,
                },
            },
        },
        "/api/v1/debate-attachments/uploads": {
            "post": {
                **common,
                "operationId": "reserveDebateAttachment",
                "parameters": [upload_parent_parameter],
                "requestBody": _request_body("DebateAttachmentUploadRequest"),
                "responses": {
                    "200": _response(
                        "DebateAttachmentUploadResponse", "Owner-bound presigned image POST"
                    ),
                    **error_responses,
                },
            },
        },
        "/api/v1/debate-attachments/uploads/{attachmentId}": {
            "get": {
                **common,
                "operationId": "getDebateAttachmentUpload",
                "parameters": [
                    _parameter(
                        "attachmentId", "path", {"type": "string", "format": "uuid"}, required=True
                    ),
                    upload_parent_parameter,
                ],
                "responses": {
                    "200": _response("DebateAttachmentStatusResponse", "Owner-bound upload status"),
                    **error_responses,
                },
            },
        },
        "/api/v1/debate-attachments/uploads/{attachmentId}/complete": {
            "post": {
                **common,
                "operationId": "completeDebateAttachmentUpload",
                "parameters": [
                    _parameter(
                        "attachmentId", "path", {"type": "string", "format": "uuid"}, required=True
                    ),
                    upload_parent_parameter,
                ],
                "responses": {
                    "200": _response(
                        "DebateAttachmentStatusResponse", "Validated, immutable image"
                    ),
                    **error_responses,
                },
            },
        },
        "/api/v1/debate-requests": {
            "post": {
                **common,
                "operationId": "startMobileDebate",
                "description": common["description"]
                + "parentRecordIdを指定すると元の討論への更問になる。"
                "通常の討論と更問に本人の準備済み画像をattachmentIdsで最大3枚指定できる。",
                "requestBody": _request_body("DebateStartRequest"),
                "responses": {
                    "202": _response("DebateRequestResponse", "Durably accepted or replayed"),
                    **error_responses,
                },
            },
            "get": {
                **common,
                "operationId": "listMobileDebateRequests",
                "parameters": [
                    _parameter(
                        "limit",
                        "query",
                        {"type": "integer", "minimum": 1, "maximum": 50, "default": 20},
                    ),
                    _parameter("cursor", "query", {"type": "string", "maxLength": 1024}),
                    response_contract_parameter,
                ],
                "responses": {
                    "200": _response("DebateRequestsResponse", "Own requests"),
                    **error_responses,
                },
            },
        },
        "/api/v1/debate-requests/{requestId}": {
            "get": {
                **common,
                "operationId": "getMobileDebateRequest",
                "parameters": [
                    _parameter(
                        "requestId",
                        "path",
                        {
                            "type": "string",
                            "pattern": (
                                r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}"
                                r"-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"
                            ),
                        },
                        required=True,
                    ),
                    response_contract_parameter,
                ],
                "responses": {
                    "200": _response("DebateRequestResponse", "Own progress"),
                    **error_responses,
                },
            },
        },
    }


def build_openapi() -> dict[str, Any]:
    error_responses = {
        code: _response("ErrorResponse", description)
        for code, description in (
            ("400", "Invalid request"),
            ("401", "Authentication required"),
            ("403", "Guild membership required"),
            ("404", "Record not found"),
            ("409", "Projection conflict"),
            ("429", "Request rate limited"),
            ("503", "Records service unavailable"),
        )
    }
    return {
        "openapi": "3.1.0",
        "info": {
            "title": "Shittim Chest Records API",
            "version": str(RECORDS_API_SCHEMA_VERSION),
        },
        "paths": {
            **_mobile_debate_paths(error_responses),
            **_momotalk_paths(error_responses),
            **_gallery_paths(error_responses),
            **_mobile_auth_paths(error_responses),
            "/records/{recordId}": _preview_path(image=False),
            "/og/records/{recordId}/{version}.png": _preview_path(image=True),
            "/api/v1/auth/discord/start": {
                "get": {
                    "operationId": "beginDiscordOAuth",
                    "security": [],
                    "parameters": [
                        _parameter(
                            "returnTo",
                            "query",
                            {
                                "type": "string",
                                "pattern": r"^/(?![/\\])[^\t\r\n]*$",
                                "maxLength": 256,
                            },
                        )
                    ],
                    "responses": {"302": {"description": "Discord authorization redirect"}},
                }
            },
            "/api/v1/auth/discord/callback": {
                "get": {
                    "operationId": "completeDiscordOAuth",
                    "security": [],
                    "description": (
                        "Webは既存Cookie認証を完了。m.で始まるstateは専用Cookieと照合し、"
                        "固定App Linkへ一回限りコードを渡す。Bearer tokenはURLへ載せない。"
                    ),
                    "parameters": [
                        _parameter(
                            "code", "query", {"type": "string", "minLength": 1}, required=True
                        ),
                        _parameter(
                            "state", "query", {"type": "string", "minLength": 1}, required=True
                        ),
                    ],
                    "responses": {
                        "302": {"description": "Web session or one-time mobile handoff"},
                        "400": {
                            "description": "Mobile login invalid/cancelled; fixed no-store HTML"
                        },
                        "403": {"description": "Mobile guild check denied; fixed no-store HTML"},
                        "503": {"description": "Service unavailable; no-store"},
                    },
                }
            },
            "/api/v1/session": {
                "get": {
                    "operationId": "getSession",
                    "security": [],
                    "parameters": [
                        _parameter(
                            "contract",
                            "query",
                            {"type": "string", "enum": ["admin-v1", "account-v1"]},
                        )
                    ],
                    "responses": {
                        "200": _response("SessionResponse", "Current browser session"),
                        **error_responses,
                    },
                }
            },
            "/api/v1/logout": {
                "post": {
                    "operationId": "logout",
                    "parameters": [
                        _parameter(
                            "X-CSRF-Token",
                            "header",
                            {"type": "string", "minLength": 1},
                            required=True,
                        )
                    ],
                    "responses": {"204": {"description": "Session removed"}, **error_responses},
                }
            },
            "/api/v1/records": {
                "get": {
                    "operationId": "listRecords",
                    "security": [{"sessionCookie": []}, {"mobileBearer": []}],
                    "parameters": [
                        _parameter(
                            "contract",
                            "query",
                            {
                                "type": "string",
                                "enum": ["record-attachments-v1", "record-followups-v1"],
                            },
                        ),
                        _parameter(
                            "cursor",
                            "query",
                            {"type": "string", "minLength": 1, "maxLength": 4096},
                        ),
                        _parameter(
                            "limit",
                            "query",
                            {"type": "integer", "minimum": 1, "maximum": 50, "default": 12},
                        ),
                        _parameter(
                            "sort",
                            "query",
                            {
                                "type": "string",
                                "enum": ["newest", "oldest"],
                                "default": "newest",
                            },
                        ),
                        _parameter(
                            "winner",
                            "query",
                            {
                                "type": "string",
                                "enum": ["participant-a", "participant-b", "participant-c"],
                            },
                        ),
                    ],
                    "description": (
                        "contract=record-attachments-v1 includes attachmentCount; "
                        "omitting it preserves the legacy list item fields."
                    ),
                    "responses": {
                        "200": _response("RecordListResponse", "Completed debate records"),
                        **error_responses,
                    },
                }
            },
            "/api/v1/records/search": {
                "post": {
                    "operationId": "searchRecords",
                    "security": [{"sessionCookie": []}],
                    "parameters": [
                        _parameter(
                            "contract",
                            "query",
                            {
                                "type": "string",
                                "enum": ["record-attachments-v1", "record-followups-v1"],
                            },
                        ),
                        _parameter(
                            "Origin",
                            "header",
                            {"type": "string", "format": "uri"},
                            required=True,
                        ),
                        _parameter(
                            "X-CSRF-Token",
                            "header",
                            {"type": "string", "minLength": 1},
                            required=True,
                        ),
                    ],
                    "requestBody": _request_body("RecordSearchRequest"),
                    "description": (
                        "Read-only full-question and winning-participant-name substring search. "
                        "Requester and winner filters are combined with the search condition. "
                        "Search criteria stay in the request body. An empty items array with a "
                        "nextCursor means the search must continue; private, no-store. "
                        "contract=record-attachments-v1 includes attachmentCount; "
                        "omitting it preserves the legacy list item fields."
                    ),
                    "responses": {
                        "200": _response("RecordListResponse", "Matching completed debate records"),
                        **error_responses,
                    },
                }
            },
            "/api/v1/records/requesters": {
                "get": {
                    "operationId": "listRecordRequesters",
                    "security": [{"sessionCookie": []}],
                    "parameters": [
                        _parameter(
                            "cursor", "query", {"type": "string", "minLength": 1, "maxLength": 4096}
                        ),
                    ],
                    "description": (
                        "Requester names and avatars across the completed archive, independent "
                        "of loaded cards and search criteria; private, no-store. "
                        "Merge equal display names across pages until nextCursor is null."
                    ),
                    "responses": {
                        "200": _response("RecordRequestersResponse", "Completed-record requesters"),
                        **error_responses,
                    },
                }
            },
            "/api/v1/records/sync-index": {
                "get": {
                    "operationId": "getRecordSyncIndex",
                    "security": [{"sessionCookie": []}, {"mobileBearer": []}],
                    "parameters": [
                        _parameter(
                            "contract",
                            "query",
                            {
                                "type": "string",
                                "enum": ["record-followups-v1", "record-illustration-v1"],
                            },
                        ),
                        _parameter(
                            "cursor", "query", {"type": "string", "minLength": 1, "maxLength": 4096}
                        ),
                    ],
                    "responses": {
                        "200": _response("RecordSyncIndexResponse", "Content-free sync inventory"),
                        **error_responses,
                    },
                }
            },
            "/api/v1/records/{recordId}": {
                "get": {
                    "operationId": "getRecord",
                    "security": [{"sessionCookie": []}, {"mobileBearer": []}],
                    "parameters": [
                        {
                            "name": "recordId",
                            "in": "path",
                            "required": True,
                            "schema": {
                                "type": "string",
                                "pattern": "^[A-Za-z0-9_-]{43}$",
                            },
                        },
                        _parameter(
                            "contract",
                            "query",
                            {
                                "type": "string",
                                "enum": [
                                    "affection-reasons-v1",
                                    "record-images-v1",
                                    "record-followups-v1",
                                    "record-illustration-v1",
                                ],
                            },
                        ),
                    ],
                    "description": (
                        "contract=record-illustration-v1 includes the signed winner illustration "
                        "when available, follow-ups, attachments and affection reasons."
                    ),
                    "responses": {
                        "200": _response("RecordDetailResponse", "One completed debate"),
                        **error_responses,
                    },
                }
            },
            "/api/v1/records/{recordId}/follow-ups": {
                "get": {
                    "operationId": "getRecordFollowUps",
                    "security": [{"sessionCookie": []}, {"mobileBearer": []}],
                    "parameters": [
                        {
                            "name": "recordId",
                            "in": "path",
                            "required": True,
                            "schema": {"type": "string", "pattern": "^[A-Za-z0-9_-]{43}$"},
                        },
                        _parameter(
                            "cursor", "query", {"type": "string", "minLength": 1, "maxLength": 4096}
                        ),
                    ],
                    "responses": {
                        "200": _response("RecordFollowUpsResponse", "Direct completed follow-ups"),
                        **error_responses,
                    },
                }
            },
            "/api/v1/insights/rankings": {
                "get": {
                    "operationId": "getRankings",
                    "security": [{"sessionCookie": []}, {"mobileBearer": []}],
                    "responses": {
                        "200": _response("RankingsResponse", "Current Records rankings"),
                        **error_responses,
                    },
                }
            },
            "/api/v1/insights/affection-rankings": {
                "get": {
                    "operationId": "getAffectionRankings",
                    "security": [{"sessionCookie": []}, {"mobileBearer": []}],
                    "parameters": [
                        _parameter(
                            "view",
                            "query",
                            {
                                "type": "string",
                                "enum": ["participants", "requesters"],
                                "default": "participants",
                            },
                        ),
                        _parameter(
                            "limit",
                            "query",
                            {
                                "type": "integer",
                                "minimum": 1,
                                "maximum": 50,
                                "default": 50,
                            },
                        ),
                        _parameter(
                            "cursor",
                            "query",
                            {"type": "string", "minLength": 1, "maxLength": 4096},
                        ),
                    ],
                    "responses": {
                        "200": {
                            "description": (
                                "Affection rankings by participant, "
                                "or by requester when view=requesters"
                            ),
                            "content": {
                                "application/json": {
                                    "schema": {
                                        "oneOf": [
                                            {
                                                "$ref": (
                                                    "#/components/schemas/AffectionRankingsResponse"
                                                )
                                            },
                                            {
                                                "$ref": (
                                                    "#/components/schemas/"
                                                    "RequesterAffectionRankingsResponse"
                                                )
                                            },
                                        ]
                                    }
                                }
                            },
                        },
                        **error_responses,
                    },
                }
            },
            "/api/v1/insights/costs": {
                "get": {
                    "operationId": "getCosts",
                    "security": [{"sessionCookie": []}, {"mobileBearer": []}],
                    "parameters": [
                        _parameter(
                            "period",
                            "query",
                            {
                                "type": "string",
                                "enum": ["today", "week", "month", "all"],
                                "default": "week",
                            },
                        ),
                        _parameter(
                            "contract",
                            "query",
                            {"type": "string", "enum": list(COST_CONTRACTS)},
                        ),
                    ],
                    "responses": {
                        "200": _response("CostsResponse", "Estimated Records costs in JPY"),
                        **error_responses,
                    },
                }
            },
            "/api/v1/memorial": {
                "get": {
                    "operationId": "getMemorial",
                    "responses": {
                        "200": _response(
                            "MemorialStateResponse",
                            "Current owner's Memorial Lobby state",
                        ),
                        **error_responses,
                    },
                }
            },
            "/api/v1/memorial/upload": {
                "post": {
                    "operationId": "prepareMemorialUpload",
                    "parameters": _memorial_write_headers(),
                    "requestBody": _request_body("MemorialUploadRequest"),
                    "responses": {
                        "200": _response(
                            "MemorialUploadResponse",
                            "One owner-bound presigned image upload",
                        ),
                        **error_responses,
                    },
                }
            },
            "/api/v1/memorial/generate": {
                "post": {
                    "operationId": "generateMemorial",
                    "parameters": _memorial_write_headers(),
                    "requestBody": _request_body("MemorialGenerateRequest"),
                    "responses": {
                        "202": _response(
                            "MemorialStateResponse",
                            "Memorial generation queued",
                        ),
                        **error_responses,
                    },
                }
            },
            "/api/v1/memorial/memories/{cycle}": {
                "get": {
                    "operationId": "getMemorialMemory",
                    "parameters": [
                        _parameter(
                            "cycle",
                            "path",
                            {"type": "integer", "minimum": 1, "maximum": 1_000_000_000},
                            required=True,
                        )
                    ],
                    "responses": {
                        "200": _response(
                            "MemorialMemoryResponse",
                            "One generated Memorial Lobby memory owned by the session",
                        ),
                        **error_responses,
                    },
                }
            },
            "/api/v1/memorial/reset": {
                "post": {
                    "operationId": "resetMemorial",
                    "parameters": _memorial_write_headers(),
                    "requestBody": _request_body("MemorialResetRequest"),
                    "responses": {
                        "200": _response(
                            "MemorialStateResponse",
                            "Affection reset and next Memorial cycle started",
                        ),
                        **error_responses,
                    },
                }
            },
            "/api/v1/admin/prompts": {
                "get": {
                    "operationId": "getAdminPrompts",
                    "responses": {
                        "200": _response(
                            "AdminPromptsResponse",
                            "Current runtime prompt configuration",
                        ),
                        **error_responses,
                    },
                }
            },
            "/api/v1/admin/prompts/apply": {
                "post": {
                    "operationId": "applyAdminPrompts",
                    "parameters": _admin_write_headers(),
                    "requestBody": _request_body("AdminPromptApplyRequest"),
                    "responses": {
                        "200": _response(
                            "AdminPromptApplyResponse",
                            "Immutable prompt revision saved",
                        ),
                        **error_responses,
                    },
                }
            },
            "/api/v1/admin/prompts/revisions": {
                "get": {
                    "operationId": "listAdminPromptRevisions",
                    "parameters": [
                        _parameter(
                            "cursor",
                            "query",
                            {"type": "string", "pattern": r"^r[0-9a-hjkmnp-tv-z]{26}$"},
                        ),
                        _parameter(
                            "limit",
                            "query",
                            {
                                "type": "integer",
                                "minimum": 1,
                                "maximum": 50,
                                "default": 20,
                            },
                        ),
                    ],
                    "responses": {
                        "200": _response(
                            "AdminPromptRevisionsResponse",
                            "Content-free prompt revision history",
                        ),
                        **error_responses,
                    },
                }
            },
            "/api/v1/admin/prompts/revisions/{revision}": {
                "get": {
                    "operationId": "getAdminPromptRevision",
                    "parameters": [
                        _parameter(
                            "revision",
                            "path",
                            {"type": "string", "pattern": r"^r[0-9a-hjkmnp-tv-z]{26}$"},
                            required=True,
                        )
                    ],
                    "responses": {
                        "200": _response(
                            "AdminPromptRevisionResponse",
                            "One immutable prompt revision",
                        ),
                        **error_responses,
                    },
                }
            },
            "/api/v1/admin/prompts/rollback": {
                "post": {
                    "operationId": "rollbackAdminPrompts",
                    "parameters": _admin_write_headers(),
                    "requestBody": _request_body("AdminPromptRollbackRequest"),
                    "responses": {
                        "200": _response(
                            "AdminPromptApplyResponse",
                            "Rollback content saved as a new revision",
                        ),
                        **error_responses,
                    },
                }
            },
            "/api/v1/admin/status": {
                "get": {
                    "operationId": "getAdminStatus",
                    "responses": {
                        "200": _response(
                            "AdminStatusResponse",
                            "Sanitized allowlisted AWS status",
                        ),
                        **error_responses,
                    },
                }
            },
            "/api/v1/admin/status/refresh": {
                "post": {
                    "operationId": "refreshAdminStatus",
                    "parameters": _admin_write_headers(),
                    "responses": {
                        "200": _response(
                            "AdminStatusResponse",
                            "Sanitized allowlisted AWS status",
                        ),
                        **error_responses,
                    },
                }
            },
        },
        "components": {
            "schemas": _component_schemas(
                reference_prefix="#/components/schemas/", include_mobile=True
            ),
            "securitySchemes": {
                "sessionCookie": {
                    "type": "apiKey",
                    "in": "cookie",
                    "name": "__Host-shittim-records-session",
                },
                "mobileBearer": {
                    "type": "http",
                    "scheme": "bearer",
                    "bearerFormat": "opaque",
                    "description": (
                        "Mobile session token, not a JWT. Use Authorization only; "
                        "do not combine it with cookies or send tokens in URLs or bodies."
                    ),
                },
            },
        },
        "security": [{"sessionCookie": []}],
    }


def _encoded(document: Mapping[str, Any]) -> bytes:
    return (json.dumps(document, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode()


def build_typescript_invariants() -> bytes:
    """Generate semantic checks that JSON Schema cannot express across collections."""

    slots = "\n".join(f'  "{slot}",' for slot in get_args(ParticipantSlot))
    source = f"""// Generated by shittim_records.generate_contracts. Do not edit.

const participantSlots = [
{slots}
] as const;
type ParticipantSlot = (typeof participantSlots)[number];

function isObject(value: unknown): value is Record<string, unknown> {{
  return typeof value === "object" && value !== null && !Array.isArray(value);
}}

function isParticipantSlot(value: unknown): value is ParticipantSlot {{
  return participantSlots.some((slot) => slot === value);
}}

function validatedVoteCounts(
  record: Record<string, unknown>,
): Map<ParticipantSlot, number> | null {{
  if (!isObject(record.result) || !Array.isArray(record.result.voteCounts)) {{
    return null;
  }}
  const counts = new Map<ParticipantSlot, number>();
  for (const item of record.result.voteCounts) {{
    if (
      !isObject(item) ||
      !isParticipantSlot(item.participant) ||
      typeof item.count !== "number" ||
      !Number.isInteger(item.count) ||
      counts.has(item.participant)
    ) {{
      return null;
    }}
    counts.set(item.participant, item.count);
  }}
  if (
    counts.size !== participantSlots.length ||
    [...counts.values()].reduce((total, count) => total + count, 0) !== participantSlots.length
  ) {{
    return null;
  }}
  const highestCount = Math.max(...counts.values());
  const leaders = participantSlots.filter((slot) => counts.get(slot) === highestCount);
  if (
    !isParticipantSlot(record.result.winner) ||
    !leaders.includes(record.result.winner) ||
    record.result.tieBreakApplied !== leaders.length > 1
  ) {{
    return null;
  }}
  return counts;
}}

export function hasConsistentRecordInvariants(value: unknown): boolean {{
  if (!isObject(value)) {{
    return false;
  }}
  if ("items" in value) {{
    return (
      Array.isArray(value.items) &&
      value.items.every((item) => isObject(item) && validatedVoteCounts(item) !== null)
    );
  }}
  if (!("finalDecision" in value)) {{
    return true;
  }}
  const summaryCounts = validatedVoteCounts(value);
  if (
    summaryCounts === null ||
    !isObject(value.result) ||
    !isObject(value.finalDecision) ||
    value.result.winner !== value.finalDecision.winner ||
    !Array.isArray(value.votes)
  ) {{
    return false;
  }}
  const ballotCounts = new Map<ParticipantSlot, number>(
    participantSlots.map((slot) => [slot, 0]),
  );
  for (const vote of value.votes) {{
    if (
      !isObject(vote) ||
      !isParticipantSlot(vote.voter) ||
      !isParticipantSlot(vote.candidate) ||
      vote.voter === vote.candidate
    ) {{
      return false;
    }}
    ballotCounts.set(vote.candidate, (ballotCounts.get(vote.candidate) ?? 0) + 1);
  }}
  return participantSlots.every((slot) => ballotCounts.get(slot) === summaryCounts.get(slot));
}}
"""
    return source.encode()


def expected_documents() -> dict[str, bytes]:
    return {
        SCHEMA_FILENAME: _encoded(build_json_schema()),
        OPENAPI_FILENAME: _encoded(build_openapi()),
        INVARIANTS_FILENAME: build_typescript_invariants(),
        "mobile-auth.schema.json": _encoded(build_mobile_auth_schema()),
    }


def write_or_check(output: Path, *, check: bool) -> None:
    documents = expected_documents()
    if check:
        mismatches = [
            name
            for name, expected in documents.items()
            if not (output / name).is_file() or (output / name).read_bytes() != expected
        ]
        extras = sorted(
            path.name for path in output.iterdir() if path.is_file() and path.name not in documents
        )
        if mismatches or extras:
            details = ", ".join((*mismatches, *extras))
            raise SystemExit(f"Records API contracts are not current: {details}")
        return
    output.mkdir(parents=True, exist_ok=True)
    for name, data in documents.items():
        (output / name).write_bytes(data)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    write_or_check(args.output, check=args.check)


if __name__ == "__main__":
    main()
