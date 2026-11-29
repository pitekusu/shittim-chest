"""AWS adapters for the authenticated Records read API."""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, Literal, cast

if TYPE_CHECKING:
    from mypy_boto3_dynamodb.client import DynamoDBClient
    from mypy_boto3_dynamodb.type_defs import AttributeValueTypeDef
    from mypy_boto3_s3.client import S3Client
    from mypy_boto3_ssm.client import SSMClient

from shittim_chest.adapters.dynamodb.codec import marshal_item, unmarshal_item
from shittim_chest.adapters.dynamodb.serializer import DynamoItem
from shittim_chest.domain.attachments import DebateImage

from shittim_records.auth import AuthFailure
from shittim_records.read_api import (
    ArchivePage,
    ParticipantSlot,
    ReadFailure,
    RequesterProfile,
    SortOrder,
)

if TYPE_CHECKING:
    from shittim_records.costs import OpenAISubscription, StoredDailyCost, StoredDailyRate

MAX_BATCH_GET_ATTEMPTS = 5


class ReadConfigurationRepository:
    """Load only the Session HMAC key needed by the Read Lambda."""

    def __init__(self, client: SSMClient, parameter_name: str) -> None:
        self._client = client
        self._name = parameter_name
        self._cached: bytes | None = None

    def load_session_key(self) -> bytes:
        if self._cached is not None:
            return self._cached
        response = self._client.get_parameters(Names=[self._name], WithDecryption=True)
        if response.get("InvalidParameters"):
            raise AuthFailure("configuration_unavailable")
        parameters = response.get("Parameters", [])
        if len(parameters) != 1 or parameters[0].get("Name") != self._name:
            raise AuthFailure("configuration_unavailable")
        key = parameters[0].get("Value", "").encode()
        if len(key) < 32:
            raise AuthFailure("configuration_invalid")
        self._cached = key
        return key


class DynamoRecordsReader:
    """Read immutable archive records and expiring requester profiles."""

    def __init__(
        self,
        client: DynamoDBClient,
        s3_client: S3Client,
        *,
        archive_table_name: str,
        statistics_table_name: str,
        session_table_name: str,
        media_bucket_name: str,
    ) -> None:
        self._client = client
        self._s3 = s3_client
        self._archive_table = archive_table_name
        self._statistics_table = statistics_table_name
        self._session_table = session_table_name
        self._media_bucket = media_bucket_name

    def list_meta(
        self,
        *,
        limit: int,
        sort: SortOrder,
        winner: ParticipantSlot | None,
        exclusive_start_key: DynamoItem | None,
    ) -> ArchivePage:
        index_name = "gsi2" if winner else "gsi1"
        partition_value = f"WINNER#{winner}" if winner else "ARCHIVE#COMPLETED"
        pk_name = f"{index_name}pk"
        expression = "#pk = :pk"
        values: DynamoItem = {":pk": partition_value}
        parameters: dict[str, Any] = {
            "TableName": self._archive_table,
            "IndexName": index_name,
            "KeyConditionExpression": expression,
            "ExpressionAttributeNames": {"#pk": pk_name},
            "ExpressionAttributeValues": marshal_item(values),
            "ScanIndexForward": sort == "oldest",
            "Limit": limit,
        }
        if exclusive_start_key is not None:
            parameters["ExclusiveStartKey"] = marshal_item(exclusive_start_key)
        response = self._client.query(**parameters)
        items = tuple(unmarshal_item(item) for item in response.get("Items", []))
        if any(item.get("record_type") != "archive_meta" for item in items):
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        raw_key = response.get("LastEvaluatedKey")
        last_key = None if not raw_key else unmarshal_item(raw_key)
        return ArchivePage(items=items, last_evaluated_key=last_key, index_name=index_name)

    def load_record(self, *, record_id: str) -> tuple[DynamoItem, ...]:
        items: list[DynamoItem] = []
        start_key: dict[str, AttributeValueTypeDef] | None = None
        while True:
            parameters: dict[str, Any] = {
                "TableName": self._archive_table,
                "KeyConditionExpression": "PK = :pk",
                "ExpressionAttributeValues": marshal_item({":pk": f"RECORD#{record_id}"}),
                "ConsistentRead": True,
            }
            if start_key is not None:
                parameters["ExclusiveStartKey"] = start_key
            response = self._client.query(**parameters)
            items.extend(unmarshal_item(item) for item in response.get("Items", []))
            start_key = response.get("LastEvaluatedKey")
            if not start_key:
                break
        return tuple(items)

    def follow_up_parents(self, record_ids: tuple[str, ...]) -> frozenset[str]:
        if not record_ids:
            return frozenset()
        partitions = {f"RECORD-FOLLOWUPS#{record_id}": record_id for record_id in record_ids}
        request_items: dict[str, Any] = {
            self._archive_table: {
                "Keys": [marshal_item({"PK": pk, "SK": "META"}) for pk in partitions],
                "ConsistentRead": True,
            }
        }
        found: set[str] = set()
        for _attempt in range(MAX_BATCH_GET_ATTEMPTS):
            response = self._client.batch_get_item(RequestItems=request_items)
            for raw in response.get("Responses", {}).get(self._archive_table, []):
                item = unmarshal_item(raw)
                pk = item.get("PK")
                if not isinstance(pk, str) or pk not in partitions or item.get("SK") != "META":
                    raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
                found.add(partitions[pk])
            unprocessed = response.get("UnprocessedKeys", {})
            if not unprocessed:
                return frozenset(found)
            request_items = cast(dict[str, Any], unprocessed)
        raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)

    def load_follow_ups(
        self,
        record_id: str,
        *,
        after: str | None,
    ) -> tuple[tuple[DynamoItem, ...], str | None]:
        pk = f"RECORD-FOLLOWUPS#{record_id}"
        parameters: dict[str, Any] = {
            "TableName": self._archive_table,
            "KeyConditionExpression": "PK = :pk AND begins_with(SK, :prefix)",
            "ExpressionAttributeValues": marshal_item({":pk": pk, ":prefix": "CHILD#"}),
            "ScanIndexForward": False,
            "ConsistentRead": True,
            "Limit": 12,
        }
        if after is not None:
            parameters["ExclusiveStartKey"] = marshal_item({"PK": pk, "SK": after})
        response = self._client.query(**parameters)
        rows = tuple(unmarshal_item(item) for item in response.get("Items", []))
        if any(
            row.get("PK") != pk
            or row.get("record_id") == record_id
            or row.get("SK") != f"CHILD#{row.get('completed_at')}#{row.get('record_id')}"
            for row in rows
        ):
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        raw_key = response.get("LastEvaluatedKey")
        next_key = unmarshal_item(raw_key).get("SK") if raw_key else None
        if next_key is not None and (
            not isinstance(next_key, str) or not next_key.startswith("CHILD#")
        ):
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        return rows, next_key

    def load_record_meta(self, record_id: str) -> DynamoItem | None:
        return self._load_archive_meta(f"RECORD#{record_id}")

    def has_follow_up_source(self, record_id: str) -> bool:
        item = self._load_archive_meta(f"RECORD-SOURCE#{record_id}")
        return item is not None and item.get("record_id") == record_id

    def _load_archive_meta(self, pk: str) -> DynamoItem | None:
        response = self._client.get_item(
            TableName=self._archive_table,
            Key=marshal_item({"PK": pk, "SK": "META"}),
            ProjectionExpression="PK, SK, record_id, schema_version, record_type",
            ConsistentRead=True,
        )
        raw = response.get("Item")
        return unmarshal_item(raw) if raw is not None else None

    def load_ranking_snapshots(self) -> tuple[DynamoItem, ...]:
        response = self._client.transact_get_items(
            TransactItems=[
                {
                    "Get": {
                        "TableName": self._statistics_table,
                        "Key": marshal_item({"PK": pk, "SK": "CURRENT"}),
                    }
                }
                for pk in ("RANKING#WINS", "RANKING#REQUESTS")
            ]
        )
        return tuple(
            unmarshal_item(raw["Item"])
            for raw in response.get("Responses", [])
            if raw.get("Item") is not None
        )

    def load_affection_ranking_pointer(self) -> DynamoItem | None:
        response = self._client.get_item(
            TableName=self._statistics_table,
            Key=marshal_item({"PK": "RANKING#AFFECTION", "SK": "CURRENT"}),
            ConsistentRead=True,
        )
        raw = response.get("Item")
        return None if raw is None else unmarshal_item(raw)

    def load_affection_ranking_generation(
        self, *, generation_id: str, view: Literal["participants", "requesters"] = "participants"
    ) -> DynamoItem | None:
        response = self._client.get_item(
            TableName=self._statistics_table,
            Key=marshal_item(
                {
                    "PK": f"RANKING#AFFECTION#GEN#{generation_id}",
                    "SK": "REQUESTERS#META" if view == "requesters" else "META",
                }
            ),
            ConsistentRead=True,
        )
        raw = response.get("Item")
        return None if raw is None else unmarshal_item(raw)

    def load_affection_ranking_pages(
        self,
        *,
        generation_id: str,
        page_indices: tuple[int, ...],
        view: Literal["participants", "requesters"] = "participants",
    ) -> tuple[DynamoItem, ...]:
        if not page_indices:
            return ()
        request_items: dict[str, Any] = {
            self._statistics_table: {
                "Keys": [
                    marshal_item(
                        {
                            "PK": f"RANKING#AFFECTION#GEN#{generation_id}",
                            "SK": (
                                f"REQUESTERS#PAGE#{index:06d}"
                                if view == "requesters"
                                else f"PAGE#{index:06d}"
                            ),
                        }
                    )
                    for index in page_indices
                ],
                "ConsistentRead": True,
            }
        }
        items: list[dict[str, AttributeValueTypeDef]] = []
        for _attempt in range(MAX_BATCH_GET_ATTEMPTS):
            response = self._client.batch_get_item(RequestItems=request_items)
            items.extend(response.get("Responses", {}).get(self._statistics_table, []))
            unprocessed = response.get("UnprocessedKeys", {})
            if not unprocessed:
                break
            request_items = cast(dict[str, Any], unprocessed)
        else:
            raise ReadFailure("INSIGHTS_UNAVAILABLE", 503)
        return tuple(unmarshal_item(raw) for raw in items)

    def load_cost_ledger(
        self,
    ) -> tuple[tuple[StoredDailyCost, ...], tuple[StoredDailyRate, ...]]:
        from shittim_records.cost_adapters import parse_stored_costs, parse_stored_rates

        items: list[DynamoItem] = []
        for partition_key in ("COST#DAILY", "FX#DAILY"):
            start_key: dict[str, AttributeValueTypeDef] | None = None
            while True:
                parameters: dict[str, Any] = {
                    "TableName": self._statistics_table,
                    "KeyConditionExpression": "PK = :pk",
                    "ExpressionAttributeValues": marshal_item({":pk": partition_key}),
                    "ConsistentRead": True,
                }
                if start_key is not None:
                    parameters["ExclusiveStartKey"] = start_key
                response = self._client.query(**parameters)
                items.extend(unmarshal_item(item) for item in response.get("Items", []))
                start_key = response.get("LastEvaluatedKey")
                if not start_key:
                    break
        raw_items = tuple(items)
        return parse_stored_costs(raw_items), parse_stored_rates(raw_items)

    def load_openai_subscription(self) -> OpenAISubscription | None:
        from shittim_records.costs import OpenAISubscription

        response = self._client.get_item(
            TableName=self._statistics_table,
            Key=marshal_item({"PK": "COST#OPENAI_SUBSCRIPTION", "SK": "CONFIG"}),
            ConsistentRead=True,
        )
        raw_item = response.get("Item")
        if raw_item is None:
            return None
        return OpenAISubscription.model_validate(unmarshal_item(raw_item).get("configuration"))

    def load_profiles(self, *, requester_keys: tuple[str, ...]) -> dict[str, RequesterProfile]:
        if not requester_keys:
            return {}
        if len(set(requester_keys)) != len(requester_keys):
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        items: list[dict[str, AttributeValueTypeDef]] = []
        for offset in range(0, len(requester_keys), 100):
            request_items: dict[str, Any] = {
                self._session_table: {
                    "Keys": [
                        marshal_item({"PK": "PROFILE#REQUESTER", "SK": key})
                        for key in requester_keys[offset : offset + 100]
                    ],
                    "ConsistentRead": True,
                }
            }
            for _attempt in range(MAX_BATCH_GET_ATTEMPTS):
                response = self._client.batch_get_item(RequestItems=request_items)
                items.extend(response.get("Responses", {}).get(self._session_table, []))
                unprocessed = response.get("UnprocessedKeys", {})
                if not unprocessed:
                    break
                request_items = cast(dict[str, Any], unprocessed)
            else:
                raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        profiles: dict[str, RequesterProfile] = {}
        for raw in items:
            item = unmarshal_item(raw)
            key = item.get("SK")
            name = item.get("display_name")
            avatar = item.get("avatar_asset_key")
            updated_at = item.get("updated_at")
            legacy_expires_at = item.get("expiresAt")
            if (
                item.get("schema_version") != 1
                or item.get("record_type") != "requester_profile"
                or not isinstance(key, str)
                or key not in requester_keys
                or not isinstance(name, str)
                or not name.strip()
                or (avatar is not None and not isinstance(avatar, str))
                or (updated_at is not None and not isinstance(updated_at, str))
                or (
                    legacy_expires_at is not None
                    and (
                        isinstance(legacy_expires_at, bool)
                        or not isinstance(legacy_expires_at, int)
                    )
                )
                or key in profiles
            ):
                raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
            profiles[key] = RequesterProfile(
                display_name=name,
                avatar_asset_key=avatar,
                updated_at=updated_at,
            )
        return profiles

    def attachment_url(self, image: DebateImage, *, thumbnail: bool = False) -> str:
        key = image.vision_asset_key if thumbnail else image.asset_key
        version = image.vision_asset_version_id if thumbnail else image.asset_version_id
        return sign_private_image(
            self._s3,
            bucket=self._media_bucket,
            key=key,
            version=version,
            content_type="image/webp" if thumbnail else image.content_type,
            expires_in=300,
        )

    def winner_illustration_url(self, *, record_id: str, version: str) -> str:
        return sign_private_image(
            self._s3,
            bucket=self._media_bucket,
            key=f"winner-illustrations/{record_id}.webp",
            version=version,
            content_type="image/webp",
            expires_in=300,
        )

    def avatar_url(self, *, asset_key: str) -> str:
        if not asset_key.startswith(("participants/", "requesters/")):
            raise ReadFailure("ARCHIVE_UNAVAILABLE", 503)
        return self._s3.generate_presigned_url(
            "get_object",
            Params={"Bucket": self._media_bucket, "Key": asset_key},
            ExpiresIn=300,
        )


def sign_private_image(
    client: S3Client,
    *,
    bucket: str,
    key: str,
    version: str | None,
    content_type: str,
    expires_in: int,
) -> str:
    params = {
        "Bucket": bucket,
        "Key": key,
        "ResponseContentType": content_type,
        "ResponseCacheControl": "private, no-store",
    }
    if version:
        params["VersionId"] = version
    return client.generate_presigned_url("get_object", Params=params, ExpiresIn=expires_in)
