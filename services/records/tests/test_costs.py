"""Deterministic cost collection and JPY view tests."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Literal, cast

import pytest

from shittim_records.costs import (
    COST_CATEGORIES,
    JST,
    CostCategory,
    CostCheckpoint,
    CostCollectionFailed,
    CostCollectionService,
    CostProviderUnavailable,
    CostSourceName,
    OpenAISubscription,
    OpenAISubscriptionGrant,
    OpenAISubscriptionRenewal,
    ProviderDailyCost,
    ProviderDailyRate,
    StoredDailyCost,
    StoredDailyRate,
    build_cost_view,
    period_bounds,
)

NOW = datetime(2026, 8, 23, 3, 17, tzinfo=UTC)
TODAY = date(2026, 8, 23)


class FakeCostSource:
    def __init__(self, source: Literal["AWS", "OPENAI"], *, fail: bool = False) -> None:
        self.source = source
        self.fail = fail
        self.calls: list[tuple[date, date]] = []

    def fetch(self, *, start: date, end: date) -> tuple[ProviderDailyCost, ...]:
        self.calls.append((start, end))
        if self.fail:
            raise CostProviderUnavailable(self.source, "provider_unavailable")
        categories = ("FARGATE", "LAMBDA", "OTHER_AWS") if self.source == "AWS" else ("OPENAI",)
        return tuple(
            ProviderDailyCost(
                cost_date=start + timedelta(days=index),
                category=category,
                amount_usd=Decimal("1"),
                estimated=False,
                components=(("residual", Decimal("1")),) if category == "OTHER_AWS" else (),
            )
            for index in range((end - start).days)
            for category in categories
        )


class FakeRateSource:
    def __init__(self, *, fail: bool = False) -> None:
        self.fail = fail
        self.calls: list[tuple[date, date]] = []

    def fetch(self, *, start: date, end: date) -> tuple[ProviderDailyRate, ...]:
        self.calls.append((start, end))
        if self.fail:
            raise CostProviderUnavailable("FRANKFURTER", "provider_unavailable")
        return tuple(
            ProviderDailyRate(start + timedelta(days=index), Decimal("150"))
            for index in range((end - start).days)
        )


class FakeStore:
    def __init__(self, checkpoints: dict[str, CostCheckpoint] | None = None) -> None:
        self.checkpoints = checkpoints or {}
        self.cost_writes: list[dict[str, object]] = []
        self.rate_writes: list[dict[str, object]] = []
        self.failure_writes: list[dict[str, object]] = []

    def load_checkpoint(self, source: CostSourceName) -> CostCheckpoint | None:
        return self.checkpoints.get(source)

    def save_cost_window(
        self,
        *,
        source: Literal["AWS", "OPENAI"],
        costs: tuple[ProviderDailyCost, ...],
        next_date: date,
        initial_complete: bool,
        collected_at: datetime,
    ) -> None:
        self.cost_writes.append(
            {
                "source": source,
                "costs": costs,
                "next_date": next_date,
                "initial_complete": initial_complete,
                "collected_at": collected_at,
            }
        )
        self.checkpoints[source] = CostCheckpoint(
            source=source,
            next_date=next_date,
            initial_complete=initial_complete,
        )

    def save_rate_window(
        self,
        *,
        rates: tuple[ProviderDailyRate, ...],
        next_date: date,
        initial_complete: bool,
        collected_at: datetime,
    ) -> None:
        self.rate_writes.append(
            {
                "rates": rates,
                "next_date": next_date,
                "initial_complete": initial_complete,
                "collected_at": collected_at,
            }
        )
        self.checkpoints["FRANKFURTER"] = CostCheckpoint(
            source="FRANKFURTER",
            next_date=next_date,
            initial_complete=initial_complete,
        )

    def save_failure(
        self,
        *,
        checkpoint: CostCheckpoint,
        code: str,
        failed_at: datetime,
    ) -> None:
        self.failure_writes.append({"checkpoint": checkpoint, "code": code, "failed_at": failed_at})
        self.checkpoints[checkpoint.source] = CostCheckpoint(
            source=checkpoint.source,
            next_date=checkpoint.next_date,
            initial_complete=checkpoint.initial_complete,
            last_success_at=checkpoint.last_success_at,
            last_failure_code=code,
            last_failure_at=failed_at,
        )


def service(
    *,
    store: FakeStore | None = None,
    aws_fail: bool = False,
    fx_fail: bool = False,
) -> tuple[CostCollectionService, FakeCostSource, FakeCostSource, FakeRateSource, FakeStore]:
    ledger = store or FakeStore()
    aws = FakeCostSource("AWS", fail=aws_fail)
    openai = FakeCostSource("OPENAI")
    rates = FakeRateSource(fail=fx_fail)
    return (
        CostCollectionService(aws=aws, openai=openai, exchange=rates, store=ledger),
        aws,
        openai,
        rates,
        ledger,
    )


def test_initial_collection_commits_six_thirty_day_windows() -> None:
    costs, _aws, openai, _rates, store = service()

    result = costs.refresh(mode="openai", now=NOW)

    assert result[0].windows == 6
    assert result[0].days == 180
    assert result[0].initial_complete is True
    assert openai.calls[0] == (date(2026, 2, 25), date(2026, 3, 27))
    assert openai.calls[-1] == (date(2026, 7, 25), date(2026, 8, 24))
    assert len(store.cost_writes) == 6


def test_completed_collection_refreshes_only_the_latest_seven_days() -> None:
    checkpoint = CostCheckpoint("OPENAI", date(2026, 8, 24), True)
    costs, _aws, openai, _rates, store = service(store=FakeStore({"OPENAI": checkpoint}))

    result = costs.refresh(mode="openai", now=NOW)

    assert result[0].days == 7
    assert openai.calls == [(date(2026, 8, 17), date(2026, 8, 24))]
    assert len(store.cost_writes) == 1


def test_aws_and_exchange_succeed_independently() -> None:
    costs, _aws, _openai, rates, store = service(aws_fail=True)

    with pytest.raises(CostCollectionFailed) as captured:
        costs.refresh(mode="aws_fx", now=NOW)

    assert [summary.source for summary in captured.value.summaries] == ["FRANKFURTER"]
    assert [failure.source for failure in captured.value.failures] == ["AWS"]
    assert len(rates.calls) == 6
    assert len(store.rate_writes) == 6
    assert store.failure_writes == [
        {
            "checkpoint": CostCheckpoint("AWS", date(2026, 2, 25), False),
            "code": "provider_unavailable",
            "failed_at": NOW,
        }
    ]


def test_incomplete_exchange_window_preserves_a_stable_failure_checkpoint() -> None:
    class IncompleteRates(FakeRateSource):
        def fetch(self, *, start: date, end: date) -> tuple[ProviderDailyRate, ...]:
            rates = super().fetch(start=start, end=end)
            return (*rates[:-2], rates[-1])

    store = FakeStore()
    rates = IncompleteRates()
    costs = CostCollectionService(
        aws=FakeCostSource("AWS"),
        openai=FakeCostSource("OPENAI"),
        exchange=rates,
        store=store,
    )

    with pytest.raises(CostCollectionFailed) as captured:
        costs.refresh(mode="aws_fx", now=NOW)

    assert [failure.source for failure in captured.value.failures] == ["FRANKFURTER"]
    assert store.failure_writes == [
        {
            "checkpoint": CostCheckpoint("FRANKFURTER", date(2026, 2, 25), False),
            "code": "cost_data_invalid",
            "failed_at": NOW,
        }
    ]


def test_current_exchange_rate_may_remain_pending_until_after_collection() -> None:
    class PendingCurrentRate(FakeRateSource):
        def fetch(self, *, start: date, end: date) -> tuple[ProviderDailyRate, ...]:
            return super().fetch(start=start, end=end)[:-1]

    store = FakeStore({"FRANKFURTER": CostCheckpoint("FRANKFURTER", date(2026, 8, 24), True)})
    costs = CostCollectionService(
        aws=FakeCostSource("AWS"),
        openai=FakeCostSource("OPENAI"),
        exchange=PendingCurrentRate(),
        store=store,
    )

    summaries = costs.refresh(mode="aws_fx", now=NOW)

    assert [summary.source for summary in summaries] == ["AWS", "FRANKFURTER"]
    assert len(store.rate_writes) == 1
    written_rates = cast(tuple[ProviderDailyRate, ...], store.rate_writes[0]["rates"])
    assert written_rates[-1].rate_date == date(2026, 8, 22)
    assert store.failure_writes == []


def stored_cost(
    day: date,
    category: CostCategory,
    amount: str,
    *,
    estimated: bool = False,
) -> StoredDailyCost:
    return StoredDailyCost(
        cost_date=day,
        category=category,
        amount_usd=Decimal(amount),
        estimated=estimated,
        collected_at=datetime(2026, 8, 23, 0, tzinfo=UTC),
    )


def test_cost_view_uses_same_day_rates_and_jst_timestamps() -> None:
    day = date(2026, 8, 22)
    costs = tuple(
        stored_cost(day, category, str(index)) for index, category in enumerate(COST_CATEGORIES, 1)
    )
    rates = (
        StoredDailyRate(
            rate_date=day,
            usd_jpy=Decimal("150.1234567"),
            collected_at=datetime(2026, 8, 23, 1, tzinfo=UTC),
        ),
    )

    result = build_cost_view(costs=costs, rates=rates, period="all", now=NOW)

    assert result.start_date == day
    assert result.end_date == TODAY
    assert result.amounts_jpy == {
        "FARGATE": "150.123457",
        "LAMBDA": "300.246913",
        "OPENAI": "450.370370",
        "OTHER_AWS": "600.493827",
    }
    assert result.total_jpy == "1501.234567"
    assert result.updated_at is not None and result.updated_at.isoformat().endswith("+09:00")
    assert result.status == "partial"


def test_aws_split_uses_daily_rates_and_preserves_the_rounded_total() -> None:
    yesterday = TODAY - timedelta(days=1)
    earlier = yesterday - timedelta(days=1)
    costs = tuple(
        StoredDailyCost(
            day,
            "OTHER_AWS",
            Decimal("0.000000008"),
            False,
            NOW,
            dynamodb_usd=Decimal("0.000000004"),
            s3_usd=Decimal("0.000000004"),
        )
        for day in (earlier, yesterday, TODAY)
    )
    rates = (StoredDailyRate(yesterday, Decimal("150"), NOW),)
    view = build_cost_view(costs=costs, rates=rates, period="today", now=NOW)
    # Each component alone rounds up to one microyen, but their sum rounds to one too.
    split = view.breakdown(split_aws=True).model_dump(by_alias=True)
    assert split["dynamodb"] == "0.000001"
    assert split["s3"] == split["otherAws"] == "0.000000"
    assert sum(map(Decimal, split.values())) == Decimal(view.total_jpy)
    assert view.breakdown(split_aws=False).other_aws == view.total_jpy == "0.000001"

    # Skip the historical day without a rate, and convert the other two at their own rates.
    view = build_cost_view(
        costs=costs,
        rates=(*rates, StoredDailyRate(TODAY, Decimal("110"), NOW)),
        period="all",
        now=NOW,
    )
    split = view.breakdown(split_aws=True).model_dump(by_alias=True)
    assert split["dynamodb"] == split["s3"] == "0.000001"
    assert split["otherAws"] == "0.000000"
    assert view.status == "partial"


def test_openai_credit_uses_earlier_usage_before_the_selected_period() -> None:
    yesterday = TODAY - timedelta(days=1)
    costs = (
        stored_cost(TODAY, "OPENAI", "4"),
        stored_cost(yesterday, "OPENAI", "3"),
        stored_cost(TODAY, "FARGATE", "1"),
    )
    rates = (
        StoredDailyRate(yesterday, Decimal("140"), NOW),
        StoredDailyRate(TODAY, Decimal("150"), NOW),
    )
    benefit = OpenAISubscription(
        grants=(
            OpenAISubscriptionGrant(
                start_date=yesterday, end_date=TODAY + timedelta(days=1), amount_usd=Decimal("5")
            ),
        )
    )

    today = build_cost_view(
        costs=costs, rates=rates, period="today", now=NOW, openai_subscription=benefit
    )
    month = build_cost_view(
        costs=costs, rates=rates, period="month", now=NOW, openai_subscription=benefit
    )

    assert today.openai_subscription_credit_jpy == "300.000000"
    assert month.openai_subscription_credit_jpy == "720.000000"
    assert today.amounts_jpy["OPENAI"] == month.amounts_jpy["OPENAI"] == "300.000000"
    assert today.total_jpy == month.total_jpy == "450.000000"


def test_openai_lines_use_daily_rates_and_include_credits_but_skip_unconverted_days() -> None:
    yesterday = TODAY - date.resolution
    costs = (
        stored_cost(yesterday - date.resolution, "OPENAI", "100"),
        StoredDailyCost(
            yesterday,
            "OPENAI",
            Decimal("3"),
            False,
            NOW,
            {
                ("gpt-5", "output"): Decimal("1"),
                ("gpt-5", "input"): Decimal("2"),
            },
        ),
        StoredDailyCost(
            TODAY,
            "OPENAI",
            Decimal("4"),
            False,
            NOW,
            {
                ("gpt-5", "input"): Decimal("1"),
                ("gpt-image-2", "input_cache_write_30m"): Decimal("3"),
            },
        ),
    )
    result = build_cost_view(
        costs=costs,
        rates=(
            StoredDailyRate(yesterday, Decimal("100"), NOW),
            StoredDailyRate(TODAY, Decimal("125"), NOW),
        ),
        period="week",
        now=NOW,
        openai_subscription=OpenAISubscription(
            grants=(
                OpenAISubscriptionGrant(
                    start_date=yesterday, end_date=TODAY, amount_usd=Decimal("2")
                ),
            )
        ),
    )
    assert result.amounts_jpy["OPENAI"] == "600.000000"
    assert result.openai_subscription_credit_jpy == "200.000000"
    assert [(line.model, line.token_type, line.amount) for line in result.openai_breakdown] == [
        ("gpt-5", "input", "325.000000"),
        ("gpt-5", "output", "100.000000"),
        ("gpt-image-2", "input_cache_write_30m", "375.000000"),
    ]


def test_small_openai_charges_reconcile_after_rounding_with_previous_day_rate() -> None:
    result = build_cost_view(
        costs=(
            StoredDailyCost(
                TODAY,
                "OPENAI",
                Decimal("0.03"),
                False,
                NOW,
                {
                    ("gpt-5", "input"): Decimal("0.01"),
                    ("gpt-5", "input_cached"): Decimal("0.01"),
                    ("other", "other"): Decimal("0.01"),
                },
            ),
        ),
        rates=(StoredDailyRate(TODAY - date.resolution, Decimal("150.00005"), NOW),),
        period="today",
        now=NOW,
        openai_subscription=OpenAISubscription(
            grants=(
                OpenAISubscriptionGrant(
                    start_date=TODAY, end_date=TODAY + date.resolution, amount_usd=Decimal("0.01")
                ),
            )
        ),
    )
    assert result.status == "partial"
    assert result.amounts_jpy["OPENAI"] == "3.000001"
    assert result.openai_subscription_credit_jpy == "1.500000"
    assert sum(Decimal(line.amount) for line in result.openai_breakdown) == Decimal("4.500001")


def test_zero_cost_legacy_day_cannot_receive_a_rounding_remainder() -> None:
    yesterday = TODAY - date.resolution
    result = build_cost_view(
        costs=(
            stored_cost(yesterday, "OPENAI", "0"),
            StoredDailyCost(
                TODAY, "OPENAI", Decimal("0.02"), False, NOW, {("gpt-5", "input"): Decimal("0.02")}
            ),
        ),
        rates=(StoredDailyRate(TODAY, Decimal("100.00006"), NOW),),
        period="week",
        now=NOW,
        openai_subscription=OpenAISubscription(
            grants=(
                OpenAISubscriptionGrant(
                    start_date=TODAY, end_date=TODAY + date.resolution, amount_usd=Decimal("0.01")
                ),
            )
        ),
    )
    assert [(line.model, line.amount) for line in result.openai_breakdown] == [
        ("gpt-5", "2.000002"),
    ]


def test_openai_renewal_does_not_apply_early_and_uses_the_original_billing_day() -> None:
    renewal = date(2026, 1, 31)
    prior = renewal - timedelta(days=1)
    costs = (stored_cost(prior, "OPENAI", "2"), stored_cost(renewal, "OPENAI", "2"))
    rates = tuple(StoredDailyRate(day, Decimal("150"), NOW) for day in (prior, renewal))
    benefit = OpenAISubscription(
        monthly_renewal=OpenAISubscriptionRenewal(start_date=renewal, amount_usd=Decimal("5"))
    )

    before = build_cost_view(
        costs=costs,
        rates=rates,
        period="all",
        now=datetime(2026, 1, 30, 23, tzinfo=UTC),
        openai_subscription=benefit,
    )
    after = build_cost_view(
        costs=costs,
        rates=rates,
        period="all",
        now=datetime(2026, 1, 31, 10, tzinfo=UTC),
        openai_subscription=benefit,
    )

    assert before.amounts_jpy["OPENAI"] == "600.000000"
    assert before.openai_next_subscription_credit == benefit.monthly_renewal
    assert after.amounts_jpy["OPENAI"] == "300.000000"
    assert after.openai_next_subscription_credit == OpenAISubscriptionRenewal(
        start_date=date(2026, 2, 28), amount_usd=Decimal("5")
    )
    _, next_renewal = benefit.windows(first_cost_date=renewal, today=date(2026, 2, 28))
    assert next_renewal is not None and next_renewal.start_date == date(2026, 3, 31)


def test_openai_credit_cannot_be_used_again_when_prior_daily_usage_is_missing() -> None:
    start = TODAY - timedelta(days=2)
    costs = (stored_cost(start, "OPENAI", "1"), stored_cost(TODAY, "OPENAI", "2"))
    rates = (StoredDailyRate(TODAY, Decimal("150"), NOW),)
    benefit = OpenAISubscription(
        grants=(
            OpenAISubscriptionGrant(
                start_date=start, end_date=TODAY + timedelta(days=1), amount_usd=Decimal("5")
            ),
        )
    )

    result = build_cost_view(
        costs=costs, rates=rates, period="today", now=NOW, openai_subscription=benefit
    )

    assert result.openai_subscription_credit_jpy == "0.000000"
    assert result.amounts_jpy["OPENAI"] == "300.000000"
    assert result.status == "partial"


def test_cost_view_does_not_substitute_a_missing_rate() -> None:
    day = date(2026, 8, 22)
    costs = tuple(stored_cost(day, category, "1") for category in COST_CATEGORIES)

    result = build_cost_view(costs=costs, rates=(), period="all", now=NOW)

    assert result.total_jpy == "0.000000"
    assert result.status == "unavailable"
    assert result.conversion_updated_at is None


def test_cost_view_uses_previous_daily_rate_for_in_progress_today_only() -> None:
    yesterday = TODAY - timedelta(days=1)
    costs = tuple(stored_cost(TODAY, category, "1") for category in COST_CATEGORIES)
    rates = (
        StoredDailyRate(
            rate_date=yesterday,
            usd_jpy=Decimal("150.25"),
            collected_at=datetime(2026, 8, 22, 3, 17, tzinfo=UTC),
        ),
    )

    result = build_cost_view(costs=costs, rates=rates, period="today", now=NOW)

    assert result.amounts_jpy == {category: "150.250000" for category in COST_CATEGORIES}
    assert result.total_jpy == "601.000000"
    assert result.status == "partial"
    assert result.conversion_updated_at == rates[0].collected_at.astimezone(JST)


def test_cost_view_returns_unavailable_without_valid_cost_records() -> None:
    result = build_cost_view(costs=(), rates=(), period="week", now=NOW)

    assert result.status == "unavailable"
    assert result.start_date == date(2026, 8, 17)
    assert result.end_date == TODAY


def test_cost_view_rolls_to_the_next_japanese_year_at_jst_midnight() -> None:
    before_midnight = build_cost_view(
        costs=(),
        rates=(),
        period="today",
        now=datetime(2026, 12, 31, 14, 59, 59, tzinfo=UTC),
    )
    at_midnight = build_cost_view(
        costs=(),
        rates=(),
        period="week",
        now=datetime(2026, 12, 31, 15, 0, tzinfo=UTC),
    )

    assert before_midnight.end_date == date(2026, 12, 31)
    assert at_midnight.start_date == date(2026, 12, 26)
    assert at_midnight.end_date == date(2027, 1, 1)


def test_cost_view_freshness_uses_each_category_latest_collection() -> None:
    day = date(2026, 8, 22)
    old = datetime(2026, 8, 20, tzinfo=UTC)
    current = datetime(2026, 8, 23, 2, tzinfo=UTC)
    costs = (
        *(
            StoredDailyCost(day, category, Decimal("1"), False, current)
            for category in COST_CATEGORIES
        ),
        StoredDailyCost(date(2026, 8, 21), "FARGATE", Decimal("1"), False, old),
    )
    rates = (
        StoredDailyRate(day, Decimal("150"), current),
        StoredDailyRate(date(2026, 8, 21), Decimal("149"), old),
    )

    result = build_cost_view(costs=costs, rates=rates, period="all", now=NOW)

    assert result.updated_at is not None
    assert result.conversion_updated_at is not None
    assert result.updated_at == current.astimezone(result.updated_at.tzinfo)
    assert result.conversion_updated_at == current.astimezone(result.conversion_updated_at.tzinfo)


@pytest.mark.parametrize(
    ("period", "expected"),
    (
        ("today", (date(2026, 8, 23), date(2026, 8, 23))),
        ("week", (date(2026, 8, 17), date(2026, 8, 23))),
        ("month", (date(2026, 8, 1), date(2026, 8, 23))),
        ("all", (date(2026, 7, 1), date(2026, 8, 23))),
    ),
)
def test_period_bounds_use_japanese_calendar_dates(period: str, expected: object) -> None:
    assert (
        period_bounds(
            cast(Literal["today", "week", "month", "all"], period),
            today=TODAY,
            stored_dates=(date(2026, 7, 1),),
        )
        == expected
    )
