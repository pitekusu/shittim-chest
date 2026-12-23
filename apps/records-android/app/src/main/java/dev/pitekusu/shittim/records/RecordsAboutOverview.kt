package dev.pitekusu.shittim.records

import android.widget.Toast
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun AboutSection(title: Int, note: Int) {
  val titleStyle =
    MaterialTheme.typography.titleLarge.copy(
      fontWeight = FontWeight.Bold,
      fontSize = 20.sp,
      lineHeight = 26.sp,
      letterSpacing = (-0.5).sp,
    )
  FlowRow(
    Modifier.fillMaxWidth().padding(top = 22.dp, bottom = 8.dp),
    itemVerticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.SpaceBetween,
    maxItemsInEachRow = if (LocalDensity.current.fontScale >= 1.3f) 1 else 2,
  ) {
    Text(stringResource(title), Modifier.semantics { heading() }, style = titleStyle)
    AboutNote(stringResource(note))
  }
  HorizontalDivider(color = MaterialTheme.colorScheme.outline)
}

@Composable
internal fun AboutNote(text: String, modifier: Modifier = Modifier) {
  Text(
    text,
    modifier,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
    fontSize = 12.sp,
    lineHeight = 17.sp,
    letterSpacing = 0.sp,
  )
}

@Composable
internal fun AboutModels(models: List<AboutVersion>, width: Dp, wide: Boolean) {
  AboutSection(R.string.about_models, R.string.about_adopted)
  val size = (width.value / 12.7f).coerceIn(21f, 28f)
  models.forEach { model ->
    FlowRow(
      Modifier.fillMaxWidth().padding(top = if (wide) 9.dp else 14.dp),
      itemVerticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.SpaceBetween,
      maxItemsInEachRow = if (LocalDensity.current.fontScale >= 1.5f) 1 else 2,
    ) {
      Text(
        model.name,
        fontWeight = FontWeight.Bold,
        fontSize = 14.sp,
        lineHeight = 19.sp,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      AboutNote(model.date ?: stringResource(R.string.about_unknown))
    }
    Text(
      model.version,
      Modifier.padding(top = 4.dp, bottom = if (wide) 9.dp else 13.dp),
      fontWeight = FontWeight.Bold,
      letterSpacing = (-0.6).sp,
      fontSize = size.sp,
      lineHeight = (size + 7).sp,
    )
    HorizontalDivider()
  }
}

@Composable
internal fun ColumnScope.AboutTechnologies(
  technologies: List<AboutVersion>,
  wide: Boolean,
  stacked: Boolean,
) {
  AboutSection(R.string.about_technologies, R.string.about_adopted)
  technologies.forEach { technology ->
    val row = if (wide) Modifier.weight(1f) else Modifier
    val inset = row.fillMaxWidth().padding(vertical = if (wide) 4.dp else 7.dp)
    if (stacked) {
      Column(inset) {
        TechnologyName(technology)
        FlowRow(
          Modifier.fillMaxWidth().padding(top = 4.dp),
          horizontalArrangement = Arrangement.SpaceBetween,
          maxItemsInEachRow = if (LocalDensity.current.fontScale >= 1.5f) 1 else 2,
        ) {
          TechnologyVersion(technology)
        }
      }
    } else {
      Row(
        inset,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Column(Modifier.weight(1f)) { TechnologyName(technology) }
        Column(horizontalAlignment = Alignment.End) { TechnologyVersion(technology) }
      }
    }
    HorizontalDivider()
  }
}

@Composable
private fun TechnologyName(technology: AboutVersion) {
  Text(
    technology.name,
    fontWeight = FontWeight.Bold,
    fontSize = 16.sp,
    lineHeight = 21.sp,
    letterSpacing = 0.sp,
  )
  AboutNote(technology.purpose)
}

@Composable
private fun TechnologyVersion(technology: AboutVersion) {
  Text(
    technology.version,
    fontFamily = FontFamily.Monospace,
    fontSize = 14.sp,
    lineHeight = 21.sp,
    letterSpacing = 0.sp,
    fontWeight = FontWeight.Bold,
  )
  AboutNote(technology.date ?: stringResource(R.string.about_unknown))
}

@Composable
internal fun Modifier.aboutLink(url: String?): Modifier {
  if (url == null) return this
  val context = LocalContext.current
  return clickable(role = Role.Button, onClickLabel = stringResource(R.string.about_open_browser)) {
    if (!launchRecordsBrowserPage(context, url)) {
      Toast.makeText(context, R.string.menu_browser_unavailable, Toast.LENGTH_SHORT).show()
    }
  }
}

@Composable
internal fun AboutExternalIcon() {
  Icon(
    painterResource(R.drawable.ic_open_web),
    null,
    Modifier.size(17.dp),
    tint = MaterialTheme.colorScheme.onSurfaceVariant,
  )
}

@Composable
internal fun AboutSources(data: RecordsAboutData, wide: Boolean) {
  AboutSection(R.string.about_source_build, R.string.about_open_browser)
  Row(
    Modifier.fillMaxWidth()
      .aboutLink(data.repositoryUrl)
      .padding(vertical = if (wide) 9.dp else 12.dp),
    horizontalArrangement = Arrangement.spacedBy(10.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Icon(painterResource(R.drawable.about_github), null, Modifier.size(32.dp))
    Column(Modifier.weight(1f)) {
      AboutNote(stringResource(R.string.about_repository))
      Text(
        stringResource(R.string.about_repository_name),
        fontWeight = FontWeight.Bold,
        fontSize = 17.sp,
        lineHeight = 23.sp,
        letterSpacing = 0.sp,
      )
    }
    AboutExternalIcon()
  }
  HorizontalDivider()
  SourceRow(R.string.about_version, BuildConfig.VERSION_NAME, compact = wide)
  SourceRow(R.string.about_source, data.sourceSha?.take(8) ?: "main", data.sourceUrl)
  SourceRow(
    R.string.about_build,
    data.buildRunId?.let { "#$it" } ?: stringResource(R.string.about_release),
    data.buildUrl,
  )
  if (!wide) AboutNote(stringResource(R.string.about_snapshot), Modifier.padding(top = 12.dp))
}

@Composable
private fun SourceRow(label: Int, value: String, url: String? = null, compact: Boolean = false) {
  val row =
    Modifier.fillMaxWidth()
      .aboutLink(url)
      .heightIn(min = if (compact) 36.dp else 48.dp)
      .padding(vertical = 8.dp)
  if (LocalDensity.current.fontScale >= 1.3f) {
    Column(row) {
      Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(
          stringResource(label),
          Modifier.weight(1f),
          fontSize = 14.sp,
          fontWeight = FontWeight.Bold,
        )
        if (url != null) AboutExternalIcon()
      }
      SourceValue(value)
    }
  } else {
    Row(
      row,
      horizontalArrangement = Arrangement.spacedBy(10.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text(
        stringResource(label),
        Modifier.weight(1f),
        fontSize = 14.sp,
        fontWeight = FontWeight.Bold,
      )
      SourceValue(value)
      if (url != null) AboutExternalIcon()
    }
  }
  HorizontalDivider()
}

@Composable
private fun SourceValue(value: String) {
  Text(
    value,
    fontFamily = FontFamily.Monospace,
    fontSize = 13.sp,
    lineHeight = 19.sp,
    letterSpacing = 0.sp,
  )
}
