package dev.pitekusu.shittim.records

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import android.view.KeyEvent
import androidx.activity.compose.setContent
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.DeviceConfigurationOverride
import androidx.compose.ui.test.FontScale
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.WindowSize
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextContains
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.click
import androidx.compose.ui.test.doubleClick
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performImeAction
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipe
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeRight
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.test.then
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.Instant
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@ScreenTest
class StudentCollectionScreenTest {
  @get:Rule val compose = createAndroidComposeRule<MainActivity>()

  @Test
  fun oldestCoverOpensDuplicatesAndOnlySelectedOriginalLoads() {
    val gallery = FixtureGallery()
    show(gallery)
    waitFor("gallery-entry-uniform")
    compose.waitUntil(5_000) { gallery.thumbnailIds.isNotEmpty() }
    assertEquals(listOf("oldest"), gallery.thumbnailIds.toList())
    if (captureEnabled()) {
      val cover = compose.onNodeWithTag("gallery-entry-uniform")
      // Wait for the blue fixture card to replace the thumbnail placeholder.
      compose.waitUntil(5_000) {
        val bitmap = cover.captureToImage().asAndroidBitmap()
        val pixel = bitmap.getPixel(bitmap.width / 4, bitmap.height / 8)
        Color.red(pixel) < 100 && Color.blue(pixel) > 100
      }
      capture("student-collection")
    }
    scrollTo("gallery-grid", "gallery-entry-secret")
    compose.onNodeWithText(compose.activity.getString(R.string.gallery_secret)).assertIsDisplayed()
    compose.onNodeWithTag("gallery-entry-secret").assertHasNoClickAction()
    scrollTo("gallery-grid", "gallery-entry-uniform")
    compose.onNodeWithTag("gallery-entry-uniform").performClick()
    scrollTo("gallery-group-grid", "gallery-card-oldest")
    compose.onNodeWithTag("gallery-card-oldest").performClick()
    waitFor("gallery-original-image")
    val pager = compose.onNodeWithTag("gallery-viewer-pager")
    compose
      .onNodeWithText(compose.activity.getString(R.string.insights_previous))
      .assertDoesNotExist()
    compose.onNodeWithText(compose.activity.getString(R.string.insights_next)).assertDoesNotExist()
    assertPosition(1, 2)
    capture("student-collection-card", "gallery-viewer")
    pager.performTouchInput { swipeRight() }
    assertPosition(1, 2)
    assertEquals(listOf("oldest"), gallery.originalIds.toList())
    pager.performTouchInput { swipeLeft() }
    assertPosition(2, 2)
    waitFor("gallery-original-image")
    pager.performTouchInput { swipeLeft() }
    assertPosition(2, 2)
    assertEquals(listOf("oldest", "newer"), gallery.originalIds.toList())
    pager.performTouchInput { swipeRight() }
    assertPosition(1, 2)
    compose.onNodeWithTag("gallery-viewer-back").performClick()
    compose.onNodeWithTag("gallery-group-grid").assertIsDisplayed()
    compose.onNodeWithTag("gallery-group-back").performClick()
    compose.onNodeWithTag("gallery-grid").assertIsDisplayed()
  }

  @Test
  fun defaultSwipesVisitEveryCopyBetweenSingleCardStudents() {
    val gallery = FixtureGallery(withPerformerCopies = true)
    show(gallery)
    waitFor("gallery-entry-spring")
    compose.onNodeWithTag("gallery-entry-spring").performClick()
    val pager = compose.onNodeWithTag("gallery-viewer-pager")
    val order = listOf("spring-card", "oldest", "newer", "latest", "summer-card")
    for (index in order.indices) {
      if (index > 0) pager.performTouchInput { swipeLeft() }
      assertPosition(index + 1, order.size)
      waitFor("gallery-original-image")
      assertEquals(order.take(index + 1), gallery.originalIds.toList())
      capture("student-sequence-${index + 1}", "gallery-viewer")
    }
    pager.performTouchInput { swipeRight() }
    assertPosition(4, 5)
    waitFor("gallery-original-image")
    assertEquals("latest", gallery.originalIds.last())
    compose.onNodeWithTag("gallery-viewer-back").performClick()
    compose.onNodeWithTag("gallery-group-grid").assertDoesNotExist()
    compose.onNodeWithTag("gallery-grid").assertIsDisplayed()
  }

  @Test
  fun secondCopyOpensAtItsSortedPositionAndFullscreenSwipesReturnToTheOriginalGroup() {
    val gallery = FixtureGallery(withPerformerCopies = true)
    show(gallery)
    waitFor("gallery-sort")
    compose.onNodeWithTag("gallery-sort").performClick()
    compose.onNodeWithText(compose.activity.getString(R.string.gallery_rare)).performClick()
    scrollTo("gallery-grid", "gallery-entry-uniform")
    compose.onNodeWithTag("gallery-entry-uniform").performClick()
    scrollTo("gallery-group-grid", "gallery-card-newer")
    compose.onNodeWithTag("gallery-card-newer").performClick()
    waitFor("gallery-original-image")
    assertPosition(3, 5)
    assertEquals(listOf("newer"), gallery.originalIds.toList())
    compose.onNodeWithTag("gallery-viewer-pager").performTouchInput { swipeLeft() }
    assertPosition(4, 5)
    waitFor("gallery-original-image")
    compose.onNodeWithTag("gallery-fullscreen").performClick()
    waitFor("gallery-exit-fullscreen")
    swipeFullscreenForward()
    compose.waitUntil(5_000) { gallery.originalIds.size == 3 }
    waitFor("gallery-original-image")
    compose.onNodeWithTag("gallery-exit-fullscreen").performClick()
    assertPosition(5, 5)
    assertEquals(listOf("newer", "latest", "spring-card"), gallery.originalIds.toList())
    compose.onNodeWithTag("gallery-viewer-back").performClick()
    scrollTo("gallery-group-grid", "gallery-card-newer")
    compose.onNodeWithTag("gallery-card-newer").assertIsDisplayed()
  }

  @Test
  fun swipeRetainsAnInFlightPreviewUntilTheNewOriginalArrives() {
    val gallery = FixtureGallery(animatedCover = true)
    val previewStarted = CompletableDeferred<Unit>()
    val releasePreview = CompletableDeferred<Unit>()
    val releaseOriginal = CompletableDeferred<Unit>()
    show(
      object : StudentGallery by gallery {
        override suspend fun loadThumbnails(
          ids: List<String>,
          onCached: (Map<String, ByteArray>) -> Unit,
        ): Map<String, ByteArray> {
          // The next card was not available when the grid loaded.
          if (ids != listOf("newer")) return gallery.loadThumbnails(ids - "newer")
          previewStarted.complete(Unit)
          releasePreview.await()
          return gallery.loadThumbnails(ids)
        }

        override suspend fun loadOriginal(id: String): ByteArray {
          val bytes = gallery.loadOriginal(id)
          if (id == "newer") releaseOriginal.await()
          return bytes
        }
      },
    )
    waitFor("gallery-entry-uniform")
    compose.onNodeWithTag("gallery-entry-uniform").performClick()
    scrollTo("gallery-group-grid", "gallery-card-oldest")
    compose.onNodeWithTag("gallery-card-oldest").performClick()
    waitFor("gallery-original-image")
    compose.waitUntil(5_000) { previewStarted.isCompleted }
    assertEquals(listOf("oldest"), gallery.originalIds.toList())

    val pager = compose.onNodeWithTag("gallery-viewer-pager")
    pager.performTouchInput { swipeLeft() }
    assertPosition(2, 2)
    compose.waitUntil(5_000) { gallery.originalIds.size == 2 }
    releasePreview.complete(Unit)
    // The blue fixture has a green component, unlike the dark backdrop or the first card's red/blue
    // GIF.
    compose.waitUntil(5_000) {
      val bitmap = pager.captureToImage().asAndroidBitmap()
      try {
        Color.green(bitmap.getPixel(bitmap.width / 2, bitmap.height / 2)) > 70
      } finally {
        bitmap.recycle()
      }
    }
    compose.onNodeWithTag("gallery-original-image").assertDoesNotExist()
    releaseOriginal.complete(Unit)
    waitFor("gallery-original-image")
    assertEquals(listOf("oldest", "newer"), gallery.originalIds.toList())
  }

  @Test
  fun animatedImageSeparatesTapZoomAndPageGestures() {
    val gallery = FixtureGallery(animatedCover = true)
    show(gallery)
    waitFor("gallery-entry-uniform")
    compose.onNodeWithTag("gallery-entry-uniform").performClick()
    scrollTo("gallery-group-grid", "gallery-card-oldest")
    compose.onNodeWithTag("gallery-card-oldest").performClick()
    waitFor("gallery-original-image")
    val image = compose.onNodeWithTag("gallery-original-image")
    val initial = image.fetchSemanticsNode().config[SemanticsProperties.StateDescription]
    val originalState = SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, initial)
    image.performTouchInput {
      swipe(center, center.copy(x = center.x * .75f), durationMillis = 500)
    }
    compose.mainClock.advanceTimeBy(500)
    assertPosition(1, 2)
    image.assert(originalState)
    assertEquals(listOf("oldest"), gallery.originalIds.toList())

    image.performTouchInput { doubleClick() }
    compose.mainClock.advanceTimeBy(700)
    image.assert(originalState)
    image.performTouchInput {
      advanceEventTime(700)
      doubleClick()
    }
    compose.mainClock.advanceTimeBy(700)
    image.assert(originalState)
    image.performTouchInput {
      advanceEventTime(700)
      click()
    }
    compose.waitUntil(5_000) {
      image.fetchSemanticsNode().config[SemanticsProperties.StateDescription] != initial
    }
    image.performTouchInput {
      advanceEventTime(700)
      swipeLeft()
    }
    assertPosition(2, 2)
    waitFor("gallery-original-image")
    assertEquals(listOf("oldest", "newer"), gallery.originalIds.toList())
  }

  @Test
  fun fullscreenFitsTheImageAndKeepsTheSwipedCardOnExit() {
    val gallery = FixtureGallery()
    val originalOrientation = compose.activity.requestedOrientation
    show(gallery)
    waitFor("gallery-entry-uniform")
    compose.onNodeWithTag("gallery-entry-uniform").performClick()
    scrollTo("gallery-group-grid", "gallery-card-oldest")
    compose.onNodeWithTag("gallery-card-oldest").performClick()
    waitFor("gallery-original-image")
    val image = compose.onNodeWithTag("gallery-original-image")
    val pager = compose.onNodeWithTag("gallery-viewer-pager")
    val expand = compose.onNodeWithTag("gallery-fullscreen")
    capture("student-viewer-normal", "gallery-viewer")
    image.performTouchInput { doubleClick() }
    compose.mainClock.advanceTimeBy(700)
    expand.performClick()
    waitFor("gallery-exit-fullscreen")
    compose.waitUntil(5_000) {
      pager.fetchSemanticsNode().size.let { it.width > it.height }
    }
    compose.onNodeWithTag("gallery-viewer-back").assertDoesNotExist()
    compose.onNodeWithTag("gallery-viewer-position").assertDoesNotExist()
    compose
      .onNode(hasText("架空学園") and hasAnyAncestor(hasTestTag("gallery-viewer")))
      .assertDoesNotExist()
    assertEquals(listOf("oldest"), gallery.originalIds.toList())
    swipeFullscreenForward(captureBeforeSwipe = true)
    compose.waitUntil(5_000) { gallery.originalIds.size == 2 }
    waitFor("gallery-original-image")
    compose.onNodeWithTag("gallery-exit-fullscreen").performClick()
    assertPosition(2, 2)
    assertEquals(originalOrientation, compose.activity.requestedOrientation)
    assertEquals(listOf("oldest", "newer"), gallery.originalIds.toList())
    expand.performClick()
    waitFor("gallery-exit-fullscreen")
    InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
    waitFor("gallery-fullscreen")
    assertPosition(2, 2)
    assertEquals(originalOrientation, compose.activity.requestedOrientation)
  }

  @Test
  fun fullscreenTapChangesPlaybackAndExitPreservesIt() {
    val gallery = FixtureGallery(animatedCover = true)
    show(gallery)
    waitFor("gallery-entry-uniform")
    compose.onNodeWithTag("gallery-entry-uniform").performClick()
    scrollTo("gallery-group-grid", "gallery-card-oldest")
    compose.onNodeWithTag("gallery-card-oldest").performClick()
    waitFor("gallery-original-image")
    val image = compose.onNodeWithTag("gallery-original-image")
    fun playback() = image.fetchSemanticsNode().config[SemanticsProperties.StateDescription]
    val before = playback()
    compose.onNodeWithTag("gallery-fullscreen").performClick()
    waitFor("gallery-exit-fullscreen")
    assertEquals(before, playback())
    compose.onNode(isDialog()).performTouchInput { click() }
    compose.waitUntil(5_000) { playback() != before }
    val after = playback()
    compose.onNodeWithTag("gallery-exit-fullscreen").performClick()
    assertPosition(1, 2)
    assertEquals(after, playback())
    assertEquals(listOf("oldest"), gallery.originalIds.toList())
  }

  @Test
  fun listViewPreservesRosterAndOpensCopies() {
    val gallery = FixtureGallery()
    show(gallery)
    waitFor("gallery-entry-uniform")
    compose.onNodeWithTag("gallery-collection-tab").assertDoesNotExist()
    compose.onNodeWithTag("gallery-cards-tab").assertDoesNotExist()
    compose.onNodeWithText("獲得カード", substring = true).assertDoesNotExist()

    val cards = compose.onNodeWithTag("gallery-view-cards")
    val list = compose.onNodeWithTag("gallery-view-list")
    val choice = SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.RadioButton)
    cards.assert(choice).assertIsSelected()
    list.assert(choice).assertIsNotSelected().performClick().assertIsSelected()
    cards.assertIsNotSelected()
    compose.waitUntil(5_000) { "oldest" in gallery.thumbnailIds }
    capture("student-collection-list")

    scrollTo("gallery-grid", "gallery-entry-secret")
    compose.onNodeWithTag("gallery-entry-secret").assertHasNoClickAction()
    scrollTo("gallery-grid", "gallery-entry-uniform")
    compose.onNodeWithTag("gallery-entry-uniform").performClick()
    scrollTo("gallery-group-grid", "gallery-card-newer")
    compose.onNodeWithTag("gallery-card-newer").performClick()
    waitFor("gallery-original-image")
    assertEquals(listOf("newer"), gallery.originalIds.toList())
    compose.onNodeWithTag("gallery-viewer-back").performClick()
    compose.onNodeWithTag("gallery-group-back").performClick()
    scrollTo("gallery-grid", "gallery-view-list")
    list.assertIsSelected()
  }

  @Test
  fun compactFiltersRemainUsableWithLargeText() {
    val gallery = FixtureGallery()
    compose.activityRule.scenario.onActivity { activity ->
      activity.setContent {
        DeviceConfigurationOverride(
          DeviceConfigurationOverride.WindowSize(DpSize(320.dp, 800.dp)) then
            DeviceConfigurationOverride.FontScale(2f),
        ) {
          BootstrapUi(
            BootstrapScreen.State(
              ThemeChoice.Light,
              canReadRecords = true,
              debateOnline = true,
              recordOwner = "gallery-fixture",
              backStack = listOf(RecordsList, StudentGalleryRoute),
              studentGallery = gallery,
              eventSink = {},
            ),
          )
        }
      }
    }
    waitFor("gallery-filter-toggle")
    val toggle = compose.onNodeWithTag("gallery-filter-toggle")
    val acquired = compose.onNodeWithTag("gallery-acquired-only")
    acquired.assertDoesNotExist()
    compose.onNodeWithTag("gallery-entry-uniform").assertIsDisplayed()
    toggle.performClick()
    acquired.performClick().assertIsOn()
    toggle.performClick()
    acquired.assertDoesNotExist()
    compose.onNodeWithTag("gallery-view-list").performClick()
    compose.onNodeWithTag("gallery-entry-summer").assertDoesNotExist()
    toggle.performClick()
    acquired.assertIsOn()
  }

  @Test
  fun retryAndSearchOnlyShowCurrentRosterEntries() {
    val gallery = FixtureGallery(failFirstLoad = true)
    show(gallery)
    waitFor("gallery-retry")
    assertEquals(1, gallery.refreshes)
    compose.onNodeWithTag("gallery-retry").performClick()
    waitFor("gallery-search")
    assertEquals(2, gallery.refreshes)
    val search = compose.onNodeWithTag("gallery-search")
    val clearSearch =
      compose.onNodeWithContentDescription(
        compose.activity.getString(R.string.record_search_clear_text),
      )
    search.performTextInput("サンプル(制服)")
    search.performImeAction()
    compose.onNodeWithTag("gallery-entry-uniform").assertIsDisplayed()
    compose.onNodeWithTag("gallery-entry-summer").assertDoesNotExist()
    compose.onNodeWithTag("gallery-entry-secret").assertDoesNotExist()
    compose.onNodeWithTag("gallery-view-list").performClick()
    search.assertTextContains("サンプル(制服)")
    compose.onNodeWithTag("gallery-entry-uniform").assertIsDisplayed()
    clearSearch.performClick()
    clearSearch.assertDoesNotExist()
    search.performTextInput("旧名簿")
    search.performImeAction()
    compose.onNodeWithTag("gallery-card-legacy").assertDoesNotExist()
    compose
      .onNodeWithText(compose.activity.getString(R.string.gallery_no_students))
      .assertIsDisplayed()
    compose.onNodeWithTag("gallery-view-cards").performClick()
    search.assertTextContains("旧名簿")
    compose
      .onNodeWithText(compose.activity.getString(R.string.gallery_no_students))
      .assertIsDisplayed()
    clearSearch.performClick()
    clearSearch.assertDoesNotExist()
    compose.onNodeWithTag("gallery-entry-uniform").assertIsDisplayed()
  }

  @Test
  fun inlineFiltersClearSearchAndConditionsWhileKeepingSort() {
    show(FixtureGallery())
    waitFor("gallery-search")
    compose
      .onNodeWithTag("gallery-sort")
      .assert(hasText(compose.activity.getString(R.string.gallery_common)))
      .performClick()
    compose.onNodeWithText(compose.activity.getString(R.string.gallery_first_oldest)).performClick()
    compose.onNodeWithTag("gallery-school-filter").performClick()
    compose
      .onNode(hasText("架空学園") and hasAnyAncestor(hasTestTag("gallery-school-filter-menu")))
      .performClick()
    compose.onNodeWithTag("gallery-rarity-filter").performClick()
    compose
      .onNode(
        hasContentDescription(compose.activity.getString(R.string.gallery_stars, 2)) and
          hasAnyAncestor(hasTestTag("gallery-rarity-filter-menu")),
      )
      .performClick()
    compose.onNodeWithTag("gallery-acquired-only").performClick().assertIsOn()
    compose.onNodeWithTag("gallery-search").performTextInput("サンプル(制服)")
    compose.onNodeWithTag("gallery-search").performImeAction()
    compose.onNodeWithTag("gallery-view-list").performClick()
    compose.onNodeWithTag("gallery-search").assertTextContains("サンプル(制服)")
    compose.onNodeWithTag("gallery-school-filter").assert(hasText("架空学園"))
    compose.onNodeWithTag("gallery-acquired-only").assertIsOn()
    compose.onNodeWithTag("gallery-entry-uniform").assertIsDisplayed()
    compose.onNodeWithTag("gallery-entry-secret").assertDoesNotExist()
    compose.onNodeWithTag("gallery-clear-filters").performClick()
    compose.onNodeWithTag("gallery-clear-filters").assertDoesNotExist()
    compose.onNodeWithTag("gallery-view-list").assertIsSelected()
    compose
      .onNodeWithTag("gallery-sort")
      .assert(hasText(compose.activity.getString(R.string.gallery_first_oldest)))
    scrollTo("gallery-grid", "gallery-entry-secret")
    compose.onNodeWithTag("gallery-entry-secret").assertIsDisplayed()
  }

  @Test
  fun performerPickerShowsMatchingCopiesInlineAndUsesTheirOrderInTheViewer() {
    val gallery = FixtureGallery(withPerformerCopies = true)
    show(gallery)
    waitFor("gallery-performer-filter")
    val picker = compose.onNodeWithTag("gallery-performer-filter")
    val menu = hasAnyAncestor(hasTestTag("gallery-performer-filter-menu"))
    val arona = compose.activity.getString(R.string.gallery_performer_a)
    val plana = compose.activity.getString(R.string.gallery_performer_b)
    val abe = compose.activity.getString(R.string.gallery_performer_c)

    picker.performClick()
    compose.onNode(hasText(arona) and menu).assertIsDisplayed()
    compose.onNode(hasText(abe) and menu).assertIsDisplayed()
    capture("student-collection-performer-menu", "gallery-performer-filter-menu")
    compose.onNode(hasText(plana) and menu).performClick()
    picker
      .assert(hasText(plana))
      .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, plana))
    picker.performClick()
    compose.onNode(hasText(plana) and menu).assertIsSelected().performClick()
    compose
      .onNodeWithText(compose.activity.getString(R.string.gallery_performer_collection_count, 2, 3))
      .assertIsDisplayed()
    compose.onNodeWithTag("gallery-card-oldest").assertDoesNotExist()
    compose.onNodeWithTag("gallery-entry-secret").assertDoesNotExist()
    for (card in listOf("newer", "latest", "summer-card")) {
      scrollTo("gallery-grid", "gallery-card-$card")
      compose.onNodeWithTag("gallery-card-$card").assertIsDisplayed()
    }
    if (captureEnabled()) {
      scrollTo("gallery-grid", "gallery-performer-filter")
      compose.waitUntil(5_000) {
        gallery.thumbnailIds.containsAll(listOf("newer", "latest", "summer-card"))
      }
      capture("student-collection-performer-inline")
    }
    scrollTo("gallery-grid", "gallery-card-latest")
    compose.onNodeWithTag("gallery-card-latest").performClick()
    waitFor("gallery-original-image")
    assertEquals(listOf("latest"), gallery.originalIds.toList())
    compose.onNodeWithTag("gallery-group-grid").assertDoesNotExist()
    assertPosition(2, 3)
    compose.onNodeWithTag("gallery-viewer-pager").performTouchInput { swipeLeft() }
    assertPosition(3, 3)
    compose.waitUntil(5_000) { gallery.originalIds.size == 2 }
    assertEquals(listOf("latest", "summer-card"), gallery.originalIds.toList())
    compose.onNodeWithTag("gallery-viewer-back").performClick()

    scrollTo("gallery-grid", "gallery-clear-filters")
    compose.onNodeWithTag("gallery-clear-filters").performClick()
    scrollTo("gallery-grid", "gallery-entry-uniform")
    compose.onNodeWithTag("gallery-entry-uniform").assertIsDisplayed()
    compose.onNodeWithTag("gallery-card-latest").assertDoesNotExist()

    scrollTo("gallery-grid", "gallery-performer-filter")
    picker.performClick()
    compose.onNode(hasText(abe) and menu).performClick()
    picker.assert(hasText(abe))
    compose
      .onNodeWithText(compose.activity.getString(R.string.gallery_no_students))
      .assertIsDisplayed()
    capture("student-collection-performer-selected")
    compose.onNodeWithTag("gallery-card-newer").assertDoesNotExist()
    compose.onNodeWithTag("gallery-card-legacy").assertDoesNotExist()
    scrollTo("gallery-grid", "gallery-clear-filters")
    compose.onNodeWithTag("gallery-clear-filters").performClick()
    picker.assert(hasText(compose.activity.getString(R.string.record_filter_all)))
  }

  @Test
  fun offlineStartOpensSavedCollectionAndKeepsThePreviewWhenOnlyTheThumbnailIsSaved() {
    val online = mutableStateOf(false)
    val gallery = FixtureGallery(isOnline = { online.value }, saved = true)
    show(gallery, isOnline = { online.value })
    waitFor("gallery-grid")
    compose.onNodeWithText(compose.activity.getString(R.string.gallery_offline)).assertIsDisplayed()
    assertEquals(0, gallery.refreshes)
    scrollTo("gallery-grid", "gallery-entry-uniform")
    compose.onNodeWithTag("gallery-entry-uniform").performClick()
    scrollTo("gallery-group-grid", "gallery-card-oldest")
    compose.onNodeWithTag("gallery-card-oldest").performClick()
    waitFor("gallery-original-image")
    val pager = compose.onNodeWithTag("gallery-viewer-pager")
    pager.performTouchInput { swipeLeft() }
    assertPosition(2, 2)
    val label = compose.activity.getString(R.string.gallery_thumbnail_offline)
    compose.waitUntil(5_000) {
      compose.onAllNodes(hasText(label)).fetchSemanticsNodes().isNotEmpty()
    }
    compose.onNodeWithText(label).assertIsDisplayed()
    compose.waitUntil(5_000) {
      val bitmap = pager.captureToImage().asAndroidBitmap()
      try {
        Color.green(bitmap.getPixel(bitmap.width / 2, bitmap.height / 2)) > 70
      } finally {
        bitmap.recycle()
      }
    }
    capture("student-collection-offline-thumbnail", "gallery-viewer")
    compose.runOnIdle { online.value = true }
    waitFor("gallery-original-image")
    compose.onNodeWithText(label).assertDoesNotExist()
    assertPosition(2, 2)
    assertEquals(1, gallery.refreshes)
  }

  @Test
  fun cachedGridIsUsableBeforeRefreshFinishesAndRemainsAfterFailure() {
    val gallery = FixtureGallery(saved = true, failFirstLoad = true)
    val gate = CompletableDeferred<Unit>()
    show(
      object : StudentGallery by gallery {
        override suspend fun loadCollection(): StudentCollection {
          gate.await()
          return gallery.loadCollection()
        }
      },
    )
    waitFor("gallery-grid")
    compose.onNodeWithTag("gallery-view-list").performClick()
    scrollTo("gallery-grid", "gallery-entry-uniform")
    compose.onNodeWithTag("gallery-entry-uniform").assertIsDisplayed()
    gate.complete(Unit)
    val message = compose.activity.getString(R.string.gallery_refresh_failed)
    compose.waitUntil(5_000) {
      compose.onAllNodes(hasText(message)).fetchSemanticsNodes().isNotEmpty()
    }
    compose.onNodeWithTag("gallery-view-list").assertIsSelected()
    compose.onNodeWithTag("gallery-refresh").performClick()
    compose.waitUntil(5_000) { gallery.refreshes == 2 }
    compose.onNodeWithText(message).assertDoesNotExist()
    compose.onNodeWithTag("gallery-view-list").assertIsSelected()
  }

  @Test
  fun offlineStartWithoutSavedDataWaitsForReconnection() {
    val online = mutableStateOf(false)
    val gallery = FixtureGallery()
    show(gallery, isOnline = { online.value })
    val message = compose.activity.getString(R.string.gallery_empty_offline)
    compose.waitUntil(5_000) {
      compose.onAllNodes(hasText(message)).fetchSemanticsNodes().isNotEmpty()
    }
    compose.onNodeWithTag("gallery-retry").assertDoesNotExist()
    assertEquals(0, gallery.refreshes)
    compose.runOnIdle { online.value = true }
    waitFor("gallery-grid")
    assertEquals(1, gallery.refreshes)
  }

  @Test
  fun originalsUseSavedImagesOfflineAndRetryMissesWhenConnectionReturns() {
    val online = mutableStateOf(true)
    val gallery = FixtureGallery(isOnline = { online.value })
    show(gallery, isOnline = { online.value })
    waitFor("gallery-entry-uniform")
    compose.runOnIdle { online.value = false }
    scrollTo("gallery-grid", "gallery-entry-uniform")
    compose.onNodeWithTag("gallery-entry-uniform").performClick()
    compose.waitUntil(5_000) { "newer" in gallery.thumbnailIds }
    scrollTo("gallery-group-grid", "gallery-card-oldest")
    compose.onNodeWithTag("gallery-card-oldest").performClick()
    waitFor("gallery-original-image")
    assertEquals(listOf("oldest"), gallery.originalIds.toList())

    compose.onNodeWithTag("gallery-viewer-pager").performTouchInput { swipeLeft() }
    assertPosition(2, 2)
    val offlineMessage =
      hasText(compose.activity.getString(R.string.gallery_image_offline)) and
        hasAnyAncestor(hasTestTag("gallery-viewer"))
    compose.waitUntil(5_000) {
      compose.onAllNodes(offlineMessage).fetchSemanticsNodes().isNotEmpty()
    }
    compose.onNode(offlineMessage).assertIsDisplayed()
    compose.onNodeWithTag("gallery-retry").assertDoesNotExist()
    compose.runOnIdle { online.value = true }
    waitFor("gallery-original-image")
    assertEquals(listOf("oldest", "newer", "newer"), gallery.originalIds.toList())
  }

  private val dark =
    InstrumentationRegistry.getArguments().getString("shittimStudentCollectionTheme") == "dark"

  private fun show(gallery: StudentGallery, isOnline: () -> Boolean = { true }) {
    val theme = if (dark) ThemeChoice.Dark else ThemeChoice.Light
    compose.activityRule.scenario.onActivity { activity ->
      activity.setContent {
        BootstrapUi(
          BootstrapScreen.State(
            theme,
            canReadRecords = true,
            debateOnline = isOnline(),
            recordOwner = "gallery-fixture",
            backStack = listOf(RecordsList, StudentGalleryRoute),
            studentGallery = gallery,
            eventSink = {},
          ),
        )
      }
    }
  }

  private fun waitFor(tag: String) {
    compose.waitUntil(5_000) {
      compose.onAllNodes(hasTestTag(tag)).fetchSemanticsNodes().isNotEmpty()
    }
  }

  private fun swipeFullscreenForward(captureBeforeSwipe: Boolean = false) {
    val viewer = compose.onNodeWithTag("gallery-viewer")
    compose.waitUntil(5_000) { fitsFixture(viewer.captureToImage().asAndroidBitmap()) }
    if (captureBeforeSwipe) capture("student-fullscreen", "gallery-viewer")
    // Inject in physical window coordinates even when Android keeps the window portrait.
    val rotated = viewer.fetchSemanticsNode().boundsInRoot.let { it.height > it.width }
    compose.onNode(isDialog()).performTouchInput { if (rotated) swipeUp() else swipeLeft() }
  }

  // The 768 × 355 fixture is blue edge to edge. Check both sides of each letterbox boundary.
  private fun fitsFixture(bitmap: Bitmap): Boolean {
    val width = maxOf(bitmap.width, bitmap.height)
    val height = minOf(bitmap.width, bitmap.height)
    val scale = minOf(width / 768f, height / 355f)
    val dx = ((width - 768 * scale) / 2).toInt()
    val dy = ((height - 355 * scale) / 2).toInt()
    fun blue(x: Int, y: Int): Boolean {
      val pixel =
        if (bitmap.width == width) bitmap.getPixel(x, y) else bitmap.getPixel(height - 1 - y, x)
      return Color.blue(pixel) > 100
    }
    return blue(dx + 4, height / 2) &&
      blue(width - dx - 5, height / 2) &&
      blue(width / 2, dy + 4) &&
      blue(width / 2, height - dy - 5) &&
      (dx < 5 || (!blue(dx - 5, height / 2) && !blue(width - dx + 4, height / 2))) &&
      (dy < 5 || (!blue(width / 2, dy - 5) && !blue(width / 2, height - dy + 4)))
  }

  private fun assertPosition(current: Int, total: Int) {
    compose
      .onNodeWithText(compose.activity.getString(R.string.gallery_card_position, current, total))
      .assertIsDisplayed()
  }

  private fun scrollTo(grid: String, tag: String) {
    compose.onNodeWithTag(grid).performScrollToNode(hasTestTag(tag))
  }

  private fun captureEnabled() =
    InstrumentationRegistry.getArguments().getString("shittimCaptureStudentCollection") == "true"

  private fun capture(fileName: String, tag: String? = null) {
    if (!captureEnabled()) return
    val bitmap =
      (if (tag == null) compose.onRoot() else compose.onNodeWithTag(tag))
        .captureToImage()
        .asAndroidBitmap()
    val name = if (dark) "$fileName-dark.png" else "$fileName.png"
    File(requireNotNull(compose.activity.getExternalFilesDir(null)), name).outputStream().use {
      bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
    }
  }

  private class FixtureGallery(
    private var failFirstLoad: Boolean = false,
    private val isOnline: () -> Boolean = { true },
    withPerformerCopies: Boolean = false,
    private val animatedCover: Boolean = false,
    private val saved: Boolean = false,
  ) : StudentGallery {
    private val oldest =
      GalleryCard(
        "oldest",
        "uniform",
        "サンプル（制服）",
        "架空学園",
        2,
        Instant.parse("2026-11-11T13:00:00Z"),
        GalleryPerformer.Arona,
        "架空の獲得者",
        false,
        true,
      )
    private val newer =
      oldest.copy(
        cardId = "newer",
        postedAt = Instant.parse("2026-11-12T13:00:00Z"),
        performer = GalleryPerformer.Plana,
      )
    private val legacy =
      oldest.copy(
        cardId = "legacy",
        studentId = "removed",
        studentName = "旧名簿の生徒",
        schoolName = "旧学園",
        rarity = null,
        postedAt = Instant.parse("2026-11-10T13:00:00Z"),
        performer = GalleryPerformer.Abe,
        thumbnailReady = false,
      )
    private val summer = GalleryRosterEntry("summer", "サンプル（水着）", "架空学園", 3)
    private val latest =
      newer.copy(cardId = "latest", postedAt = Instant.parse("2026-11-14T13:00:00Z"))
    private val summerCard =
      newer.copy(
        cardId = "summer-card",
        studentId = summer.studentId,
        studentName = requireNotNull(summer.studentName),
        rarity = summer.rarity,
        postedAt = Instant.parse("2026-11-13T13:00:00Z"),
      )
    private val spring = GalleryRosterEntry("spring", "サンプル（春服）", "架空学園", 1)
    private val springCard =
      oldest.copy(
        cardId = "spring-card",
        studentId = spring.studentId,
        studentName = requireNotNull(spring.studentName),
        rarity = spring.rarity,
        postedAt = Instant.parse("2026-11-15T13:00:00Z"),
      )
    private val collection =
      StudentCollection(
        GalleryRosterResponse(
          1,
          listOfNotNull(
            GalleryRosterEntry("uniform", oldest.studentName, oldest.schoolName, 2),
            summer,
            GalleryRosterEntry("secret", null, null, 4),
            spring.takeIf { withPerformerCopies },
          ),
        ),
        if (withPerformerCopies) listOf(springCard, latest, summerCard, newer, oldest, legacy)
        else listOf(newer, oldest, legacy),
      )
    val thumbnailIds = CopyOnWriteArrayList<String>()
    val originalIds = CopyOnWriteArrayList<String>()
    @Volatile
    var refreshes = 0
      private set

    private val sampleImages = collection.cards.associate { it.cardId to fixtureImage(it) }

    override suspend fun cachedCollection() = collection.takeIf { saved }

    override suspend fun loadCollection(): StudentCollection {
      refreshes++
      if (failFirstLoad) {
        failFirstLoad = false
        throw GalleryReadException(GalleryReadFailure.UNAVAILABLE)
      }
      return collection
    }

    override suspend fun loadThumbnails(
      ids: List<String>,
      onCached: (Map<String, ByteArray>) -> Unit,
    ): Map<String, ByteArray> {
      thumbnailIds.addAll(ids)
      return ids
        .filter { isOnline() || saved || it == oldest.cardId }
        .associateWith(sampleImages::getValue)
    }

    override suspend fun loadOriginal(id: String): ByteArray {
      originalIds.add(id)
      if (!isOnline() && id != oldest.cardId)
        throw GalleryReadException(GalleryReadFailure.UNAVAILABLE)
      if (animatedCover && id == oldest.cardId) return Base64.getDecoder().decode(syntheticGif)
      return sampleImages.getValue(id)
    }

    override fun close() = Unit
  }
}

private fun fixtureImage(card: GalleryCard): ByteArray {
  val bitmap = Bitmap.createBitmap(768, 355, Bitmap.Config.ARGB_8888)
  val canvas = Canvas(bitmap)
  val paint = Paint(Paint.ANTI_ALIAS_FLAG)
  paint.shader =
    LinearGradient(
      0f,
      0f,
      768f,
      355f,
      Color.rgb(28, 67, 122),
      Color.rgb(103, 154, 190),
      Shader.TileMode.CLAMP,
    )
  canvas.drawRect(0f, 0f, 768f, 355f, paint)
  paint.shader = null
  paint.color = Color.rgb(225, 238, 248)
  canvas.drawCircle(540f, 137f, 70f, paint)
  canvas.drawOval(405f, 230f, 675f, 480f, paint)
  paint.color = Color.WHITE
  paint.textSize = 48f
  canvas.drawText(card.studentName, 64f, 156f, paint)
  paint.textSize = 30f
  canvas.drawText(galleryDate.format(card.postedAt), 64f, 215f, paint)
  return ByteArrayOutputStream().use { buffer ->
    bitmap.compress(Bitmap.CompressFormat.PNG, 100, buffer)
    bitmap.recycle()
    buffer.toByteArray()
  }
}
