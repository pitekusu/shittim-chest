package dev.pitekusu.shittim.records

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.PackageManager
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.compose.setContent
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeRight
import androidx.core.app.ActivityOptionsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.SdkSuppress
import androidx.work.Configuration
import androidx.work.WorkManager
import androidx.work.impl.WorkManagerImpl
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import dev.pitekusu.shittim.records.ui.ShittimTheme
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
@ScreenTest
class RecordNotificationControlsTest {
  @get:Rule val compose = createAndroidComposeRule<MainActivity>()

  @Test
  fun legacyVibrationActionSelectsNewChannelWithoutEnablingAppNotifications() {
    val context = compose.activity.applicationContext
    val preferences = context.getSharedPreferences("record-notification-v1", Context.MODE_PRIVATE)
    val system = context.getSystemService(NotificationManager::class.java)
    val previous = system.getNotificationChannel(RECORD_NOTIFICATION_CHANNEL)
    val newer = system.getNotificationChannel(RECORD_NOTIFICATION_VIBRATION_CHANNEL)
    check(preferences.edit().clear().putBoolean("enabled", false).commit())
    system.createNotificationChannel(
      NotificationChannel(
          RECORD_NOTIFICATION_CHANNEL,
          "架空の議論結果",
          NotificationManager.IMPORTANCE_DEFAULT,
        )
        .apply { enableVibration(false) },
    )
    RecordNotifications.changed()
    try {
      compose.activityRule.scenario.onActivity { activity ->
        activity.setContent {
          ShittimTheme(false) { RecordNotificationControls() }
        }
      }
      compose.onNodeWithTag("record-notification-vibration").assertIsDisplayed().performClick()
      compose.onNodeWithTag("record-notification-vibration").assertDoesNotExist()
      assertTrue(RecordNotificationSettings(context).vibrationChannelSelected)
      assertFalse(RecordNotificationSettings(context).optedIn)
      assertEquals(
        RECORD_NOTIFICATION_VIBRATION_CHANNEL,
        activeRecordNotificationChannelId(context),
      )
      assertEquals(
        newer?.shouldVibrate() ?: true,
        checkNotNull(system.getNotificationChannel(RECORD_NOTIFICATION_VIBRATION_CHANNEL))
          .shouldVibrate(),
      )
    } finally {
      compose.activityRule.scenario.onActivity { it.setContent {} }
      if (previous == null) system.deleteNotificationChannel(RECORD_NOTIFICATION_CHANNEL)
      if (newer == null) system.deleteNotificationChannel(RECORD_NOTIFICATION_VIBRATION_CHANNEL)
      check(preferences.edit().clear().commit())
      RecordNotifications.changed()
    }
  }

  @Test
  fun absentFirebaseConfigurationDoesNotOfferAnUnusablePermissionRequest() {
    val context = compose.activity.applicationContext
    val preferences = context.getSharedPreferences("record-notification-v1", Context.MODE_PRIVATE)
    check(preferences.edit().clear().commit())
    try {
      compose.activityRule.scenario.onActivity { activity ->
        activity.setContent {
          ShittimTheme(darkTheme = false) {
            RecordNotificationPermissionEffect(authorized = true)
            RecordNotificationControls()
          }
        }
      }
      compose.onNodeWithTag("record-notification-settings").assertIsDisplayed().assertIsNotEnabled()
      compose
        .onNodeWithTag("record-notification-switch", useUnmergedTree = true)
        .assertIsOn()
        .assertIsNotEnabled()
      compose.onNodeWithText("通知設定の準備中").assertIsDisplayed()
      compose.waitForIdle()
      assertFalse(RecordNotificationSettings(context).permissionRequested)
    } finally {
      check(preferences.edit().clear().commit())
    }
  }

  @Test
  fun osPermissionDenialStillAllowsSwitchingOffAndPersistsTheChoice() {
    val context = compose.activity.applicationContext
    val preferences = context.getSharedPreferences("record-notification-v1", Context.MODE_PRIVATE)
    val firebase =
      FirebaseApp.initializeApp(
        context,
        FirebaseOptions.Builder()
          .setApplicationId("1:000000000000:android:0123456789abcdef012345")
          .setProjectId("synthetic-record-menu")
          .setApiKey("synthetic-not-a-real-key")
          .build(),
        "record-notification-menu-test",
      )
    check(preferences.edit().clear().commit())
    RecordNotificationSettings(context).permissionResult(false)
    RecordNotifications.changed()
    try {
      assertFalse(RecordNotifications.permitted(context))
      compose.activityRule.scenario.onActivity { activity ->
        activity.setContent { ShittimTheme(darkTheme = false) { RecordNotificationControls() } }
      }
      compose.onNodeWithTag("record-notification-os-settings").assertIsDisplayed()
      compose
        .onNodeWithTag("record-notification-switch", useUnmergedTree = true)
        .assertIsOn()
        .performClick()
      compose.onNodeWithTag("record-notification-switch", useUnmergedTree = true).assertIsOff()
      compose.onNodeWithText("オフ").assertIsDisplayed()
      assertFalse(RecordNotificationSettings(context).optedIn)
      RecordNotifications.revoke(context)
      assertFalse(RecordNotificationSettings(context).optedIn)
    } finally {
      compose.activityRule.scenario.onActivity { it.setContent {} }
      WorkManager.getInstance(context)
        .cancelUniqueWork("records-notification-registration-v1")
        .result
        .get(10, TimeUnit.SECONDS)
      firebase.delete()
      check(preferences.edit().clear().commit())
    }
  }

  @SuppressLint("RestrictedApi") // Restore the app's original WorkManager after the test.
  @SdkSuppress(minSdkVersion = 33)
  @Test
  fun draggingTheSwitchKeepsTheAppChoiceWhenAndroidDeniesPermission() {
    val app = compose.activity.applicationContext
    val context = withoutNotificationPermission(app)
    val preferences = app.getSharedPreferences("record-notification-v1", Context.MODE_PRIVATE)
    val firebase =
      FirebaseApp.initializeApp(
        app,
        FirebaseOptions.Builder()
          .setApplicationId("1:000000000000:android:0123456789abcdef012345")
          .setProjectId("synthetic-record-menu")
          .setApiKey("synthetic-not-a-real-key")
          .build(),
        "record-notification-drag-test",
      )
    val previouslyRevoked = RecordNotifications.locallyRevoked
    val originalManager = WorkManager.getInstance(app) as WorkManagerImpl
    var testManager: WorkManager? = null
    val showControls = mutableStateOf(true)
    var requestCode: Int? = null
    var launches = 0
    val registry =
      object : ActivityResultRegistry() {
        override fun <I, O> onLaunch(
          code: Int,
          contract: ActivityResultContract<I, O>,
          input: I,
          options: ActivityOptionsCompat?,
        ) {
          assertEquals(Manifest.permission.POST_NOTIFICATIONS, input)
          requestCode = code
          launches++
        }
      }
    val owner =
      object : ActivityResultRegistryOwner {
        override val activityResultRegistry = registry
      }

    check(preferences.edit().clear().putBoolean("enabled", false).commit())
    try {
      // Keep registration's network constraint unmet while testing the permission UI.
      WorkManagerTestInitHelper.initializeTestWorkManager(
        app,
        Configuration.Builder().setExecutor(SynchronousExecutor()).build(),
      )
      testManager = WorkManager.getInstance(app)
      compose.activityRule.scenario.onActivity { activity ->
        activity.setContent {
          CompositionLocalProvider(
            LocalContext provides context,
            LocalActivityResultRegistryOwner provides owner,
          ) {
            ShittimTheme(darkTheme = false) {
              if (showControls.value) {
                RecordNotificationPermissionEffect(authorized = true)
                RecordNotificationControls()
              }
            }
          }
        }
      }
      val switch = compose.onNodeWithTag("record-notification-switch", useUnmergedTree = true)
      switch.assertIsOff()
      compose.runOnIdle { assertEquals(0, launches) }
      switch.performTouchInput { swipeRight() }
      switch.assertIsOn()
      compose.runOnIdle {
        assertEquals(1, launches)
        assertTrue(registry.dispatchResult(checkNotNull(requestCode), false))
        val stored = RecordNotificationSettings(app)
        assertTrue(stored.optedIn)
        assertTrue(stored.permissionDenied)
      }
      compose.onNodeWithText(context.getString(R.string.notification_denied)).assertIsDisplayed()
      compose.onNodeWithTag("record-notification-os-settings").assertIsDisplayed()

      compose.runOnIdle { showControls.value = false }
      switch.assertDoesNotExist()
      compose.runOnIdle { showControls.value = true }
      switch.assertIsOn()
      compose.onNodeWithText(context.getString(R.string.notification_denied)).assertIsDisplayed()
      compose.runOnIdle { assertEquals(1, launches) }

      switch.performTouchInput { swipeLeft() }
      switch.assertIsOff()
      compose.onNodeWithText(context.getString(R.string.notification_disabled)).assertIsDisplayed()
      assertFalse(RecordNotificationSettings(app).optedIn)
      assertTrue(RecordNotificationSettings(app).permissionDenied)
    } finally {
      compose.activityRule.scenario.onActivity { it.setContent {} }
      try {
        testManager?.cancelAllWork()?.result?.get(10, TimeUnit.SECONDS)
        if (testManager != null) WorkManagerTestInitHelper.closeWorkDatabase()
      } finally {
        WorkManagerImpl.setDelegate(originalManager)
        firebase.delete()
        check(preferences.edit().clear().commit())
        RecordNotifications.locallyRevoked = previouslyRevoked
        RecordNotifications.changed()
      }
    }
  }

  private fun withoutNotificationPermission(context: Context): Context =
    object : ContextWrapper(context) {
      override fun checkPermission(permission: String, pid: Int, uid: Int): Int =
        if (permission == Manifest.permission.POST_NOTIFICATIONS) PackageManager.PERMISSION_DENIED
        else super.checkPermission(permission, pid, uid)
    }
}
