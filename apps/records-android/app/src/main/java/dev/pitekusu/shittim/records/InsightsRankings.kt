package dev.pitekusu.shittim.records

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.pitekusu.shittim.records.ui.participantVisualSlot
import java.math.BigDecimal
import java.text.NumberFormat
import java.util.Locale

internal fun LazyListScope.rankingsContent(
  state: InsightsUiState,
  wide: Boolean,
  onEvent: (InsightsEvent) -> Unit,
) {
  val rankings = state.rankings.data
  item(key = "rankings-status") {
    Column {
      rankings?.let { InsightsTime(it.generatedAt) }
      InsightsStatus(state.rankings, state.online, onEvent)
    }
  }
  if (rankings == null) return
  if (rankings.wins.isEmpty() && rankings.requests.isEmpty()) {
    item(key = "empty") { EmptyInsights() }
  } else if (wide) {
    item(key = "rankings-columns") {
      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(32.dp)) {
        CountRanking(rankings.wins, wins = true, Modifier.weight(1f))
        CountRanking(rankings.requests, wins = false, Modifier.weight(1f))
      }
    }
  } else {
    item(key = "wins") { CountRanking(rankings.wins, wins = true) }
    item(key = "requests") {
      CountRanking(rankings.requests, wins = false, Modifier.padding(top = 12.dp))
    }
  }
  item(key = "schedule") { InsightsNote(R.string.insights_scheduled) }
}

private fun countText(value: Number): String =
  NumberFormat.getIntegerInstance(Locale.JAPAN).format(value)

@Composable
private fun CountRanking(
  entries: List<InsightsCountEntry>,
  wins: Boolean,
  modifier: Modifier = Modifier,
) {
  val total = entries.sumOf { it.count.toBigDecimal() }
  val colors = MaterialTheme.colorScheme
  val leader = if (wins) entries.singleOrNull { it.rank == 1 && it.count > 0 } else null
  Column(modifier.fillMaxWidth()) {
    FlowRow(
      Modifier.fillMaxWidth().padding(top = 20.dp, bottom = 10.dp),
      horizontalArrangement = Arrangement.SpaceBetween,
    ) {
      Text(
        stringResource(if (wins) R.string.insights_wins else R.string.insights_requests),
        Modifier.semantics { heading() },
        fontWeight = FontWeight.Bold,
        fontSize = 22.sp,
        lineHeight = 30.sp,
        letterSpacing = (-0.6).sp,
      )
      Text(
        stringResource(
          if (wins) R.string.insights_wins_total else R.string.insights_requests_total,
          countText(total),
        ),
        Modifier.align(Alignment.Bottom),
        style = MaterialTheme.typography.bodySmall,
        color = colors.onSurfaceVariant,
      )
    }
    HorizontalDivider(color = colors.outline, thickness = Dp.Hairline)
    if (entries.isEmpty()) {
      EmptyInsights()
      return@Column
    }
    if (leader != null) {
      Winner(leader, total)
      InsightsBar(
        entries.map { it.count.toBigDecimal() },
        entries.map { personaInk(participantVisualSlot(it.displayName, null)) },
        6.dp,
      )
      val second = entries.getOrNull(1)
      if (second != null) {
        val gap = countText(leader.count - second.count)
        val headline =
          if (entries.count { it.rank == 2 } == 1)
            stringResource(R.string.insights_gap_named, second.displayName, gap)
          else stringResource(R.string.insights_gap, gap)
        Text(
          headline,
          Modifier.padding(vertical = 14.dp),
          style = MaterialTheme.typography.titleLarge,
          fontSize = 19.sp,
          fontWeight = FontWeight.Bold,
        )
      }
    } else if (wins && entries.count { it.rank == 1 } > 1) {
      Text(
        stringResource(R.string.insights_tied),
        Modifier.padding(vertical = 12.dp),
        style = MaterialTheme.typography.titleMedium,
        fontWeight = FontWeight.Bold,
      )
    }
    val stacked = LocalDensity.current.fontScale >= 1.3f || entries.any { it.count >= 100000 }
    if (!wins && !stacked) RequestHeading()
    entries.forEach { entry ->
      if (entry == leader) return@forEach
      HorizontalDivider(thickness = Dp.Hairline)
      CountRow(entry, wins, entry.count.toBigDecimal().shareOf(total), stacked)
    }
    InsightsNote(if (wins) R.string.insights_wins_share else R.string.insights_requests_share)
  }
}

@Composable
private fun Winner(entry: InsightsCountEntry, total: BigDecimal) {
  val colors = MaterialTheme.colorScheme
  val ink = personaInk(participantVisualSlot(entry.displayName, null))
  BoxWithConstraints(
    Modifier.fillMaxWidth().padding(top = 16.dp),
    contentAlignment = Alignment.BottomEnd,
  ) {
    val compact = LocalDensity.current.fontScale >= 1.3f || entry.count > 9999
    val numberSize =
      when {
        compact -> 34
        entry.count > 999 -> 48
        maxWidth < 330.dp -> 58
        else -> 68
      }
    val size = minOf(maxWidth * (if (compact) 0.32f else 0.47f), 208.dp)
    Box(
      Modifier.width(size * 1.32f).height(size).portraitDots(ink),
      contentAlignment = Alignment.BottomEnd,
    ) {
      InsightsPortrait(entry.displayName, null, size)
    }
    Column(
      Modifier.fillMaxWidth().padding(end = size, bottom = 14.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      FlowRow(horizontalArrangement = Arrangement.spacedBy(9.dp)) {
        InsightsRank(entry.rank, Modifier.alignByBaseline())
        Text(
          entry.displayName,
          Modifier.alignByBaseline(),
          fontWeight = FontWeight.Bold,
          fontSize = 26.sp,
          lineHeight = 32.sp,
        )
      }
      FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
          countText(entry.count),
          Modifier.alignByBaseline(),
          style = insightsNumberStyle(true),
          fontSize = numberSize.sp,
          lineHeight = (numberSize + 6).sp,
          letterSpacing = (-numberSize * 0.05f).sp,
        )
        Text(
          stringResource(R.string.insights_win_unit),
          Modifier.alignByBaseline(),
          fontWeight = FontWeight.Bold,
          fontSize = 18.sp,
          color = colors.primary,
        )
      }
      Row(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Spacer(Modifier.size(9.dp).background(ink))
        Text(
          stringResource(
            R.string.insights_winner_share,
            insightsPercent(entry.count.toBigDecimal().shareOf(total)),
          ),
          style = MaterialTheme.typography.bodyMedium,
          color = colors.onSurfaceVariant,
        )
      }
    }
  }
}

@Composable
private fun RequestHeading() {
  Row(Modifier.fillMaxWidth().padding(vertical = 9.dp)) {
    val style =
      MaterialTheme.typography.bodySmall.copy(color = MaterialTheme.colorScheme.onSurfaceVariant)
    Text(stringResource(R.string.insights_rank_heading), Modifier.width(38.dp), style = style)
    Text(stringResource(R.string.insights_requester_heading), Modifier.weight(1f), style = style)
    Text(stringResource(R.string.insights_count_heading), style = style)
    Text(
      stringResource(R.string.insights_share_heading),
      Modifier.width(62.dp),
      style = style,
      textAlign = TextAlign.End,
    )
  }
}

@Composable
private fun CountRow(entry: InsightsCountEntry, wins: Boolean, share: Double, stacked: Boolean) {
  val colors = MaterialTheme.colorScheme
  val numbers: @Composable () -> Unit = {
    Row(verticalAlignment = Alignment.CenterVertically) {
      Text(
        countText(entry.count),
        Modifier.weight(1f, fill = false),
        style = insightsNumberStyle(entry.rank == 1),
        textAlign = TextAlign.End,
      )
      if (wins) {
        Text(
          stringResource(R.string.insights_win_unit),
          Modifier.padding(start = 3.dp, end = 12.dp),
          style = MaterialTheme.typography.labelSmall,
          color = colors.onSurfaceVariant,
        )
        Spacer(
          Modifier.size(8.dp)
            .background(personaInk(participantVisualSlot(entry.displayName, null))),
        )
      } else if (stacked)
        Text(
          stringResource(R.string.insights_request_unit),
          style = MaterialTheme.typography.labelSmall,
        )
      Text(
        insightsPercent(share),
        Modifier.width(if (stacked) 96.dp else 62.dp),
        textAlign = TextAlign.End,
        style = MaterialTheme.typography.bodyMedium,
        color = colors.onSurfaceVariant,
      )
    }
  }
  Column(Modifier.fillMaxWidth().padding(vertical = 9.dp)) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
      InsightsRank(entry.rank, Modifier.width(if (stacked) 64.dp else 38.dp))
      if (wins) InsightsPortrait(entry.displayName, null, 38.dp)
      else RequesterAvatar(entry.displayName, entry.avatar, size = 28.dp)
      Text(
        entry.displayName,
        Modifier.weight(1f).padding(horizontal = 8.dp),
        style = MaterialTheme.typography.titleSmall,
        fontWeight = FontWeight.Bold,
      )
      if (!stacked) numbers()
    }
    if (stacked) Box(Modifier.align(Alignment.End)) { numbers() }
  }
}
