package dev.pitekusu.shittim.records

import android.content.ClipData
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DebateImageShareTest {
  private val first = Uri.parse("content://images.example.test/first")
  private val second = Uri.parse("content://images.example.test/second")
  private val context =
    object : ContextWrapper(ApplicationProvider.getApplicationContext<Context>()) {
      override fun checkUriPermission(uri: Uri, pid: Int, uid: Int, modeFlags: Int): Int =
        if ((uri == first || uri == second) && modeFlags == Intent.FLAG_GRANT_READ_URI_PERMISSION)
          PackageManager.PERMISSION_GRANTED
        else PackageManager.PERMISSION_DENIED
    }

  @Test
  fun acceptsOneGrantedImageFromExtraStream() {
    val intent = imageIntent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, first)
    assertEquals(listOf(first), parseDebateImageShare(context, intent)?.uris)
  }

  @Test
  fun acceptsMultipleImagesFromExtraStreamOrClipDataInOrder() {
    val intent =
      imageIntent(Intent.ACTION_SEND_MULTIPLE).apply {
        putParcelableArrayListExtra(Intent.EXTRA_STREAM, arrayListOf(second, first))
        clipData = ClipData.newRawUri("images", second).apply { addItem(ClipData.Item(first)) }
      }
    assertEquals(listOf(second, first), parseDebateImageShare(context, intent)?.uris)
    intent.removeExtra(Intent.EXTRA_STREAM)
    assertEquals(listOf(second, first), parseDebateImageShare(context, intent)?.uris)
  }

  @Test
  fun rejectsAnUnsupportedActionOrMimeType() {
    assertNull(parseDebateImageShare(context, imageIntent(Intent.ACTION_VIEW)))
    assertNull(parseDebateImageShare(context, Intent(Intent.ACTION_SEND).setType("text/plain")))
  }

  @Test
  fun rejectsUnreadableUrisAndAnOversizedSelection() {
    for (uri in
      listOf(
        Uri.parse("content://images.example.test/denied"),
        Uri.parse("https://images.example.test/first"),
      )) {
      val intent =
        imageIntent(Intent.ACTION_SEND)
          .putExtra(Intent.EXTRA_STREAM, uri)
          .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      assertEquals(emptyList<Uri>(), parseDebateImageShare(context, intent)?.uris)
    }
    val tooMany =
      imageIntent(Intent.ACTION_SEND_MULTIPLE)
        .putParcelableArrayListExtra(
          Intent.EXTRA_STREAM,
          ArrayList(List(MAX_ATTACHMENT_COUNT + 1) { first }),
        )
    assertEquals(emptyList<Uri>(), parseDebateImageShare(context, tooMany)?.uris)
  }

  private fun imageIntent(action: String) = Intent(action).setType("image/jpeg")
}
