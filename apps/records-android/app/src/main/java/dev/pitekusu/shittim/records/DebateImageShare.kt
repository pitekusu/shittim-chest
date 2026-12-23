package dev.pitekusu.shittim.records

import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Process
import androidx.core.content.IntentCompat

internal class DebateImageShare(val uris: List<Uri>) {
  override fun toString(): String = "DebateImageShare(<redacted>)"
}

internal fun parseDebateImageShare(context: Context, intent: Intent): DebateImageShare? {
  val multiple =
    when (intent.action) {
      Intent.ACTION_SEND -> false
      Intent.ACTION_SEND_MULTIPLE -> true
      else -> return null
    }
  val mime = intent.type ?: return null
  if (!mime.startsWith("image/") || mime.length == "image/".length) return null

  val uris =
    try {
      validatedShareUris(context, intent, multiple)
    } catch (_: RuntimeException) {
      emptyList()
    } // An exported Activity may receive malformed extras.
  return DebateImageShare(uris)
}

private fun validatedShareUris(context: Context, intent: Intent, multiple: Boolean): List<Uri> {
  val items =
    when {
      !intent.hasExtra(Intent.EXTRA_STREAM) -> clipImageUris(intent)
      multiple ->
        IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
          .orEmpty()
      else -> listOf(IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java))
    }
  val maxCount = if (multiple) MAX_ATTACHMENT_COUNT else 1
  if (items.size !in 1..maxCount) return emptyList()

  return items.map { uri ->
    if (
      uri == null ||
        uri.scheme != ContentResolver.SCHEME_CONTENT ||
        uri.encodedAuthority.isNullOrEmpty()
    )
      return emptyList()
    // Check the system grant. Intent flags are supplied by the sender.
    if (
      context.checkUriPermission(
        uri,
        Process.myPid(),
        Process.myUid(),
        Intent.FLAG_GRANT_READ_URI_PERMISSION,
      ) != PackageManager.PERMISSION_GRANTED
    )
      return emptyList()
    uri
  }
}

private fun clipImageUris(intent: Intent): List<Uri?> {
  val clip = intent.clipData ?: return emptyList()
  if (clip.itemCount !in 1..MAX_ATTACHMENT_COUNT) return emptyList()
  return List(clip.itemCount) { clip.getItemAt(it).uri }
}
