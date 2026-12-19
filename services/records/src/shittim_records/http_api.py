"""API Gateway HTTP API v2 boundary for Records."""

from __future__ import annotations

import json
import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from http.cookies import SimpleCookie
from typing import TYPE_CHECKING, Any
from urllib.parse import parse_qs, urlencode

from shittim_records.auth import (
    CSRF_COOKIE_NAME,
    OAUTH_COOKIE_NAME,
    SESSION_COOKIE_NAME,
    AuthFailure,
    AuthService,
    AuthStore,
    authenticate_browser_session,
    csrf_token_matches,
    require_csrf_submission,
    require_same_origin,
    session_discord_profile,
)
from shittim_records.contracts import (
    COST_CONTRACTS,
    GALLERY_COLLECTION_CONTRACT,
    MOMOTALK_ROOM_CONTRACTS,
    AnonymousSession,
    AuthenticatedSession,
    ErrorBody,
    ErrorResponse,
    ImageAvatarRef,
    PlaceholderAvatarRef,
    RecordSearchRequest,
    SessionResponse,
    SessionUser,
)
from shittim_records.mobile_session import MobileSessionReader, authenticate_mobile_session
from shittim_records.read_api import (
    AffectionRankingQuery,
    ListQuery,
    ReadFailure,
    RecordsReadService,
)

if TYPE_CHECKING:
    from shittim_records.contracts import (
        GalleryCollectionListResponse,
        GalleryDetailResponse,
        GalleryListResponse,
        GalleryOriginalResponse,
        GalleryRosterResponse,
        GallerySchoolLogosResponse,
        GalleryThumbnailsResponse,
    )
    from shittim_records.gallery_read import GalleryReadService, GalleryViewer
    from shittim_records.mobile_http import MobileAuthHttpController
    from shittim_records.momotalk_read import MomotalkReadService

JSON_HEADERS = {
    "Cache-Control": "private, no-store",
    "Content-Type": "application/json; charset=utf-8",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
}
REDIRECT_HEADERS = {
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
}
MOBILE_READ_ROUTES = frozenset(
    {
        "GET /api/v1/records",
        "GET /api/v1/records/{recordId}",
        "GET /api/v1/records/{recordId}/follow-ups",
        "GET /api/v1/records/sync-index",
        "GET /api/v1/insights/rankings",
        "GET /api/v1/insights/affection-rankings",
        "GET /api/v1/insights/costs",
        "GET /api/v1/gallery",
        "GET /api/v1/gallery/roster",
        "GET /api/v1/gallery/school-logos",
        "GET /api/v1/gallery/thumbnails",
        "GET /api/v1/gallery/{cardId}",
        "GET /api/v1/gallery/{cardId}/original",
        "GET /api/v1/momotalk/weeks",
        "GET /api/v1/momotalk/weeks/{weekId}/rooms",
        "GET /api/v1/momotalk/weeks/{weekId}/rooms/{roomId}",
    }
)
MAX_SEARCH_BODY_BYTES = 16 * 1024
GALLERY_AVATAR_CONTRACT = "gallery-avatars-v1"


@dataclass(frozen=True, slots=True)
class Request:
    route_key: str
    request_id: str
    raw_query: str
    headers: Mapping[str, str]
    cookies: Mapping[str, str]
    path_parameters: Mapping[str, str]


class AuthHttpController:
    """Dispatch Web and mobile login without falling back between their credentials."""

    def __init__(
        self,
        service: Callable[[], AuthService],
        mobile: Callable[[], MobileAuthHttpController] | None = None,
    ) -> None:
        self._service = service
        self._mobile = mobile

    def handle(self, event: Mapping[str, Any], *, now: datetime) -> dict[str, Any]:
        request = parse_request(event)
        try:
            if self._mobile is not None and request.route_key.partition(" ")[2].startswith(
                "/api/v1/auth/mobile/"
            ):
                return self._mobile().handle(event, now=now)
            if request.route_key == "GET /api/v1/auth/discord/start":
                query = _query(request.raw_query)
                result = self._service().begin(
                    return_to=_optional_single(query, "returnTo"), now=now
                )
                return redirect(result.location, cookies=[result.oauth_cookie])
            if request.route_key == "GET /api/v1/auth/discord/callback":
                query = _query(request.raw_query)
                # This is routing only. C07 still verifies the complete state and browser nonce.
                if any(state.startswith("m.") for state in query.get("state", [])):
                    if self._mobile is None:
                        raise AuthFailure("configuration_invalid")
                    return self._mobile().handle(event, now=now)
                result = self._service().complete(
                    code=_required_single(query, "code"),
                    state=_required_single(query, "state"),
                    browser_nonce=request.cookies.get(OAUTH_COOKIE_NAME, ""),
                    now=now,
                )
                return redirect(
                    result.location,
                    cookies=[result.session_cookie, result.csrf_cookie, result.clear_oauth_cookie],
                )
            if request.route_key == "GET /api/v1/session":
                return self._session(request=request, now=now)
            if request.route_key == "POST /api/v1/logout":
                clear = self._service().logout(
                    raw_session=request.cookies.get(SESSION_COOKIE_NAME),
                    raw_csrf=request.cookies.get(CSRF_COOKIE_NAME),
                    csrf_header=_header(request.headers, "x-csrf-token"),
                    origin=_header(request.headers, "origin"),
                    now=now,
                )
                return empty(204, cookies=list(clear))
            return error_response(404, "ROUTE_NOT_FOUND", request.request_id)
        except AuthFailure as error:
            if request.route_key == "GET /api/v1/auth/discord/callback":
                origin = self._service().allowed_origin
                location = f"{origin}/login?{urlencode({'error': error.code})}"
                return redirect(location, cookies=[_clear_oauth_cookie()])
            status = {
                "return_to_invalid": 400,
                "oauth_request_invalid": 400,
                "session_required": 401,
                "csrf_invalid": 403,
                "origin_invalid": 403,
            }.get(error.code, 503)
            return error_response(status, _public_error_code(error.code), request.request_id)

    def _session(self, *, request: Request, now: datetime) -> dict[str, Any]:
        query = _query(request.raw_query)
        if not set(query).issubset({"contract"}):
            raise AuthFailure("oauth_request_invalid")
        contract = _optional_single(query, "contract")
        if contract not in {None, "admin-v1", "account-v1"}:
            raise AuthFailure("oauth_request_invalid")
        include_admin = contract is not None
        raw_session = request.cookies.get(SESSION_COOKIE_NAME)
        raw_csrf = request.cookies.get(CSRF_COOKIE_NAME)
        service = self._service() if raw_session else None
        session = service.authenticate(raw_session=raw_session, now=now) if service else None
        if service is None or session is None or raw_session is None or raw_csrf is None:
            payload = SessionResponse(
                root=AnonymousSession(schema_version=1, authenticated=False, is_admin=False)
            )
        else:
            if not csrf_token_matches(
                session=session, session_key=service.session_hmac_key, token=raw_csrf
            ):
                payload = SessionResponse(
                    root=AnonymousSession(schema_version=1, authenticated=False)
                )
            else:
                if session.avatar_asset_key is None:
                    avatar = PlaceholderAvatarRef(
                        kind="placeholder",
                        alt=f"{session.display_name}のアバター",
                        fallback_variant="cyan",
                    )
                else:
                    avatar = ImageAvatarRef(
                        kind="image",
                        url=service.avatar_url(asset_key=session.avatar_asset_key),
                        alt=f"{session.display_name}のアバター",
                        fallback_variant="cyan",
                    )
                payload = SessionResponse(
                    root=AuthenticatedSession(
                        schema_version=1,
                        authenticated=True,
                        user=SessionUser(display_name=session.display_name, avatar=avatar),
                        csrf_token=raw_csrf,
                        is_admin=service.is_admin(session) if include_admin else False,
                        discord_profile=(
                            session_discord_profile(
                                session=session,
                                session_key=service.session_hmac_key,
                                raw_session=raw_session,
                                now=now,
                            )
                            if contract == "account-v1"
                            else None
                        ),
                    )
                )
        response_payload = payload.model_dump(by_alias=True, mode="json")
        if contract != "account-v1":
            response_payload.pop("discordProfile", None)
        if not include_admin:
            response_payload.pop("isAdmin", None)
        return json_response(200, response_payload)


class ReadHttpController:
    """Authenticate then expose Records and insights reads."""

    def __init__(
        self,
        *,
        store: AuthStore,
        session_key: bytes,
        records: RecordsReadService,
        gallery: Callable[[], GalleryReadService] | None = None,
        momotalk: Callable[[], MomotalkReadService] | None = None,
        mobile_store: MobileSessionReader | None = None,
        clock: Callable[[], datetime] | None = None,
        allowed_origin: str | None = None,
    ) -> None:
        self._store = store
        self._session_key = session_key
        self._records = records
        self._gallery = gallery
        self._momotalk = momotalk
        self._mobile_store = mobile_store
        self._clock = clock if clock is not None else lambda: datetime.now(UTC)
        self._allowed_origin = allowed_origin

    def handle(self, event: Mapping[str, Any], *, now: datetime) -> dict[str, Any]:
        request = parse_request(event)
        try:
            include_affection_reasons = False
            include_attachments = False
            include_attachment_count = False
            include_follow_ups = False
            include_illustration = False
            session = None
            mobile_session = None
            raw_token = _read_bearer_token(
                event.get("headers") or {}, has_cookies=bool(event.get("cookies"))
            )
            if raw_token is not None:
                if request.route_key not in MOBILE_READ_ROUTES or self._mobile_store is None:
                    raise AuthFailure("session_required")
                mobile_session = authenticate_mobile_session(
                    store=self._mobile_store,
                    session_key=self._session_key,
                    raw_token=raw_token,
                    clock=self._clock,
                )
                if mobile_session is None:
                    raise AuthFailure("session_required")
            else:
                session = authenticate_browser_session(
                    store=self._store,
                    session_key=self._session_key,
                    raw_session=request.cookies.get(SESSION_COOKIE_NAME),
                    now=now,
                )
                if session is None:
                    raise AuthFailure("session_required")
            if request.route_key == "GET /api/v1/gallery" or request.route_key.startswith(
                "GET /api/v1/gallery/"
            ):
                viewer = mobile_session or session
                if viewer is None:
                    raise AuthFailure("session_required")
                result = self._gallery_read(request, viewer, now)
            elif request.route_key.startswith("GET /api/v1/momotalk/"):
                result = self._momotalk_read(request, now)
            elif request.route_key == "GET /api/v1/records":
                query = _query(request.raw_query)
                if not set(query).issubset({"cursor", "limit", "sort", "winner", "contract"}):
                    raise ReadFailure("REQUEST_INVALID", 400)
                contract = _optional_single(query, "contract")
                if contract not in {None, "record-attachments-v1", "record-followups-v1"}:
                    raise ReadFailure("REQUEST_INVALID", 400)
                include_follow_ups = contract == "record-followups-v1"
                include_attachment_count = contract is not None
                result = self._records.list_records(
                    query=ListQuery(
                        limit=_limit(_optional_single(query, "limit")),
                        sort=_sort(_optional_single(query, "sort")),
                        winner=_winner(_optional_single(query, "winner")),
                        cursor=_optional_single(query, "cursor"),
                    ),
                    now=now,
                    **({"include_follow_ups": True} if include_follow_ups else {}),
                )
            elif request.route_key == "GET /api/v1/records/sync-index":
                query = _query(request.raw_query)
                contract = _optional_single(query, "contract")
                if not set(query).issubset({"cursor", "contract"}) or contract not in {
                    None,
                    "record-followups-v1",
                    "record-illustration-v1",
                }:
                    raise ReadFailure("REQUEST_INVALID", 400)
                result = self._records.get_sync_index(
                    cursor=_optional_single(query, "cursor"),
                    now=now,
                    **({"include_follow_ups": True} if contract is not None else {}),
                    **(
                        {"include_illustration": True}
                        if contract == "record-illustration-v1"
                        else {}
                    ),
                )
            elif request.route_key == "POST /api/v1/records/search":
                if session is None:
                    raise AuthFailure("session_required")
                require_same_origin(
                    origin=request.headers.get("origin"), allowed_origin=self._allowed_origin or ""
                )
                require_csrf_submission(
                    session=session,
                    session_key=self._session_key,
                    raw_csrf=request.cookies.get(CSRF_COOKIE_NAME),
                    csrf_header=request.headers.get("x-csrf-token"),
                )
                query = _query(request.raw_query)
                if not set(query).issubset({"contract"}) or request.path_parameters:
                    raise ReadFailure("REQUEST_INVALID", 400)
                contract = _optional_single(query, "contract")
                if contract not in {None, "record-attachments-v1", "record-followups-v1"}:
                    raise ReadFailure("REQUEST_INVALID", 400)
                include_follow_ups = contract == "record-followups-v1"
                include_attachment_count = contract is not None
                result = self._records.search_records(
                    query=_search_body(event, request),
                    now=now,
                    **({"include_follow_ups": True} if include_follow_ups else {}),
                )
            elif request.route_key == "GET /api/v1/records/requesters":
                query = _query(request.raw_query)
                if not set(query).issubset({"cursor"}) or request.path_parameters:
                    raise ReadFailure("REQUEST_INVALID", 400)
                result = self._records.list_requesters(
                    cursor=_optional_single(query, "cursor"), now=now
                )
            elif request.route_key == "GET /api/v1/records/{recordId}/follow-ups":
                query = _query(request.raw_query)
                if not set(query).issubset({"cursor"}):
                    raise ReadFailure("REQUEST_INVALID", 400)
                result = self._records.get_follow_ups(
                    record_id=request.path_parameters.get("recordId", ""),
                    cursor=_optional_single(query, "cursor"),
                    now=now,
                    mobile=raw_token is not None,
                )
            elif request.route_key == "GET /api/v1/records/{recordId}":
                query = _query(request.raw_query)
                if not set(query).issubset({"contract"}):
                    raise ReadFailure("REQUEST_INVALID", 400)
                contract = _optional_single(query, "contract")
                if contract not in {
                    None,
                    "affection-reasons-v1",
                    "record-images-v1",
                    "record-followups-v1",
                    "record-illustration-v1",
                }:
                    raise ReadFailure("REQUEST_INVALID", 400)
                include_illustration = contract == "record-illustration-v1"
                include_follow_ups = include_illustration or contract == "record-followups-v1"
                include_affection_reasons = contract is not None
                include_attachments = include_follow_ups or contract == "record-images-v1"
                result = self._records.get_record(
                    record_id=request.path_parameters.get("recordId", ""),
                    now=now,
                    **({"include_follow_ups": True} if include_follow_ups else {}),
                    **({"include_illustration": True} if include_illustration else {}),
                )
            elif request.route_key == "GET /api/v1/insights/rankings":
                if request.raw_query:
                    raise ReadFailure("REQUEST_INVALID", 400)
                result = self._records.get_rankings(now=now)
            elif request.route_key == "GET /api/v1/insights/affection-rankings":
                query = _query(request.raw_query)
                if not set(query).issubset({"cursor", "limit", "view"}):
                    raise ReadFailure("REQUEST_INVALID", 400)
                view = _optional_single(query, "view")
                if view not in {None, "participants", "requesters"}:
                    raise ReadFailure("REQUEST_INVALID", 400)
                ranking_query = AffectionRankingQuery(
                    limit=_affection_limit(_optional_single(query, "limit")),
                    cursor=_optional_single(query, "cursor"),
                    view="requesters" if view == "requesters" else "participants",
                )
                if view == "requesters":
                    result = self._records.get_requester_affection_rankings(
                        query=ranking_query, now=now
                    )
                else:
                    result = self._records.get_affection_rankings(query=ranking_query, now=now)
            elif request.route_key == "GET /api/v1/insights/costs":
                query = _query(request.raw_query)
                contract = _optional_single(query, "contract")
                if not set(query).issubset({"period", "contract"}) or (
                    contract is not None and contract not in COST_CONTRACTS
                ):
                    raise ReadFailure("REQUEST_INVALID", 400)
                result = self._records.get_costs(
                    period=_cost_period(_optional_single(query, "period")),
                    now=now,
                    include_subscription_credits=contract is not None,
                    include_openai_breakdown=contract
                    in {"openai-breakdown-v1", "aws-breakdown-v1"},
                    include_aws_breakdown=contract == "aws-breakdown-v1",
                )
            else:
                return error_response(404, "ROUTE_NOT_FOUND", request.request_id)
            payload = result.model_dump(by_alias=True, mode="json")
            if request.route_key in {"GET /api/v1/gallery", "GET /api/v1/gallery/{cardId}"}:
                cards = payload["items"] if "items" in payload else (payload["card"],)
                for card in cards:
                    collector = card.get("collector")
                    if collector is not None and collector.get("avatar") is None:
                        collector.pop("avatar", None)
            if (
                request.route_key
                in {
                    "GET /api/v1/records",
                    "POST /api/v1/records/search",
                }
                and not include_attachment_count
            ):
                # Existing Web clients reject response fields they did not negotiate.
                for item in payload["items"]:
                    item.pop("attachmentCount", None)
            if request.route_key in {
                "GET /api/v1/records",
                "POST /api/v1/records/search",
                "GET /api/v1/records/{recordId}",
            }:
                for record_payload in payload.get("items", (payload,)):
                    for field in ("parentRecordId", "parentQuestionPreview", "hasFollowUps"):
                        if not include_follow_ups or record_payload.get(field) is None:
                            record_payload.pop(field, None)
            if request.route_key == "GET /api/v1/records/{recordId}" and not include_attachments:
                payload.pop("attachments", None)
            if request.route_key == "GET /api/v1/records/{recordId}" and (
                not include_illustration or payload.get("winnerIllustration") is None
            ):
                payload.pop("winnerIllustration", None)
            if (
                request.route_key == "GET /api/v1/records/{recordId}"
                and not include_affection_reasons
                and payload.get("affection") is not None
            ):
                for participant in payload["affection"]["participants"]:
                    participant.pop("reason", None)
                    participant.pop("reasonStatus", None)
            if request.route_key == "GET /api/v1/insights/affection-rankings":
                _omit_zero_reset_counts(payload)
            return json_response(200, payload)
        except AuthFailure as error:
            status = {
                "oauth_request_invalid": 400,
                "session_required": 401,
                "origin_invalid": 403,
                "csrf_invalid": 403,
            }.get(error.code, 503)
            response = error_response(status, _public_error_code(error.code), request.request_id)
            if status == 401 and "authorization" in request.headers:
                response["headers"] = {**JSON_HEADERS, "WWW-Authenticate": "Bearer"}
            return response
        except ReadFailure as error:
            return error_response(error.status, error.code, request.request_id)

    def _gallery_read(
        self, request: Request, viewer: GalleryViewer, now: datetime
    ) -> (
        GalleryListResponse
        | GalleryCollectionListResponse
        | GalleryDetailResponse
        | GalleryThumbnailsResponse
        | GalleryOriginalResponse
        | GalleryRosterResponse
        | GallerySchoolLogosResponse
    ):
        if self._gallery is None:
            raise ReadFailure("GALLERY_UNAVAILABLE", 503)
        query = _query(request.raw_query)
        if request.route_key == "GET /api/v1/gallery/school-logos" and not query:
            return self._gallery().get_school_logos()
        if request.route_key == "GET /api/v1/gallery/roster" and not query:
            return self._gallery().get_roster()
        if request.route_key == "GET /api/v1/gallery" and set(query) <= {"cursor", "contract"}:
            cursor = _optional_single(query, "cursor")
            contract = _optional_single(query, "contract")
            if contract == GALLERY_COLLECTION_CONTRACT:
                return self._gallery().list_collection_cards(cursor=cursor, viewer=viewer, now=now)
            return self._gallery().list_cards(
                cursor=cursor, viewer=viewer, now=now, include_avatars=_gallery_avatars(contract)
            )
        if request.route_key == "GET /api/v1/gallery/{cardId}" and set(query) <= {"contract"}:
            return self._gallery().get_card(
                card_id=request.path_parameters.get("cardId", ""),
                viewer=viewer,
                include_avatars=_gallery_avatars(_optional_single(query, "contract")),
            )
        if request.route_key == "GET /api/v1/gallery/thumbnails" and set(query) == {"ids"}:
            ids = _required_single(query, "ids")
            if len(ids) > 1943:
                raise ReadFailure("REQUEST_INVALID", 400)
            return self._gallery().get_thumbnails(ids=tuple(ids.split(",")), now=now)
        if query or request.route_key in {"GET /api/v1/gallery", "GET /api/v1/gallery/thumbnails"}:
            raise ReadFailure("REQUEST_INVALID", 400)
        card_id = request.path_parameters.get("cardId", "")
        if request.route_key == "GET /api/v1/gallery/{cardId}/original":
            return self._gallery().get_original(card_id=card_id, now=now)
        raise ReadFailure("ROUTE_NOT_FOUND", 404)

    def _momotalk_read(self, request: Request, now: datetime) -> Any:
        from shittim_records.momotalk import MomotalkFailure

        if self._momotalk is None:
            raise ReadFailure("MOMOTALK_UNAVAILABLE", 503)
        query = _query(request.raw_query)
        try:
            if request.route_key == "GET /api/v1/momotalk/weeks/{weekId}/rooms/{roomId}":
                if not set(query).issubset({"contract"}):
                    raise ReadFailure("REQUEST_INVALID", 400)
                contract = _optional_single(query, "contract")
                if contract is not None and contract not in MOMOTALK_ROOM_CONTRACTS:
                    raise ReadFailure("REQUEST_INVALID", 400)
                return self._momotalk().get_room(
                    week_id=request.path_parameters.get("weekId", ""),
                    room_id=request.path_parameters.get("roomId", ""),
                    now=now,
                    contract=contract,
                )
            if not set(query).issubset({"limit", "cursor"}):
                raise ReadFailure("REQUEST_INVALID", 400)
            limit = _affection_limit(_optional_single(query, "limit"))
            cursor = _optional_single(query, "cursor")
            if request.route_key == "GET /api/v1/momotalk/weeks":
                return self._momotalk().list_weeks(limit=limit, cursor=cursor, now=now)
            week_id = request.path_parameters.get("weekId", "")
            if request.route_key == "GET /api/v1/momotalk/weeks/{weekId}/rooms":
                return self._momotalk().list_rooms(
                    week_id=week_id, limit=limit, cursor=cursor, now=now
                )
            raise ReadFailure("ROUTE_NOT_FOUND", 404)
        except MomotalkFailure as error:
            raise ReadFailure(error.code, error.status) from error
        except ReadFailure, AuthFailure:
            raise
        except Exception:
            # Storage and validation exceptions can contain generated/private text.
            raise ReadFailure("MOMOTALK_UNAVAILABLE", 503) from None


def _search_body(event: Mapping[str, Any], request: Request) -> RecordSearchRequest:
    raw = event.get("body")
    if (
        event.get("isBase64Encoded")
        or not isinstance(raw, str)
        or not raw
        or len(raw.encode("utf-8")) > MAX_SEARCH_BODY_BYTES
        or request.headers.get("content-type", "").partition(";")[0].strip().lower()
        != "application/json"
    ):
        raise ReadFailure("REQUEST_INVALID", 400)
    try:
        payload = json.loads(raw, object_pairs_hook=_unique_search_fields)
        return RecordSearchRequest.model_validate(payload)
    except ValueError:
        # Validation exceptions contain input text; expose only the stable public failure.
        raise ReadFailure("REQUEST_INVALID", 400) from None


def _unique_search_fields(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    payload: dict[str, Any] = {}
    for name, value in pairs:
        if name in payload:
            raise ValueError("duplicate search field")
        payload[name] = value
    return payload


def _read_bearer_token(headers: Mapping[str, str], *, has_cookies: bool) -> str | None:
    """Only an absent Authorization permits Cookie auth; malformed or mixed input never does."""

    values = [value for name, value in headers.items() if name.lower() == "authorization"]
    if not values:
        return None
    if len(values) != 1 or has_cookies or any(name.lower() == "cookie" for name in headers):
        raise AuthFailure("oauth_request_invalid")
    # HTTP API v2 joins repeated headers with commas. The exact format rejects those too.
    value = values[0]
    match = (
        re.fullmatch(r"(?i:Bearer) +([A-Za-z0-9_-]{43})", value) if isinstance(value, str) else None
    )
    if match is None:
        raise AuthFailure("session_required")
    return match[1]


def parse_request(event: Mapping[str, Any]) -> Request:
    route_key = event.get("routeKey")
    request_context = event.get("requestContext")
    if not isinstance(route_key, str) or not isinstance(request_context, Mapping):
        raise ValueError("HTTP API event is invalid")
    request_id = request_context.get("requestId")
    if not isinstance(request_id, str) or not request_id:
        raise ValueError("HTTP API event has no request ID")
    headers = event.get("headers") or {}
    path = event.get("pathParameters") or {}
    if not isinstance(headers, Mapping) or not isinstance(path, Mapping):
        raise ValueError("HTTP API event fields are invalid")
    raw_cookies = event.get("cookies") or []
    if not isinstance(raw_cookies, list) or any(not isinstance(item, str) for item in raw_cookies):
        raise ValueError("HTTP API cookies are invalid")
    return Request(
        route_key=route_key,
        request_id=request_id,
        raw_query=str(event.get("rawQueryString") or ""),
        headers={str(key).lower(): str(value) for key, value in headers.items()},
        cookies=_cookies(raw_cookies),
        path_parameters={str(key): str(value) for key, value in path.items()},
    )


def json_response(status: int, payload: object) -> dict[str, Any]:
    return {
        "statusCode": status,
        "headers": JSON_HEADERS,
        "body": json.dumps(payload, ensure_ascii=False, separators=(",", ":")),
    }


def error_response(status: int, code: str, request_id: str) -> dict[str, Any]:
    message = {
        "AUTHENTICATION_REQUIRED": "ログインが必要です。",
        "RECORD_NOT_FOUND": "指定された記録は見つかりませんでした。",
        "ROUTE_NOT_FOUND": "指定されたAPIは存在しません。",
        "REQUEST_INVALID": "リクエストが正しくありません。",
        "MOBILE_GRANT_INVALID": "アプリに戻り、ログインをやり直してください。",
        "CSRF_INVALID": "画面を再読み込みしてから、もう一度お試しください。",
        "ORIGIN_INVALID": "この画面からは操作できません。",
        "IDEMPOTENCY_KEY_INVALID": "操作識別子が正しくありません。",
        "CURSOR_INVALID": "ページ情報が正しくありません。",
        "DEBATE_RECHARGING": "シッテムの箱充電切れ。充電完了まで議論を開始できません。",
        "INSIGHTS_UNAVAILABLE": "集計を準備しています。",
        "ADMIN_ACCESS_DENIED": "この操作を実行する権限がありません。",
        "ADMIN_STATUS_UNAVAILABLE": "稼働状況を取得できません。",
        "ADMIN_STATUS_INVALID": "稼働状況を確認できません。",
        "PROMPT_INVALID": "プロンプトの入力内容が正しくありません。",
        "PROMPT_REVISION_INVALID": "プロンプトのrevisionが正しくありません。",
        "PROMPT_REVISION_NOT_FOUND": "指定されたrevisionは見つかりませんでした。",
        "PROMPT_REVISION_CONFLICT": "別の画面でプロンプトが更新されました。",
        "PROMPT_CONTENT_UNCHANGED": "プロンプトの内容は変更されていません。",
        "SYSTEM_PROMPT_CONFIRMATION_REQUIRED": "システムプロンプトの変更確認が必要です。",
        "IDEMPOTENCY_CONFLICT": "同じ操作識別子を別の変更へ使用できません。",
        "PROMPT_CONFIGURATION_CONFLICT": "プロンプトの保存内容が競合しました。",
        "PROMPT_CONFIGURATION_UNAVAILABLE": "プロンプト設定を利用できません。",
        "PROMPT_CONFIGURATION_INVALID": "プロンプト設定を確認できません。",
        "MEMORIAL_NOT_UNLOCKED": "まだメモリアルロビーにはログインできません。",
        "MEMORIAL_UPLOAD_NOT_ALLOWED": "現在は画像をアップロードできません。",
        "MEMORIAL_UPLOAD_REQUIRED": "画像をアップロードしてから開放してください。",
        "MEMORIAL_UPLOAD_EXPIRED": "画像のアップロード期限が切れました。",
        "MEMORIAL_GENERATION_CONFIRMATION_REQUIRED": "画像生成の確認が必要です。",
        "MEMORIAL_RESET_CONFIRMATION_REQUIRED": "親愛度リセットの確認が必要です。",
        "MEMORIAL_RESET_NOT_ALLOWED": "生成中は親愛度をリセットできません。",
        "MEMORIAL_STATE_CONFLICT": "メモリアルロビーの状態が更新されました。",
        "MEMORIAL_RECOVERY_REQUIRED": (
            "生成結果が残っています。もう一度メモリアルロビーを開放してください。"
        ),
        "MEMORIAL_GENERATION_ATTEMPTS_EXHAUSTED": (
            "画像生成の試行上限に達しました。親愛度をリセットして再度開放してください。"
        ),
        "MEMORIAL_NOT_FOUND": "指定された思い出は見つかりませんでした。",
        "MEMORIAL_PROVIDER_RATE_LIMITED": "画像生成が混み合っています。",
        "MEMORIAL_PROVIDER_UNAVAILABLE": "画像生成を一時的に利用できません。",
        "MEMORIAL_QUEUE_UNAVAILABLE": "画像生成の受付を一時的に利用できません。",
        "MEMORIAL_UPLOAD_UNAVAILABLE": "画像アップロードを一時的に利用できません。",
        "MEMORIAL_STORAGE_UNAVAILABLE": "思い出の保存先を一時的に利用できません。",
        "MEMORIAL_UNAVAILABLE": "メモリアルロビーを一時的に利用できません。",
    }.get(code, "議事録サービスを利用できません。")
    payload = ErrorResponse(error=ErrorBody(code=code, message=message, request_id=request_id))
    return json_response(status, payload.model_dump(by_alias=True, mode="json"))


def redirect(location: str, *, cookies: list[str]) -> dict[str, Any]:
    return {
        "statusCode": 302,
        "headers": {**REDIRECT_HEADERS, "Location": location},
        "cookies": cookies,
        "body": "",
    }


def empty(status: int, *, cookies: list[str]) -> dict[str, Any]:
    return {"statusCode": status, "headers": JSON_HEADERS, "cookies": cookies, "body": ""}


def _query(raw: str) -> dict[str, list[str]]:
    try:
        return parse_qs(raw, keep_blank_values=True, strict_parsing=True, max_num_fields=20)
    except ValueError:
        raise AuthFailure("oauth_request_invalid") from None


def _required_single(query: Mapping[str, list[str]], name: str) -> str:
    values = query.get(name)
    if values is None or len(values) != 1 or not values[0]:
        raise AuthFailure("oauth_request_invalid")
    return values[0]


def _optional_single(query: Mapping[str, list[str]], name: str) -> str | None:
    values = query.get(name)
    if values is None:
        return None
    if len(values) != 1 or not values[0]:
        raise AuthFailure("oauth_request_invalid")
    return values[0]


def _gallery_avatars(contract: str | None) -> bool:
    if contract not in {None, GALLERY_AVATAR_CONTRACT}:
        raise ReadFailure("REQUEST_INVALID", 400)
    return contract is not None


def _limit(value: str | None) -> int:
    if value is None:
        return 12
    try:
        parsed = int(value)
    except ValueError:
        raise ReadFailure("REQUEST_INVALID", 400) from None
    if str(parsed) != value or not 1 <= parsed <= 50:
        raise ReadFailure("REQUEST_INVALID", 400)
    return parsed


def _affection_limit(value: str | None) -> int:
    if value is None:
        return 50
    try:
        parsed = int(value)
    except ValueError:
        raise ReadFailure("REQUEST_INVALID", 400) from None
    if str(parsed) != value or not 1 <= parsed <= 50:
        raise ReadFailure("REQUEST_INVALID", 400)
    return parsed


def _winner(value: str | None) -> Any:
    if value is None:
        return None
    if value not in {"participant-a", "participant-b", "participant-c"}:
        raise ReadFailure("REQUEST_INVALID", 400)
    return value


def _sort(value: str | None) -> Any:
    if value is None:
        return "newest"
    if value not in {"newest", "oldest"}:
        raise ReadFailure("REQUEST_INVALID", 400)
    return value


def _cost_period(value: str | None) -> Any:
    if value is None:
        return "week"
    if value not in {"today", "week", "month", "all"}:
        raise ReadFailure("REQUEST_INVALID", 400)
    return value


def _omit_zero_reset_counts(payload: dict[str, Any]) -> None:
    """Keep the PR1 wire response compatible with cached pre-reset validators."""

    rankings = payload.get("rankings")
    if not isinstance(rankings, list):
        return
    for ranking in rankings:
        if not isinstance(ranking, dict):
            continue
        entries = ranking.get("entries")
        if not isinstance(entries, list):
            continue
        for entry in entries:
            if isinstance(entry, dict) and entry.get("resetCount") == 0:
                entry.pop("resetCount")


def _cookies(values: list[str]) -> dict[str, str]:
    result: dict[str, str] = {}
    for value in values:
        parsed = SimpleCookie()
        parsed.load(value)
        for name, morsel in parsed.items():
            if name in result:
                raise ValueError("duplicate HTTP cookie")
            result[name] = morsel.value
    return result


def _header(headers: Mapping[str, str], name: str) -> str | None:
    return headers.get(name.lower())


def _public_error_code(code: str) -> str:
    return {
        "return_to_invalid": "REQUEST_INVALID",
        "oauth_request_invalid": "REQUEST_INVALID",
        "session_required": "AUTHENTICATION_REQUIRED",
        "csrf_invalid": "CSRF_INVALID",
        "origin_invalid": "ORIGIN_INVALID",
    }.get(code, "RECORDS_UNAVAILABLE")


def _clear_oauth_cookie() -> str:
    return f"{OAUTH_COOKIE_NAME}=; Path=/; Max-Age=0; Secure; SameSite=Lax; HttpOnly"
