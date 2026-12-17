"""OpenAI Costs uses UTC days, including the first day and excluding the next renewal."""

from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from math import ceil

SPEND_LIMIT_USD = Decimal("95")


@dataclass(frozen=True, slots=True)
class SpendPeriod:
    start: date
    end: date


def spend_period(at: datetime) -> SpendPeriod:
    if at.utcoffset() is None:
        raise ValueError("spend period needs a timezone")
    today = at.astimezone(UTC).date()
    first = today.replace(day=1)
    if today.day < 26:
        return SpendPeriod((first - timedelta(days=1)).replace(day=26), today.replace(day=26))
    return SpendPeriod(today.replace(day=26), (first + timedelta(days=32)).replace(day=26))


def recharge_days(at: datetime) -> int:
    return (spend_period(at).end - at.astimezone(UTC).date()).days


def recharge_seconds(at: datetime) -> int:
    renewal = datetime.combine(spend_period(at).end, time.min, tzinfo=UTC)
    return ceil((renewal - at).total_seconds())


def recharge_notice(at: datetime) -> str:
    return (
        "## 🪫 シッテムの箱充電切れ\n"
        "OpenAIのクレジットを使い切ったため、シッテムの箱が起動できなくなりました。\n\n"
        f"> 🔋 シッテムの箱が充電完了するまで**あと{recharge_days(at)}日**です。"
    )
