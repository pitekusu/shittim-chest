package dev.pitekusu.shittim.records

import android.content.res.AssetManager
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

private val tokyo = ZoneId.of("Asia/Tokyo")
private val day = DateTimeFormatter.ofPattern("uuuu/MM/dd", Locale.JAPAN).withZone(tokyo)
private val minute = DateTimeFormatter.ofPattern("uuuu/MM/dd  HH:mm", Locale.JAPAN).withZone(tokyo)
private const val repository = "https://github.com/pitekusu/shittim-chest"

@Serializable
internal data class AboutVersion(
  val name: String,
  val version: String,
  val updatedAt: String?,
  val purpose: String = "",
) {
  val date: String?
    get() = updatedAt?.let { day.format(Instant.parse(it)) }
}

@Serializable
internal data class AboutUpdate(
  val updatedAt: String,
  val summary: String,
  val runId: String? = null,
) {
  // The shared changelog uses ISO timestamps in Japan time.
  val month: String
    get() = updatedAt.take(7)

  val date: String
    get() = minute.format(OffsetDateTime.parse(updatedAt))

  val link: String?
    get() = runId?.let { "$repository/actions/runs/$it" }
}

@Serializable
internal data class RecordsAboutData(
  val models: List<AboutVersion>,
  val technologies: List<AboutVersion>,
  val sourceSha: String?,
  val buildRunId: String?,
  val history: List<AboutUpdate>,
) {
  val repositoryUrl: String
    get() = repository

  val sourceUrl: String
    get() = sourceSha?.let { "$repository/commit/$it" } ?: "$repository/tree/main"

  val buildUrl: String
    get() =
      buildRunId?.let { "$repository/actions/runs/$it" }
        ?: "$repository/actions/workflows/android-release.yml"
}

internal fun readRecordsAbout(assets: AssetManager): RecordsAboutData =
  assets.open("records-about.json").bufferedReader().use { Json.decodeFromString(it.readText()) }
