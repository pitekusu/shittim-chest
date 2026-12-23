package dev.pitekusu.shittim.records

import android.graphics.Bitmap
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.pitekusu.shittim.records.ui.ShittimTheme
import java.io.File
import java.math.BigDecimal
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@ScreenTest
class InsightsScreenUiTest {
  @get:Rule val compose = createAndroidComposeRule<MainActivity>()

  @Test
  fun standardTabsAndPersonaControlsExposeSelectionAndTypedEvents() {
    val state = mutableStateOf(insightsSampleState())
    val events = mutableListOf<InsightsEvent>()
    show(state, events::add)
    compose.onNodeWithTag("insights-tab-Affection").assertIsSelected()
    compose.onNodeWithTag("insights-persona-participant-a").assertIsSelected()
    compose.onNodeWithTag("insights-persona-participant-b").performClick()
    compose.runOnIdle { state.value = state.value.copy(participant = "participant-b") }
    compose.onNodeWithTag("insights-persona-participant-b").assertIsSelected()
    compose.onNodeWithTag("insights-view-Requesters").performClick()
    compose.onNodeWithTag("insights-tab-Rankings").performClick()
    compose.onNodeWithTag("insights-tab-Costs").performClick()
    compose.onNodeWithTag("insights-refresh").performClick()
    compose.onNodeWithTag("insights-back").performClick()
    compose.runOnIdle {
      assertEquals(
        listOf(
          InsightsEvent.Participant("participant-b"),
          InsightsEvent.View(InsightsAffectionView.Requesters),
          InsightsEvent.Tab(InsightsTab.Rankings),
          InsightsEvent.Tab(InsightsTab.Costs),
          InsightsEvent.Refresh,
          InsightsEvent.Back,
        ),
        events,
      )
    }
    capture("insights-affection-light")
  }

  @Test
  fun narrowLargeTextUsesAccessiblePersonaMenuAndReadableScoreSummary() {
    val state = mutableStateOf(insightsSampleState())
    val events = mutableListOf<InsightsEvent>()
    show(state, events::add, width = 320, fontScale = 2f, dark = true)
    compose.onNodeWithTag("insights-persona-picker").assertIsDisplayed().performClick()
    compose.onNodeWithTag("insights-persona-participant-c").assertIsDisplayed().performClick()
    compose.runOnIdle { assertEquals(listOf(InsightsEvent.Participant("participant-c")), events) }
    val hearts = compose.activity.getString(R.string.insights_hearts, 10)
    compose.onNodeWithTag("insights-content").performScrollToNode(hasContentDescription(hearts))
    compose.onNode(hasContentDescription(hearts)).assertIsDisplayed()
    compose
      .onNodeWithText("1000点")
      .assertIsDisplayed()
      .assertContentDescriptionEquals("1000 / 1000")
    capture("insights-affection-large-text")
    compose.onNodeWithTag("insights-content").performScrollToNode(hasText("架空のとても長い名前を使う依頼者09"))
    compose.onNodeWithText("架空のとても長い名前を使う依頼者09").assertIsDisplayed()
  }

  @Test
  fun cachedRequesterPagesStayReachableOfflineAndCannotFetchUnsavedPages() {
    val sample = insightsSampleState()
    val state =
      mutableStateOf(
        sample.copy(
          view = InsightsAffectionView.Requesters,
          online = false,
          requesters = sample.requesters.copy(saved = true),
        ),
      )
    val events = mutableListOf<InsightsEvent>()
    show(state, events::add)
    compose.onNodeWithTag("insights-saved").assertIsDisplayed()
    compose
      .onNodeWithTag("insights-content")
      .performScrollToNode(hasTestTag("insights-requester-next"))
    compose.onNodeWithTag("insights-requester-previous").assertIsNotEnabled()
    compose.onNodeWithTag("insights-requester-next").assertIsEnabled().performClick()
    compose.runOnIdle { state.value = state.value.copy(requesterPage = 1) }
    compose
      .onNodeWithTag("insights-content")
      .performScrollToNode(hasTestTag("insights-requester-next"))
    compose.onNodeWithTag("insights-requester-previous").assertIsEnabled().performClick()
    compose.onNodeWithTag("insights-requester-next").assertIsNotEnabled()
    compose.runOnIdle {
      assertEquals(listOf(InsightsEvent.NextRequester, InsightsEvent.PreviousRequester), events)
    }
  }

  @Test
  fun costAmountsRoundUpAndUnavailableNeverLooksLikeZeroYen() {
    val sample = insightsSampleState()
    val costs = requireNotNull(sample.costs[InsightsPeriod.Week]?.data)
    val state =
      mutableStateOf(
        sample.copy(
          tab = InsightsTab.Costs,
          costs =
            mapOf(
              InsightsPeriod.Week to InsightsResource(costs.copy(status = "partial")),
            ),
        ),
      )
    show(state)
    compose.onNodeWithTag("insights-period-Week").assertIsSelected()
    compose.onNodeWithTag("insights-period-Today").assertDoesNotExist()
    compose.onNodeWithTag("insights-content").performScrollToNode(hasTestTag("insights-cost-total"))
    compose.onNodeWithText("911 円").assertIsDisplayed()
    compose
      .onNodeWithText(compose.activity.getString(R.string.insights_cost_partial))
      .assertIsDisplayed()
    capture("insights-costs-light")
    for ((label, amount) in listOf("DynamoDB" to "17 円", "S3" to "12 円", "その他AWS" to "7 円")) {
      compose.onNodeWithTag("insights-content").performScrollToNode(hasText(label))
      compose.onNodeWithText(label).assertIsDisplayed()
      compose.onNodeWithText(amount).assertIsDisplayed()
    }
    assertOpenAiAfterAws()
    val creditText =
      compose.activity.getString(R.string.insights_cost_openai_subscription_credit, "2")
    val nextCreditText =
      compose.activity.getString(
        R.string.insights_cost_openai_next_subscription_credit,
        "2026/12/04",
        "80.00",
      )
    compose.runOnIdle {
      assertEquals("0", formatInsightsYen(BigDecimal("0.000000")))
      assertEquals("1", formatInsightsYen(BigDecimal("0.000001")))
      assertEquals("1,001", formatInsightsYen(BigDecimal("1000.000001")))
      state.value =
        state.value.copy(
          costs =
            mapOf(
              InsightsPeriod.Week to
                InsightsResource(
                  data =
                    costs.copy(
                      openaiBreakdown = null,
                      openaiSubscriptionCredit = BigDecimal("1.000001"),
                      openaiNextSubscriptionCredit =
                        InsightsNextSubscriptionCredit("2026-12-04", "80.00"),
                    ),
                ),
            ),
        )
    }
    compose.onNodeWithTag("insights-content").performScrollToNode(hasText(creditText))
    compose.onNodeWithText(creditText).assertIsDisplayed()
    compose.onNodeWithText("モデル別の内訳").assertDoesNotExist()
    compose.onNodeWithTag("insights-content").performScrollToNode(hasText(nextCreditText))
    compose.onNodeWithText(nextCreditText).assertIsDisplayed()
    compose.runOnIdle {
      state.value =
        state.value.copy(
          costs =
            mapOf(
              InsightsPeriod.Week to
                InsightsResource(
                  data = costs.copy(status = "unavailable", total = BigDecimal.ZERO),
                ),
            ),
        )
    }
    compose.onNodeWithTag("insights-cost-total").assertDoesNotExist()
    compose
      .onNodeWithTag("insights-content")
      .performScrollToNode(hasText(compose.activity.getString(R.string.insights_cost_unavailable)))
    compose
      .onNodeWithText(compose.activity.getString(R.string.insights_cost_unavailable))
      .assertIsDisplayed()
    compose.onNodeWithText("0 円").assertDoesNotExist()
  }

  @Test
  fun offlineCostsExpandToShowGrossModelAndTokenAmountsWithoutReloading() {
    val costs =
      insightTestCosts()
        .copy(
          openaiSubscriptionCredit = BigDecimal("1.100000"),
          openaiBreakdown =
            listOf(
              InsightsOpenAiCost("demo-model", InsightsTokenType.Input, BigDecimal("2.100000")),
              InsightsOpenAiCost(
                "demo-model",
                InsightsTokenType.CacheWrite12h,
                BigDecimal("6.000001"),
              ),
              InsightsOpenAiCost("other", InsightsTokenType.Legacy, BigDecimal("2.000000")),
            ),
        )
    val state =
      mutableStateOf(
        InsightsUiState(
          tab = InsightsTab.Costs,
          online = false,
          costs =
            mapOf(
              InsightsPeriod.Week to InsightsResource(data = costs, saved = true),
            ),
        ),
      )
    show(
      state,
      onEvent = { error("Local cost disclosure must not refresh") },
      width = 320,
      fontScale = 2f,
      dark = true,
    )
    val list = compose.onNodeWithTag("insights-content")
    val toggle = compose.onNodeWithText("モデル別の内訳")
    list.performScrollToNode(hasText("モデル別の内訳"))
    compose.onNodeWithText("DynamoDB").assertDoesNotExist()
    compose.onNodeWithText("S3").assertDoesNotExist()
    assertOpenAiAfterAws()
    compose.onNodeWithText("demo-model").assertDoesNotExist()
    toggle.assertIsDisplayed().performClick()
    listOf(
        "ChatGPT特典適用前" to "11 円",
        "demo-model" to "9 円",
        "入力" to "3 円",
        "キャッシュ書込（12時間）" to "7 円",
        "内訳取得前" to "2 円",
      )
      .forEach { (label, amount) ->
        val row = hasText(label) and hasText(amount)
        list.performScrollToNode(row)
        compose.onNode(row).assertIsDisplayed()
      }
    capture("insights-openai-320dp-2x")
    list.performScrollToNode(hasText("モデル別の内訳"))
    toggle.performClick()
    compose.onNodeWithText("demo-model").assertDoesNotExist()
  }

  private fun assertOpenAiAfterAws() {
    val other = compose.onNodeWithText("その他AWS").getUnclippedBoundsInRoot()
    val openai = compose.onNodeWithText("OpenAI").getUnclippedBoundsInRoot()
    assertTrue(openai.top >= other.bottom)
  }

  @Test
  fun cursorExpiryRetainsRowsAndOffersExplicitGenerationRefresh() {
    val sample = insightsSampleState()
    val pages =
      requireNotNull(sample.participants.data).map {
        it.copy(nextCursor = "fictional-expired-cursor")
      }
    val state =
      mutableStateOf(
        sample.copy(
          participants =
            InsightsResource(
              pages,
              error = InsightsFailure.CURSOR_INVALID,
              saved = true,
            ),
        ),
      )
    val events = mutableListOf<InsightsEvent>()
    show(state, events::add, dark = true)
    compose
      .onNodeWithTag("insights-content")
      .performScrollToNode(hasText(compose.activity.getString(R.string.insights_reload)))
    compose.onNodeWithText(compose.activity.getString(R.string.insights_reload)).performClick()
    compose.onNodeWithTag("insights-content").performScrollToNode(hasText("架空の依頼者01"))
    compose.onNodeWithText("架空の依頼者01").assertIsDisplayed()
    capture("insights-affection-dark")
    compose.onNodeWithTag("insights-content").performScrollToNode(hasTestTag("insights-more"))
    compose.onNodeWithTag("insights-more").assertIsNotEnabled()
    compose.runOnIdle { assertEquals(listOf(InsightsEvent.Refresh), events) }
  }

  @Test
  fun wideRankingsShowBothSectionsAndExplainTheirDifferentDenominators() {
    val sample = insightsSampleState()
    val state = mutableStateOf(sample.copy(tab = InsightsTab.Rankings))
    show(state, width = 900)
    compose
      .onNodeWithText(compose.activity.getString(R.string.insights_wins_share))
      .assertIsDisplayed()
    compose
      .onNodeWithText(compose.activity.getString(R.string.insights_requests_share))
      .assertIsDisplayed()
    capture("insights-rankings-wide")
  }

  @Test
  fun enlargedCostTabsKeepOneBaseline() {
    show(
      mutableStateOf(insightsSampleState().copy(tab = InsightsTab.Costs)),
      width = 320,
      fontScale = 2f,
    )
    // On a cold launch the Android splash may still cover the first laid-out frame.
    compose.waitUntil(5_000) { compose.onNodeWithTag("insights-period-Week").isDisplayed() }
    val bounds =
      listOf("Week", "Month", "All").map {
        compose
          .onNodeWithTag("insights-period-$it")
          .assertIsDisplayed()
          .fetchSemanticsNode()
          .boundsInRoot
      }
    bounds.forEach { assertEquals(bounds.first().bottom, it.bottom, 1f) }
  }

  @Test
  fun winningMarginIsOnlyShownForASingleLeader() {
    val sample = insightsSampleState()
    val rankings = requireNotNull(sample.rankings.data)
    val state = mutableStateOf(sample.copy(tab = InsightsTab.Rankings))
    show(state)
    compose.onNodeWithText("2位と4勝差").assertIsDisplayed()
    compose.runOnIdle {
      val tied = rankings.wins.map { it.copy(rank = 1, count = 8) }
      state.value = state.value.copy(rankings = InsightsResource(rankings.copy(wins = tied)))
    }
    compose.onNodeWithText("同率1位").assertIsDisplayed()
    compose.onNodeWithText("2位と4勝差").assertDoesNotExist()
    rankings.wins.forEach { compose.onNodeWithText(it.displayName).assertIsDisplayed() }
  }

  /** Opt-in visual inspection only; no screenshot comparisons or extra normal-CI work. */
  @Test
  fun captureNativeInsightsLayouts() {
    if (InstrumentationRegistry.getArguments().getString("shittimCaptureInsights") != "true") return
    val sample = screenshotData()
    data class Layout(val name: String, val width: Int, val font: Float, val dark: Boolean)
    val layouts =
      listOf(
        Layout("light", 412, 1f, false),
        Layout("dark", 412, 1f, true),
        Layout("320dp-2x", 320, 2f, false),
        Layout("wide", 900, 1f, false),
      )
    for (layout in layouts) {
      for (tab in InsightsTab.entries) {
        val state = mutableStateOf(sample.copy(tab = tab))
        show(state, width = layout.width, fontScale = layout.font, dark = layout.dark)
        compose.waitForIdle()
        // The preview changes the viewport without closing the activity. Capture each tab from the
        // top.
        compose.onNodeWithTag("insights-content").performScrollToIndex(0)
        capture("insights-${layout.name}-${tab.name.lowercase()}-controls")
        when (tab) {
          InsightsTab.Affection ->
            compose
              .onNodeWithTag("insights-content")
              .performScrollToNode(
                hasText("架空のとても長い名前を使う依頼者09"),
              )
          InsightsTab.Rankings ->
            compose
              .onNodeWithTag("insights-content")
              .performScrollToNode(
                hasText(compose.activity.getString(R.string.insights_wins)),
              )
          InsightsTab.Costs ->
            compose
              .onNodeWithTag("insights-content")
              .performScrollToNode(
                hasTestTag("insights-cost-total"),
              )
        }
        capture("insights-${layout.name}-${tab.name.lowercase()}")
        if (tab == InsightsTab.Affection) {
          compose.runOnIdle { state.value = state.value.copy(participant = "participant-c") }
          compose.waitForIdle()
          compose.onNodeWithTag("insights-content").performScrollToIndex(0)
          capture("insights-${layout.name}-third")
          compose.runOnIdle {
            state.value = state.value.copy(view = InsightsAffectionView.Requesters)
          }
          compose.onNodeWithTag("insights-content").performScrollToIndex(0)
          capture("insights-${layout.name}-requesters")
        }
        if (tab == InsightsTab.Costs) {
          compose
            .onNodeWithTag("insights-content")
            .performScrollToNode(
              hasText(compose.activity.getString(R.string.insights_cost_breakdown)),
            )
          capture("insights-${layout.name}-cost-breakdown")
          val models = compose.activity.getString(R.string.insights_cost_openai_models)
          compose.onNodeWithTag("insights-content").performScrollToNode(hasText(models))
          compose.onNodeWithText(models).performClick()
          compose.onNodeWithTag("insights-content").performScrollToNode(hasText("demo-image"))
          capture("insights-${layout.name}-openai")
          compose.onNodeWithTag("insights-content").performScrollToNode(hasText(models))
          compose.onNodeWithText(models).performClick()
        }
      }
    }
  }

  // Use only made-up names and local placeholders for the opt-in visual review.
  private fun screenshotData(): InsightsUiState {
    val sample = insightsSampleState()
    val names =
      listOf(
        "夜ふかし読書部",
        "宵の観測班",
        "星空と雲を追いかける先生",
        "霧島先生",
        "夏の観測班",
        "雨音",
        "明星",
        "ひなた",
        "架空のとても長い名前を使う依頼者09",
        "飛行部",
      )
    val page = requireNotNull(sample.participants.data).first()
    val scores = listOf(926, 862, 788, 714, 653, 621, 518, 500, 459, 310)
    val affection =
      page.copy(
        rankings =
          page.rankings.map { ranking ->
            ranking.copy(
              entries =
                ranking.entries.mapIndexed { i, entry ->
                  entry.copy(
                    rank = i + 1,
                    displayName = names[i],
                    score = scores[i],
                    resetCount = if (i == 0) 2 else 0,
                  )
                },
            )
          },
      )
    val requesters = requireNotNull(sample.requesters.data).first()
    val rankings = requireNotNull(sample.rankings.data)
    val wins = listOf(166L, 137L, 88L)
    val counts = listOf(209L, 133L, 26L, 18L, 3L, 1L, 1L)
    val week =
      requireNotNull(sample.costs[InsightsPeriod.Week]?.data)
        .copy(
          status = "partial",
          total = BigDecimal("3036.000000"),
          breakdown =
            InsightsCostBreakdown(
              BigDecimal("1052.000000"),
              BigDecimal("976.000000"),
              BigDecimal("0.000000"),
              otherAws = BigDecimal("198.000000"),
              dynamodb = BigDecimal("503.000000"),
              s3 = BigDecimal("307.000000"),
            ),
          openaiSubscriptionCredit = BigDecimal("4850.000000"),
          openaiBreakdown =
            listOf(
              InsightsOpenAiCost("demo-text", InsightsTokenType.Input, BigDecimal("850.000000")),
              InsightsOpenAiCost("demo-text", InsightsTokenType.Output, BigDecimal("3000.000000")),
              InsightsOpenAiCost("demo-image", InsightsTokenType.Total, BigDecimal("1000.000000")),
            ),
          openaiNextSubscriptionCredit = InsightsNextSubscriptionCredit("2026-11-01", "50.00"),
        )
    return sample.copy(
      participants = InsightsResource(listOf(affection)),
      requesters =
        InsightsResource(
          listOf(
            requesters.copy(
              requesters =
                requesters.requesters.mapIndexed { i, row ->
                  row.copy(displayName = names[i])
                },
            ),
          ),
        ),
      rankings =
        InsightsResource(
          rankings.copy(
            wins = rankings.wins.mapIndexed { i, row -> row.copy(rank = i + 1, count = wins[i]) },
            requests =
              counts.mapIndexed { i, count ->
                rankings.requests[i].copy(
                  rank = counts.indexOf(count) + 1,
                  displayName = names[i],
                  count = count,
                )
              },
          ),
        ),
      costs = sample.costs + (InsightsPeriod.Week to InsightsResource(week)),
    )
  }

  private fun show(
    state: MutableState<InsightsUiState>,
    onEvent: (InsightsEvent) -> Unit = {},
    width: Int = 360,
    fontScale: Float = 1f,
    dark: Boolean = false,
  ) {
    compose.activityRule.scenario.onActivity { activity ->
      activity.setContent {
        // Use measured constraints, including on a cold start before the window size is published.
        BoxWithConstraints(Modifier.safeDrawingPadding()) {
          val viewportDensity =
            minOf(LocalDensity.current.density, constraints.maxWidth.toFloat() / width)
          CompositionLocalProvider(LocalDensity provides Density(viewportDensity, fontScale)) {
            ShittimTheme(dark) {
              val viewport = if (width >= 840) Modifier.height(780.dp) else Modifier.fillMaxHeight()
              Box(Modifier.width(width.dp).then(viewport)) { InsightsScreen(state.value, onEvent) }
            }
          }
        }
      }
    }
  }

  private fun capture(name: String) {
    if (InstrumentationRegistry.getArguments().getString("shittimCaptureInsights") != "true") return
    val bitmap = compose.onNodeWithTag("insights-screen").captureToImage().asAndroidBitmap()
    File(requireNotNull(compose.activity.getExternalFilesDir(null)), "$name.png")
      .outputStream()
      .use {
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
      }
  }
}
