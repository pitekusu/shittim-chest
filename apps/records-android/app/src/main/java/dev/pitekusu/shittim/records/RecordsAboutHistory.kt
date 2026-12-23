package dev.pitekusu.shittim.records

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.YearMonth

@Composable
internal fun AboutLatest(history: List<AboutUpdate>, wide: Boolean) {
  AboutSection(R.string.about_latest, R.string.about_time)
  history.take(if (wide) 2 else 1).forEach { UpdateRow(it, wide) }
}

@Composable
internal fun AboutHistory(history: List<AboutUpdate>, wide: Boolean) {
  val months = remember(history) { history.map { it.month }.distinct() }
  var month by rememberSaveable { mutableStateOf<String?>(null) }
  var expanded by remember { mutableStateOf(false) }
  val entries = remember(history, month) { history.filter { month == null || it.month == month } }
  Column {
    val enlarged = LocalDensity.current.fontScale >= 1.3f
    FlowRow(
      Modifier.fillMaxWidth().padding(top = 8.dp),
      itemVerticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.SpaceBetween,
    ) {
      Text(
        stringResource(if (enlarged) R.string.about_history else R.string.about_version_history),
        Modifier.semantics { heading() },
        fontWeight = FontWeight.Bold,
        fontSize = 19.sp,
        letterSpacing = (-0.5).sp,
        lineHeight = 25.sp,
      )
      Box {
        TextButton(onClick = { expanded = true }, modifier = Modifier.testTag("about-month")) {
          Text(monthLabel(month))
          Icon(painterResource(R.drawable.ic_expand_more), null, Modifier.size(19.dp))
        }
        DropdownMenu(expanded, { expanded = false }) {
          (listOf(null) + months).forEach { value ->
            DropdownMenuItem(
              text = { Text(monthLabel(value)) },
              onClick = {
                month = value
                expanded = false
              },
              modifier = Modifier.testTag("about-month-$value"),
            )
          }
        }
      }
    }
    AboutNote(stringResource(R.string.about_time), Modifier.padding(bottom = 8.dp))
    HorizontalDivider(color = MaterialTheme.colorScheme.outline)
    key(month) {
      LazyColumn(Modifier.fillMaxWidth().testTag("about-updates")) {
        items(entries) { UpdateRow(it, wide) }
      }
    }
  }
}

@Composable
private fun monthLabel(month: String?): String {
  if (month == null) return stringResource(R.string.about_all_months)
  val date = YearMonth.parse(month)
  return stringResource(R.string.about_month, date.year, date.monthValue)
}

@Composable
private fun UpdateRow(update: AboutUpdate, wide: Boolean) {
  val status =
    stringResource(if (update.link == null) R.string.about_logged else R.string.about_deployed)
  Row(
    Modifier.fillMaxWidth().aboutLink(update.link).padding(vertical = 12.dp),
    horizontalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    if (wide) {
      Column(Modifier.width(166.dp)) {
        UpdateTime(update)
        AboutNote(status)
      }
    }
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
      if (!wide) {
        FlowRow(
          Modifier.fillMaxWidth(),
          itemVerticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          UpdateTime(update)
          AboutNote(status)
        }
      }
      Text(update.summary, fontSize = 14.sp, lineHeight = 23.sp, letterSpacing = 0.sp)
    }
    if (update.link != null) AboutExternalIcon()
  }
  HorizontalDivider()
}

@Composable
private fun UpdateTime(update: AboutUpdate) {
  Text(
    update.date,
    fontWeight = FontWeight.Bold,
    fontSize = 14.sp,
    lineHeight = 21.sp,
    letterSpacing = 0.sp,
  )
}
