package dev.pitekusu.shittim.records

import android.graphics.Bitmap
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.pitekusu.shittim.records.ui.ShittimTheme
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@ScreenTest
class RecordsAboutScreenTest {
  @get:Rule val compose = createAndroidComposeRule<MainActivity>()

  @Test
  fun bundledDataTabsHistoryAndBack() {
    var wentBack = false
    show { wentBack = true }
    val data = readRecordsAbout(compose.activity.assets)
    data.models.forEach {
      compose.onNodeWithText(it.version).assertIsDisplayed()
    }
    compose.onNodeWithTag("about-loaded").performTouchInput { swipeLeft() }
    compose.onNodeWithTag("about-tab-1").assertIsSelected()
    assertEquals(
      listOf(
        "Kotlin",
        "Jetpack Compose",
        "Material 3",
        "Navigation 3",
        "Circuit",
        "Ktor Client",
        "Room",
        "Coil",
        "WorkManager",
      ),
      data.technologies.map { it.name },
    )
    assertTrue(data.technologies.all { it.version.isNotBlank() && it.purpose.isNotBlank() })
    compose.onNodeWithText("Kotlin").assertIsDisplayed()
    compose.onNodeWithText("Jetpack Compose").assertIsDisplayed()
    compose.onNodeWithText("WorkManager").performScrollTo().assertIsDisplayed()
    compose.onNodeWithTag("about-tab-2").performClick()
    compose.onNodeWithText(BuildConfig.VERSION_NAME).assertIsDisplayed()
    compose.onNodeWithTag("about-tab-3").performClick()
    compose.onNodeWithText(data.history.first().summary).assertIsDisplayed()
    val month = data.history.last().month
    compose.onNodeWithTag("about-month").performClick()
    compose.onNodeWithTag("about-month-$month").performScrollTo().performClick()
    compose.onNodeWithText(data.history.first { it.month == month }.summary).assertIsDisplayed()
    compose
      .onNodeWithContentDescription(compose.activity.getString(R.string.about_back))
      .performClick()
    compose.runOnIdle { assertTrue(wentBack) }
  }

  @Test
  fun largeTextStillReachesHistory() {
    show(320, fontScale = 2f)
    compose.onNodeWithTag("about-tab-1").performScrollTo().performClick()
    compose.onNodeWithText("バックグラウンド同期").performScrollTo().assertIsDisplayed()
    compose.onNodeWithTag("about-tab-3").performScrollTo().performClick()
    compose.onNodeWithTag("about-month").assertIsDisplayed()
  }

  @Test
  fun wideOverviewIncludesTheVersionsAndSources() {
    show(900, 800)
    compose.onNodeWithText("Androidの技術構成").assertIsDisplayed()
    compose.onNodeWithText("Kotlin").assertIsDisplayed()
    compose.onNodeWithText("Node.js").assertDoesNotExist()
    compose.onNodeWithText("討論モデル").assertIsDisplayed()
    compose.onNodeWithText("GitHub リポジトリ").performScrollTo().assertIsDisplayed()
    compose.onNodeWithTag("about-tab-1").performClick()
    compose.onNodeWithTag("about-month").assertIsDisplayed()
  }

  @Test
  fun captureNativeAboutLayouts() {
    if (InstrumentationRegistry.getArguments().getString("shittimCaptureAbout") != "true") return
    data class Layout(
      val name: String,
      val width: Int,
      val height: Int,
      val dark: Boolean,
      val font: Float = 1f,
    )
    for (layout in
      listOf(
        Layout("light", 390, 802, false),
        Layout("dark", 390, 802, true),
        Layout("small", 320, 650, false, 2f),
        Layout("tablet", 940, 828, true),
        Layout("landscape", 780, 336, false),
      )) {
      show(layout.width, layout.height, layout.font, layout.dark)
      for (tab in 0..(if (layout.width >= 800) 1 else 3)) {
        val action = compose.onNodeWithTag("about-tab-$tab")
        if (layout.font > 1f) action.performScrollTo()
        action.performClick()
        compose.onNodeWithTag("about-tab-$tab").assertIsSelected()
        val bitmap = compose.onNodeWithTag("about-screen").captureToImage().asAndroidBitmap()
        File(
            requireNotNull(compose.activity.getExternalFilesDir(null)),
            "about-android-${layout.name}-$tab.png",
          )
          .outputStream()
          .use {
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, it)
          }
      }
    }
  }

  private fun show(
    width: Int = 390,
    height: Int = 802,
    fontScale: Float = 1f,
    dark: Boolean = false,
    back: () -> Unit = {},
  ) {
    compose.activityRule.scenario.onActivity { activity ->
      activity.setContent {
        BoxWithConstraints(Modifier.safeDrawingPadding()) {
          val density =
            minOf(
              LocalDensity.current.density,
              constraints.maxWidth.toFloat() / width,
              constraints.maxHeight.toFloat() / height,
            )
          CompositionLocalProvider(LocalDensity provides Density(density, fontScale)) {
            ShittimTheme(dark) {
              Box(Modifier.width(width.dp).height(height.dp)) { RecordsAboutScreen(back) }
            }
          }
        }
      }
    }
    compose.waitUntil(10_000) {
      compose.onAllNodesWithTag("about-loaded").fetchSemanticsNodes().isNotEmpty()
    }
  }
}
