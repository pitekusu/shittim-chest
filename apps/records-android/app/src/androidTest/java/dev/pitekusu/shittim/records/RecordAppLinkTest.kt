package dev.pitekusu.shittim.records

import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.net.Uri
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.runner.lifecycle.ActivityLifecycleCallback
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import dev.pitekusu.shittim.records.auth.MobileSessionModel
import dev.pitekusu.shittim.records.auth.PendingDestination
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RecordAppLinkTest {
  @Test
  fun coldLinkIsQueuedOnceAndRecreationDoesNotReplaceThePendingRequest() {
    val destination = "/records/${"a".repeat(43)}"
    ActivityScenario.launch<MainActivity>(link(destination)).use { scenario ->
      awaitReady(scenario)
      var pending: PendingDestination? = null
      scenario.onActivity {
        val session = normalSession(it)
        pending = session.pendingDestination.value
        assertEquals(destination, pending?.returnTo)
        assertNull(session.offlineCacheAccountId) // A route is not permission to read a record.
      }
      scenario.recreate()
      awaitReady(scenario)
      scenario.onActivity {
        assertSame(pending, normalSession(it).pendingDestination.value)
      }
    }
  }

  @Test
  fun warmLinkUsesTheSameValidationAndDiscardedLinksCannotReappearAfterRecreation() {
    val first = "/records/${"a".repeat(43)}"
    val second = "/records/${"b".repeat(43)}"
    ActivityScenario.launch<MainActivity>(link(first)).use { scenario ->
      awaitReady(scenario)
      var pending: PendingDestination? = null
      deliver(scenario, link(second))
      scenario.onActivity {
        val session = normalSession(it)
        pending = session.pendingDestination.value
        assertEquals(second, pending?.returnTo)
      }
      deliver(scenario, link("$first?next=/admin"))
      scenario.onActivity {
        val session = normalSession(it)
        assertSame(pending, session.pendingDestination.value)
        session.discardDestination()
      }
      scenario.recreate()
      awaitReady(scenario)
      scenario.onActivity {
        assertNull(normalSession(it).pendingDestination.value)
      }
    }
  }

  @Test
  fun staleNotificationCannotQueueAColdLinkOrReplaceAWarmDestination() {
    val destination = "/records/${"a".repeat(43)}"
    val staleBinding = "s".repeat(43)
    val coldStale =
      link("/records/${"b".repeat(43)}").putExtra(RECORD_NOTIFICATION_BINDING, staleBinding)
    ActivityScenario.launch<MainActivity>(coldStale).use { scenario ->
      awaitReady(scenario)
      var pending: PendingDestination? = null
      scenario.onActivity {
        assertNull(normalSession(it).pendingDestination.value)
      }
      deliver(scenario, link(destination))
      scenario.onActivity {
        pending = normalSession(it).pendingDestination.value
        assertEquals(destination, pending?.returnTo)
      }
      val warmStale =
        link("/records/${"c".repeat(43)}").putExtra(RECORD_NOTIFICATION_BINDING, staleBinding)
      deliver(scenario, warmStale)
      scenario.onActivity {
        val session = normalSession(it)
        assertSame(pending, session.pendingDestination.value)
      }
    }
  }

  @Test
  fun galleryLinkResolvesAndQueuesTheColdDestinationAcrossRecreation() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val gallery = galleryLink(context)
    assertEquals(
      MainActivity::class.java.name,
      gallery.resolveActivity(context.packageManager)?.className,
    )
    ActivityScenario.launch<MainActivity>(gallery).use { scenario ->
      awaitReady(scenario)
      var pending: PendingDestination? = null
      scenario.onActivity {
        val session = normalSession(it)
        pending = session.pendingDestination.value
        assertEquals(STUDENT_GALLERY_PATH, pending?.returnTo)
        assertNull(session.offlineCacheAccountId)
      }
      scenario.recreate()
      awaitReady(scenario)
      scenario.onActivity {
        assertSame(pending, normalSession(it).pendingDestination.value)
        normalSession(it).discardDestination()
      }
      scenario.recreate()
      awaitReady(scenario)
      scenario.onActivity { assertNull(normalSession(it).pendingDestination.value) }
    }
  }

  @Test
  fun galleryLinkFromOutsideTheTaskReusesTheActivityAndIsNotReplayed() {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val component = requireNotNull(galleryLink(context).resolveActivity(context.packageManager))
    assertEquals(
      ActivityInfo.LAUNCH_SINGLE_TASK,
      context.packageManager.getActivityInfo(component, 0).launchMode,
    )
    ActivityScenario.launch<MainActivity>(link("/records/${"a".repeat(43)}")).use { scenario ->
      awaitReady(scenario)
      deliver(scenario, galleryLink(context))
      scenario.onActivity {
        val session = normalSession(it)
        assertEquals(STUDENT_GALLERY_PATH, session.pendingDestination.value?.returnTo)
        session.discardDestination()
      }
      scenario.recreate()
      awaitReady(scenario)
      scenario.onActivity { assertNull(normalSession(it).pendingDestination.value) }
    }
  }

  private fun galleryLink(context: Context) =
    Intent(Intent.ACTION_VIEW, Uri.parse("https://shittim.pitekusu.dev$STUDENT_GALLERY_PATH"))
      .setPackage(context.packageName)
      .addCategory(Intent.CATEGORY_BROWSABLE)

  private fun link(path: String) =
    Intent(Intent.ACTION_VIEW, Uri.parse("https://shittim.pitekusu.dev$path"))
      .setClass(ApplicationProvider.getApplicationContext(), MainActivity::class.java)

  private fun normalSession(activity: MainActivity): MobileSessionModel =
    requireNotNull(
      (ViewModelProvider(activity)[RecordsAppModel::class.java].state.value
          as RecordsAppState.Ready)
        .runtime
        .session,
    )

  private fun awaitReady(scenario: ActivityScenario<MainActivity>) {
    lateinit var app: RecordsAppModel
    scenario.onActivity { app = ViewModelProvider(it)[RecordsAppModel::class.java] }
    // Await on the instrumentation thread; Activity callbacks must leave Main free to restore.
    runBlocking {
      val ready = withTimeout(5_000) { app.state.first { it != RecordsAppState.Loading } }
      assertTrue("normal app mode did not become ready", ready is RecordsAppState.Ready)
    }
  }

  private fun deliver(scenario: ActivityScenario<MainActivity>, intent: Intent) {
    val context = ApplicationProvider.getApplicationContext<Context>()
    val lifecycle = ActivityLifecycleMonitorRegistry.getInstance()
    val resumed = CountDownLatch(1)
    lateinit var target: MainActivity
    scenario.onActivity { target = it }
    val callback = ActivityLifecycleCallback { activity, stage ->
      if (activity === target && stage == Stage.RESUMED) resumed.countDown()
    }
    lifecycle.addLifecycleCallback(callback)
    try {
      // onNewIntent is followed by onResume; main-thread idle alone can precede Binder delivery.
      context.startActivity(Intent(intent).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      assertTrue("warm link did not resume its Activity", resumed.await(5, TimeUnit.SECONDS))
    } finally {
      lifecycle.removeLifecycleCallback(callback)
    }
  }

  @Test
  fun acceptsOnlyCanonicalRecordLinks() {
    val id = "a".repeat(43)
    val path = "/records/$id"
    assertEquals(path, recordsAppLinkDestination("https://shittim.pitekusu.dev$path"))
    for (url in
      listOf(
        null,
        "https://shittim.pitekusu.dev/records/short",
        "https://shittim.pitekusu.dev$path?next=/admin",
        "https://shittim.pitekusu.dev$path#fragment",
        "https://shittim.pitekusu.dev$path%",
        "https://shittim.pitekusu.dev/records/%61${"a".repeat(42)}",
        "https://shittim.pitekusu.dev.evil.example$path",
        "http://shittim.pitekusu.dev$path",
        "https://shittim.pitekusu.dev:443$path",
      )) assertNull(recordsAppLinkDestination(url))
  }

  @Test
  fun acceptsOnlyCanonicalGalleryLinks() {
    assertEquals(
      STUDENT_GALLERY_PATH,
      recordsAppLinkDestination("https://shittim.pitekusu.dev/gallery"),
    )
    for (url in
      listOf(
        "https://shittim.pitekusu.dev/gallery/",
        "https://shittim.pitekusu.dev/gallery/card",
        "https://shittim.pitekusu.dev/gallery?",
        "https://shittim.pitekusu.dev/gallery#",
        "https://shittim.pitekusu.dev/%67allery",
        "https://shittim.pitekusu.dev.evil.example/gallery",
        java.net
          .URI("https", "user", "shittim.pitekusu.dev", -1, "/gallery", null, null)
          .toString(),
        "https://shittim.pitekusu.dev:443/gallery",
        "http://shittim.pitekusu.dev/gallery",
      )) assertNull(recordsAppLinkDestination(url))
  }
}
