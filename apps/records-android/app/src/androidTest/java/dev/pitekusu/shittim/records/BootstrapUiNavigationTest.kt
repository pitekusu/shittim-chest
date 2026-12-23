package dev.pitekusu.shittim.records

import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performScrollToNode
import androidx.navigation3.runtime.NavBackStack
import androidx.navigation3.runtime.NavKey
import androidx.paging.PagingData
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.pitekusu.shittim.records.auth.MobileAvatar
import dev.pitekusu.shittim.records.auth.MobileSessionUser
import dev.pitekusu.shittim.records.auth.SessionState
import java.time.Instant
import kotlinx.coroutines.flow.flowOf
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@ScreenTest
class BootstrapUiNavigationTest {
  @get:Rule val compose = createAndroidComposeRule<MainActivity>()

  @Test
  fun nativeInsightsEntryDispatchesAndLogoutRemainsInTheMenu() {
    val events = mutableListOf<BootstrapScreen.Event>()
    val user = MobileSessionUser("架空の依頼者", MobileAvatar("placeholder", "依頼者", "cyan"))
    val session = SessionState.SignedIn(user, "u".repeat(43), Instant.parse("2027-01-01T00:00:00Z"))
    compose.activityRule.scenario.onActivity {
      it.setContent {
        BootstrapUi(BootstrapScreen.State(ThemeChoice.System, session, eventSink = events::add))
      }
    }
    compose.onNodeWithText("架空の依頼者").assertDoesNotExist()
    compose.onNodeWithText(compose.activity.getString(R.string.session_logout)).assertDoesNotExist()
    compose.onNodeWithTag("records-menu-open").performClick()
    compose.onNodeWithTag("insights-open").performClick()
    compose.runOnIdle { assertEquals(listOf(BootstrapScreen.Event.ShowInsights), events) }
    compose.onNodeWithTag("records-menu-open").performClick()
    compose
      .onNodeWithText(compose.activity.getString(R.string.session_logout))
      .performScrollTo()
      .performClick()
    compose.runOnIdle { assertEquals(BootstrapScreen.Event.Logout, events.last()) }
  }

  @Test
  fun systemBackClosesSelectedRecordInsteadOfFinishingActivity() {
    val events = mutableListOf<BootstrapScreen.Event>()
    val user = MobileSessionUser("架空の依頼者", MobileAvatar("placeholder", "依頼者", "cyan"))
    val backStack = NavBackStack<NavKey>(RecordsList, RecordDetail("a".repeat(43)))
    compose.activityRule.scenario.onActivity {
      it.setContent {
        BootstrapUi(
          BootstrapScreen.State(
            ThemeChoice.System,
            SessionState.SignedIn(user, "u".repeat(43), Instant.parse("2027-01-01T00:00:00Z")),
            record = RecordPreviewState.Ready(RecordPreview("架空の議題", "架空の結論", "アロナ")),
            selectedRecordId = (backStack.lastOrNull() as? RecordDetail)?.recordId,
            backStack = backStack.toList(),
            eventSink = { event ->
              events += event
              if (event == BootstrapScreen.Event.CloseRecord) backStack.closeRecord()
            },
          ),
        )
      }
    }
    compose.waitForIdle()
    compose.activityRule.scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
    compose.runOnIdle {
      assertEquals(listOf(BootstrapScreen.Event.CloseRecord), events)
      assertEquals(listOf(RecordsList), backStack.toList())
    }
  }

  @Test
  fun listKeepsItsScrollPositionWhileDetailIsOpen() {
    val id = "a".repeat(43)
    val user = MobileSessionUser("架空の依頼者", MobileAvatar("placeholder", "依頼者", "cyan"))
    val session = SessionState.SignedIn(user, "u".repeat(43), Instant.parse("2027-01-01T00:00:00Z"))
    val entries =
      (1..12).map { index ->
        RecordListEntry(
          index.toString().padStart(43, 'a'),
          "議題 $index",
          "架空の依頼者",
          RecordAvatar(null, "cyan"),
          Instant.parse("2026-09-24T00:00:00Z"),
          "アロナ",
        )
      }
    val recordList =
      RecordListState.Ready(flowOf(PagingData.from(entries)), entries.map { it.recordId }.toSet())
    val backStack = NavBackStack<NavKey>(RecordsList)
    compose.activityRule.scenario.onActivity {
      it.setContent {
        BootstrapUi(
          BootstrapScreen.State(
            ThemeChoice.System,
            session,
            records = recordList,
            record = RecordPreviewState.Ready(RecordPreview("架空の議題", "架空の結論", "アロナ")),
            selectedRecordId = (backStack.lastOrNull() as? RecordDetail)?.recordId,
            backStack = backStack.toList(),
            eventSink = {},
          ),
        )
      }
    }
    // The first card may start below the fold on a smaller CI device.
    compose.waitForIdle()
    compose.onNodeWithTag("bootstrap-content").performScrollToNode(hasText("議題 12"))
    compose.onNodeWithText("議題 12").assertIsDisplayed()
    compose.runOnIdle { backStack.openRecord(id) }
    compose.onNodeWithText("架空の議題").assertIsDisplayed()
    compose.runOnIdle { backStack.closeRecord() }
    compose.onNodeWithText("議題 12").assertIsDisplayed()
  }

  @Test
  fun automaticSyncStatusIsHiddenAfterLeavingTheAuthenticatedSession() {
    val user = MobileSessionUser("架空の依頼者", MobileAvatar("placeholder", "依頼者", "cyan"))
    val state =
      mutableStateOf(
        BootstrapScreen.State(
          ThemeChoice.System,
          SessionState.SignedIn(user, "u".repeat(43), Instant.parse("2027-01-01T00:00:00Z")),
          sync = RecordSyncState.Running,
          eventSink = {},
        ),
      )
    compose.activityRule.scenario.onActivity { it.setContent { BootstrapUi(state.value) } }
    val status = compose.activity.getString(R.string.journal_sync_running)
    compose.onNodeWithTag("bootstrap-content").performScrollToNode(hasText(status))
    compose.onNodeWithText(status).assertIsDisplayed()
    compose.runOnIdle { state.value = BootstrapScreen.State(ThemeChoice.System) {} }
    compose.onNodeWithText(status).assertDoesNotExist()
  }

  @Test
  fun savedSnapshotsKeepTheVisibleRecordWhileSyncIsRunningAndNewRecordsArrive() {
    val user = MobileSessionUser("架空の依頼者", MobileAvatar("placeholder", "依頼者", "cyan"))
    val session = SessionState.SignedIn(user, "u".repeat(43), Instant.parse("2027-01-01T00:00:00Z"))
    val entries =
      (1..12).map { index ->
        RecordListEntry(
          index.toString().padStart(43, 'a'),
          "同期中の議題 $index",
          "架空の依頼者",
          RecordAvatar(null, "cyan"),
          Instant.parse("2026-09-24T00:00:00Z"),
          "アロナ",
        )
      }
    var saved = RecordListState.Ready.fromSaved(entries)
    val state =
      mutableStateOf(
        BootstrapScreen.State(
          ThemeChoice.System,
          session,
          records = saved,
          sync = RecordSyncState.Running,
          eventSink = {},
        ),
      )
    compose.activityRule.scenario.onActivity { it.setContent { BootstrapUi(state.value) } }
    compose.waitForIdle()
    compose.onNodeWithTag("bootstrap-content").performScrollToNode(hasText("同期中の議題 10"))
    compose.onNodeWithText("同期中の議題 10").assertIsDisplayed()
    val newEntry =
      RecordListEntry(
        "n".repeat(43),
        "新しい架空の議題",
        "架空の依頼者",
        RecordAvatar(null, "cyan"),
        Instant.parse("2026-09-25T00:00:00Z"),
        "プラナ",
      )
    for (updated in listOf(entries, listOf(newEntry) + entries, listOf(newEntry) + entries)) {
      compose.runOnIdle {
        saved = RecordListState.Ready.fromSaved(updated, saved)
        state.value =
          BootstrapScreen.State(
            ThemeChoice.System,
            session,
            records = saved,
            sync = RecordSyncState.Running,
            eventSink = {},
          )
      }
      compose.onNodeWithText("同期中の議題 10").assertIsDisplayed()
    }
    compose.runOnIdle {
      state.value =
        BootstrapScreen.State(
          ThemeChoice.System,
          session,
          records = saved,
          sync = RecordSyncState.Completed,
          eventSink = {},
        )
    }
    compose.onNodeWithText("同期中の議題 10").assertIsDisplayed()
    compose
      .onNodeWithTag("bootstrap-content")
      .performScrollToNode(hasText(newEntry.questionPreview))
    compose.onNodeWithText(newEntry.questionPreview).assertIsDisplayed()
  }
}
