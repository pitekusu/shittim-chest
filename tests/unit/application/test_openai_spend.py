"""OpenAI Costs and the two intake paths share one UTC renewal boundary."""

from datetime import date, datetime

import pytest

from shittim_chest.application.openai_spend import (
    SpendPeriod,
    recharge_days,
    recharge_notice,
    recharge_seconds,
    spend_period,
)


@pytest.mark.parametrize(
    ("when", "start", "end", "days"),
    [
        ("2026-12-17T12:00:00Z", "2026-11-26", "2026-12-26", 9),
        ("2026-12-26T08:59:59.999999+09:00", "2026-11-26", "2026-12-26", 1),
        ("2026-12-26T09:00:00+09:00", "2026-12-26", "2027-01-26", 31),
        ("2027-01-01T00:00:00Z", "2026-12-26", "2027-01-26", 25),
        ("2027-02-26T00:00:00Z", "2027-02-26", "2027-03-26", 28),
        ("2028-02-26T00:00:00Z", "2028-02-26", "2028-03-26", 29),
    ],
)
def test_renewal_matches_mobile_and_discord(when: str, start: str, end: str, days: int) -> None:
    at = datetime.fromisoformat(when)
    assert spend_period(at) == SpendPeriod(date.fromisoformat(start), date.fromisoformat(end))
    assert recharge_days(at) == days
    assert (days - 1) * 86400 < recharge_seconds(at) <= days * 86400
    assert f"**あと{days}日**" in recharge_notice(at)


def test_renewal_requires_a_timezone() -> None:
    with pytest.raises(ValueError, match="timezone"):
        spend_period(datetime.fromisoformat("2026-12-26"))
