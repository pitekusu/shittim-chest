package dev.pitekusu.shittim.records

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.pitekusu.shittim.records.auth.KeystoreTokenStore
import dev.pitekusu.shittim.records.storage.RecordCacheAccount
import dev.pitekusu.shittim.records.storage.StorageNamespace
import kotlinx.coroutines.runBlocking
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@ScreenTest
class ReviewDemoUiTest {
  @get:Rule(order = 0)
  val isolatedData =
    object : ExternalResource() {
      override fun before() = resetStorage()

      override fun after() = resetStorage()
    }
  @get:Rule(order = 1) val compose = createAndroidComposeRule<MainActivity>()

  @Test
  fun reviewerCanBrowseImagesAndCreateResultAfterLeavingProgress() {
    enter()
    openFirstDemoRecord()
    compose.onNodeWithTag("detail-question-open").performClick()
    compose.onNodeWithTag("attachment-0").performClick()
    compose.onNodeWithTag("attachment-viewer").assertIsDisplayed()
    compose.onNodeWithTag("attachment-close").performClick()
    compose.onNodeWithTag("detail-question-close").performClick()
    back()
    compose.onNodeWithTag("debate-compose-open").performClick()
    val input = "架空の審査用相談：紙で小さな庭を作る手順を考えてください。"
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("debate-question").fetchSemanticsNodes().isNotEmpty()
    }
    compose.onNodeWithTag("debate-question").performTextInput(input)
    compose.onNodeWithTag("review-demo-sample-image").performScrollTo().performClick()
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("attachment-0").fetchSemanticsNodes().isNotEmpty()
    }
    compose.onNodeWithTag("debate-submit").performScrollTo().performClick()
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("debate-status").fetchSemanticsNodes().isNotEmpty()
    }
    back()
    // No progress screen polling: the retained local sandbox must still publish a record.
    compose.waitUntil(20_000) {
      compose.onAllNodesWithText(input).fetchSemanticsNodes().isNotEmpty()
    }
    compose.onNodeWithText(input).performScrollTo().performClick()
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("detail-question-open").fetchSemanticsNodes().isNotEmpty()
    }
    compose.onNodeWithTag("detail-question-open").performClick()
    compose.onNodeWithTag("attachment-0").performClick()
    compose.onNodeWithTag("attachment-viewer").assertIsDisplayed()
    compose.onNodeWithTag("attachment-close").performClick()
    compose.onNodeWithTag("detail-question-close").performClick()
    compose.onNodeWithTag("review-demo-banner").assertIsDisplayed()

    back()
    compose.onNodeWithTag("debate-compose-open").performClick()
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("debate-question").fetchSemanticsNodes().isNotEmpty()
    }
    compose.onNodeWithTag("debate-status").assertDoesNotExist()
    compose.onNodeWithTag("debate-submit").performScrollTo().assertIsNotEnabled()
  }

  @Test
  fun menuAndFloatingActionOpenTheSameDraftAfterPublication() {
    enter()
    val publishedQuestion = "架空の相談：公園の花壇を手入れする順番を考えてください。"
    compose.onNodeWithTag("debate-compose-open").performClick()
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("debate-question").fetchSemanticsNodes().isNotEmpty()
    }
    compose.onNodeWithTag("debate-question").performTextInput(publishedQuestion)
    compose.onNodeWithTag("debate-submit").performScrollTo().performClick()
    compose.waitUntil(20_000) {
      compose.onAllNodesWithTag("debate-open-result").fetchSemanticsNodes().isNotEmpty()
    }

    back()
    compose.onNodeWithTag("bootstrap-content").performScrollToNode(hasText(publishedQuestion))
    compose.onNodeWithText(publishedQuestion).assertIsDisplayed()
    compose.onNodeWithTag("records-menu-open").performClick()
    compose.onNodeWithTag("menu-debate-compose-open").performClick()
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("debate-question").fetchSemanticsNodes().isNotEmpty()
    }
    compose.onNodeWithTag("debate-status").assertDoesNotExist()
    compose.onNodeWithTag("debate-submit").performScrollTo().assertIsNotEnabled()
    val nextQuestion = "架空の新しい相談：雨の日の遊びを考えてください。"
    compose.onNodeWithTag("debate-question").performScrollTo().performTextInput(nextQuestion)
    compose.onNodeWithTag("debate-question").assertTextContains(nextQuestion)

    back()
    compose.waitUntil(10_000) { compose.onNodeWithTag("debate-compose-open").isDisplayed() }
    compose.onNodeWithTag("debate-compose-open").performClick()
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("debate-question").fetchSemanticsNodes().isNotEmpty()
    }
    compose.onNodeWithTag("debate-question").assertTextContains(nextQuestion)
  }

  @Test
  fun draftSurvivesRecreationAndResetExitReturnToReusableEntry() {
    enter()
    compose.onNodeWithTag("debate-compose-open").performClick()
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("debate-question").fetchSemanticsNodes().isNotEmpty()
    }
    val draft = "架空の保存確認：絵本を読む順番を考えてください。"
    compose.onNodeWithTag("debate-question").performTextInput(draft)
    compose.onNodeWithTag("review-demo-sample-image").performScrollTo().performClick()
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("attachment-0").fetchSemanticsNodes().isNotEmpty()
    }
    compose.activityRule.scenario.recreate()
    compose.onNodeWithTag("debate-question").assertTextContains(draft)
    compose.onNodeWithTag("records-menu-open").performClick()
    compose.onNodeWithTag("review-demo-reset").performScrollTo().performClick()
    compose.onNodeWithTag("review-demo-confirm").performClick()
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("review-demo-banner").fetchSemanticsNodes().isNotEmpty()
    }
    compose.onAllNodesWithText(draft).fetchSemanticsNodes().let { check(it.isEmpty()) }
    compose.onNodeWithTag("records-menu-open").performClick()
    compose.onNodeWithTag("review-demo-exit").performScrollTo().performClick()
    compose.onNodeWithTag("review-demo-confirm").performClick()
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("review-demo-enter").fetchSemanticsNodes().isNotEmpty()
    }
    compose.onNodeWithTag("review-demo-banner").assertDoesNotExist()
    enter()
  }

  @Test
  fun nativeInsightsUsesFictionalDataKeepsTabsOnRotationAndReturnsToTheSameDetail() {
    enter()
    openFirstDemoRecord()
    compose.onNodeWithTag("records-menu-open").performClick()
    compose.onNodeWithTag("menu-debate-compose-open").assertDoesNotExist()
    compose.onNodeWithTag("insights-open").performScrollTo().performClick()
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("insights-screen").fetchSemanticsNodes().isNotEmpty()
    }
    compose.onNodeWithTag("insights-tab-Affection").assertIsSelected()
    compose.onNodeWithTag("insights-content").performScrollToNode(hasText("1000点"))
    compose.onNodeWithText("1000点").assertIsDisplayed()
    compose.onNodeWithTag("insights-tab-Costs").performClick()
    compose.onNodeWithTag("insights-tab-Costs").assertIsSelected()
    compose.activityRule.scenario.recreate()
    compose.onNodeWithTag("insights-tab-Costs").assertIsSelected()
    compose.onNodeWithTag("review-demo-banner").assertIsDisplayed()
    back()
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("detail-question-open").fetchSemanticsNodes().isNotEmpty()
    }
    compose.onNodeWithTag("detail-question-open").assertIsDisplayed()
    compose.onNodeWithTag("insights-screen").assertDoesNotExist()
  }

  @Test
  fun nativeMomotalkKeepsTheRoomOnRotationAndBackReturnsThroughTheRoomList() {
    enter()
    openFirstDemoRecord()
    compose.onNodeWithTag("records-menu-open").performClick()
    compose.onNodeWithTag("momotalk-open").performScrollTo().performClick()
    val detail = requireNotNull(momotalkSampleState().detail.data)
    val roomTag = "momotalk-room-${detail.room.roomId}"
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag(roomTag).fetchSemanticsNodes().isNotEmpty()
    }
    compose
      .onNodeWithTag("momotalk-content")
      .performScrollToNode(androidx.compose.ui.test.hasTestTag(roomTag))
    compose.onNodeWithTag(roomTag).performClick()
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("momotalk-message-1").fetchSemanticsNodes().isNotEmpty()
    }
    compose
      .onNodeWithTag("momotalk-content")
      .performScrollToNode(hasText(detail.messages.first().text))
    compose.onNodeWithText(detail.messages.first().text).assertIsDisplayed()
    compose.onNodeWithTag("momotalk-week-picker").performClick()
    compose.onNodeWithTag("momotalk-week-choice-${detail.week.weekId}").performClick()
    compose.onNodeWithTag("momotalk-message-1").assertIsDisplayed()
    compose.activityRule.scenario.recreate()
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("momotalk-message-1").fetchSemanticsNodes().isNotEmpty()
    }
    compose
      .onNodeWithTag("momotalk-content")
      .performScrollToNode(hasText(detail.messages.first().text))
    compose.onNodeWithText(detail.messages.first().text).assertIsDisplayed()
    compose.onNodeWithTag("review-demo-banner").assertIsDisplayed()
    back()
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("momotalk-week-picker").fetchSemanticsNodes().isNotEmpty()
    }
    compose
      .onNodeWithTag("momotalk-content")
      .performScrollToNode(androidx.compose.ui.test.hasTestTag(roomTag))
    compose.onNodeWithTag(roomTag).assertIsDisplayed()
    back()
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("detail-question-open").fetchSemanticsNodes().isNotEmpty()
    }
    compose.onNodeWithTag("detail-question-open").assertIsDisplayed()
    compose.onNodeWithTag("momotalk-screen").assertDoesNotExist()
  }

  private fun enter() {
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("review-demo-enter").fetchSemanticsNodes().isNotEmpty()
    }
    compose.onNodeWithTag("review-demo-enter").performScrollTo().performClick()
    compose.waitUntil(15_000) {
      compose.onAllNodesWithTag("review-demo-banner").fetchSemanticsNodes().isNotEmpty()
    }
  }

  private fun openFirstDemoRecord() {
    // The demo banner can appear before Paging delivers the first card.
    val entry = DemoFixtures.records.first().entry
    val firstCard = "journal-card-${entry.recordId}"
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag(firstCard).fetchSemanticsNodes().isNotEmpty()
    }
    compose.onNodeWithTag(firstCard).performScrollTo().assertIsDisplayed()
    compose.onNodeWithText(entry.questionPreview).performClick()
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("detail-question-open").fetchSemanticsNodes().isNotEmpty()
    }
  }

  private fun back() = compose.runOnUiThread {
    compose.activity.onBackPressedDispatcher.onBackPressed()
  }

  private fun resetStorage() = runBlocking {
    val context = ApplicationProvider.getApplicationContext<android.content.Context>()
    RecordSyncScheduler.cancelAndAwait(context)
    RecordNotificationRegistration.cancelAndAwait(context)
    val store = KeystoreTokenStore(context)
    store.beginLogout()
    RecordCacheAccount.clear(context)
    store.clear()
    store.completeLogout()
    RecordCacheAccount.clear(context, StorageNamespace.DEMO)
    DemoNotifications.clear(context)
    ReviewDemoModeStore(context).write(ReviewDemoMode(ReviewDemoPhase.NORMAL))
  }
}
