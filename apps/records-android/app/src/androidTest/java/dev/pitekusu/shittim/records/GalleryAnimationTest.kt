package dev.pitekusu.shittim.records

import android.graphics.Color
import android.os.SystemClock
import androidx.activity.compose.setContent
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.pitekusu.shittim.records.ui.ShittimTheme
import java.util.Base64
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@ScreenTest
class GalleryAnimationTest {
  @get:Rule val compose = createAndroidComposeRule<MainActivity>()

  @Test fun apngPlaysAutomaticallyAndCanBePaused() = verifyPlayback(syntheticApng, autoplay = true)

  @Test fun gifShowsPosterAndPlaysOnDemand() = verifyPlayback(syntheticGif, autoplay = false)

  private fun verifyPlayback(encoded: String, autoplay: Boolean) {
    val bytes = Base64.getDecoder().decode(encoded)
    compose.activityRule.scenario.onActivity { activity ->
      activity.setContent {
        ShittimTheme {
          GalleryOriginalImage(
            bytes,
            onError = { error("Synthetic image failed to decode") },
            animationsEnabled = autoplay,
          )
        }
      }
    }
    val image = compose.onNodeWithTag("gallery-original-image")

    fun waitForPlayback(playing: Boolean) {
      val state =
        compose.activity.getString(
          if (playing) R.string.gallery_animation_playing else R.string.gallery_animation_paused,
        )
      val matcher =
        hasTestTag("gallery-original-image") and
          SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, state)
      compose.waitUntil(5_000) { compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty() }
    }

    fun frameColor(): Int {
      val bitmap = image.captureToImage().asAndroidBitmap()
      return try {
        bitmap.getPixel(bitmap.width / 2, bitmap.height / 2)
      } finally {
        bitmap.recycle()
      }
    }

    fun waitForFrame(color: Int) = compose.waitUntil(7_000) { frameColor() == color }

    waitForPlayback(autoplay)
    compose
      .onNodeWithText(compose.activity.getString(R.string.gallery_animation_play))
      .assertDoesNotExist()
    compose
      .onNodeWithText(compose.activity.getString(R.string.gallery_animation_pause))
      .assertDoesNotExist()
    if (!autoplay) {
      waitForFrame(Color.RED)
      image.performTouchInput { click() }
      waitForPlayback(true)
    }
    waitForFrame(Color.BLUE)
    // A screen reader can pause on the second frame, without going back to the red poster.
    image.performSemanticsAction(SemanticsActions.OnClick)
    waitForPlayback(false)
    val start = SystemClock.uptimeMillis()
    var stayedStill = true
    compose.waitUntil(3_000) {
      stayedStill = stayedStill && frameColor() == Color.BLUE
      SystemClock.uptimeMillis() - start >= 800
    }
    assertTrue("Pause must keep the second frame throughout a full loop", stayedStill)
    image.performTouchInput {
      advanceEventTime(600)
      click()
    }
    waitForPlayback(true)
    waitForFrame(Color.RED)
    waitForFrame(Color.BLUE)
    image.performTouchInput {
      advanceEventTime(600)
      click()
    }
    waitForPlayback(false)
  }
}

// Two 80 x 40 frames, solid red then solid blue, 400 ms per frame and an infinite loop.
private const val syntheticApng =
  "iVBORw0KGgoAAAANSUhEUgAAAFAAAAAoCAIAAADmAupWAAAACGFjVEwAAAACAAAAAPON" +
    "k3AAAAAaZmNUTAAAAAAAAABQAAAAKAAAAAAAAAAAAAIABQAAYZxztgAAAEhJREFUeJztz4ENABAAwDD8/zNfkNR6wTb3+Mt6HXBb" +
    "w7qGdQ3rGtY1rGtY17CuYV3DuoZ1Desa1jWsa1jXsK5hXcO6hnUN6w6LxgFPm+Z7SQAAABpmY1RMAAAAAQAAAFAAAAAoAAAAAA" +
    "AAAAAAAgAFAAD675liAAAAT2ZkQVQAAAACeJztzwENACEQwLDj/XsGF3wyWgXbmtnzku/vgNsM1xmuM1xnuM5wneE6w3WG6wzX" +
    "Ga4zXGe4znCd4TrDdYbrDNcZrjNcdwCJyAFPZsTgvAAAAABJRU5ErkJggg=="
internal const val syntheticGif =
  "R0lGODlhUAAoAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAKAAAACwA" +
    "AAAAUAAoAAAIXQABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzJsqXLlzBjypxJs6bNmz" +
    "hz6tzJs6fPn0CDCh1KtKjRo0iTKl3KtKnTpygDAgAh+QQBKAABACwAAAAAUAAoAIEAAP8AAAAAAAAAAAAIXQABCBxIsKDBgwgTK" +
    "lzIsKHDhxAjSpxIsaLFixgzatzIsaPHjyBDihxJsqTJkyhTqlzJsqXLlzBjypxJs6bNmzhz6tzJs6fPn0CDCh1KtKjRo0iTKl3" +
    "KtKnTpygDAgA7"
