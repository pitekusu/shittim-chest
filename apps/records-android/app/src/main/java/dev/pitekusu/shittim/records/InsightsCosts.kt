package dev.pitekusu.shittim.records

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

// The API also accepts "today". Keep the same three reading periods as Records Web.
private val periods = listOf(InsightsPeriod.Week, InsightsPeriod.Month, InsightsPeriod.All)

internal fun LazyListScope.costsContent(state: InsightsUiState, wide: Boolean, onEvent: (InsightsEvent) -> Unit) {
  val resource = state.costs[state.period] ?: InsightsResource()
  val costs = resource.data
  item(key = "cost-period") {
    Column {
      costs?.updatedAt?.let { InsightsTime(it, cost = true) }
      InsightsTabs(listOf(stringResource(R.string.insights_week), stringResource(R.string.insights_month),
        stringResource(R.string.insights_all)), periods.indexOf(state.period),
        tag = { "insights-period-${periods[it].name}" }, choose = { onEvent(InsightsEvent.Period(periods[it])) },
        modifier = Modifier.fillMaxWidth().padding(top = 8.dp))
      InsightsStatus(resource, state.online, onEvent)
    }
  }
  if (costs == null) return
  if (costs.status == "unavailable") {
    item(key = "cost-unavailable") { InsightsNote(R.string.insights_cost_unavailable) }
    return
  }
  if (wide) item(key = "cost-columns") {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(36.dp)) {
      CostSummary(costs, Modifier.weight(1f))
      CostBreakdown(costs, Modifier.weight(1f))
    }
  } else {
    item(key = "cost-summary") { CostSummary(costs) }
    item(key = "cost-breakdown") { CostBreakdown(costs) }
  }
  item(key = "cost-notes") {
    Column(Modifier.padding(top = 20.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
      HorizontalDivider(thickness = Dp.Hairline, color = MaterialTheme.colorScheme.outline)
      val style = MaterialTheme.typography.bodySmall.copy(color = MaterialTheme.colorScheme.onSurfaceVariant)
      costs.openaiNextSubscriptionCredit?.let { next ->
        Text(stringResource(R.string.insights_cost_openai_next_subscription_credit,
          formatInsightsDate(next.date), next.amountUsd), style = style)
      }
      Text(stringResource(R.string.insights_cost_note_title), Modifier.semantics { heading() },
        style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
      Text(stringResource(R.string.insights_cost_note), style = style)
      Text(stringResource(R.string.insights_cost_conversion), style = style)
      costs.conversion.updatedAt?.let { date ->
        Text(stringResource(R.string.insights_cost_conversion_at, formatInsightsDate(date)), style = style)
      }
    }
  }
}

@Composable
private fun CostSummary(costs: InsightsCosts, modifier: Modifier = Modifier) {
  val colors = MaterialTheme.colorScheme
  Column(modifier.fillMaxWidth().padding(top = 24.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
    FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
      Row(Modifier.align(Alignment.CenterVertically), horizontalArrangement = Arrangement.spacedBy(9.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.insights_cost_total), Modifier.semantics { heading() }, fontWeight = FontWeight.Bold)
        if (costs.status == "partial") {
          Spacer(Modifier.size(6.dp).background(colors.primary, CircleShape))
          Text(stringResource(R.string.insights_cost_partial), style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.Bold, color = colors.primary)
        }
      }
      Text(stringResource(R.string.insights_yen, formatInsightsYen(costs.total)), Modifier.testTag("insights-cost-total"),
        fontSize = 21.sp, fontWeight = FontWeight.Bold, lineHeight = 28.sp)
    }
    Text(stringResource(R.string.insights_cost_range, formatInsightsDate(costs.startDate), formatInsightsDate(costs.endDate)),
      style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
    Column(Modifier.padding(top = 16.dp)) {
      InsightsBar(costs.items().map { it.second }, costColors(), 9.dp)
    }
  }
}

private fun InsightsCosts.items() = listOf(R.string.insights_cost_fargate to breakdown.fargate,
    R.string.insights_cost_lambda to breakdown.lambda, R.string.insights_cost_openai to breakdown.openai,
    R.string.insights_cost_other to breakdown.otherAws)

@Composable
private fun costColors() = if (MaterialTheme.colorScheme.background.luminance() < 0.5f)
    listOf(Color(0xFF62C6D0), Color(0xFF82AADE), Color(0xFFE788AC), Color(0xFFAB99DC))
  else listOf(Color(0xFF147F97), Color(0xFF3D71B6), Color(0xFFC24D7E), Color(0xFF7760BE))

@Composable
private fun CostBreakdown(costs: InsightsCosts, modifier: Modifier = Modifier) {
  val amounts = costs.items()
  val palette = costColors()
  val credit = costs.openaiSubscriptionCredit?.takeIf { it.signum() > 0 }
  val muted = MaterialTheme.colorScheme.onSurfaceVariant
  Column(modifier.fillMaxWidth().padding(top = 24.dp)) {
    Text(stringResource(R.string.insights_cost_breakdown), Modifier.semantics { heading() },
      style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
    amounts.forEachIndexed { index, (title, amount) ->
      if (index > 0) HorizontalDivider(thickness = Dp.Hairline)
      val separate = LocalDensity.current.fontScale >= 1.3f || amount.precision() - amount.scale() > 7
      val yen = stringResource(R.string.insights_yen, formatInsightsYen(amount))
      Column(Modifier.fillMaxWidth().padding(vertical = 14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp)) {
          Spacer(Modifier.size(10.dp).background(palette[index]))
          Text(stringResource(title), Modifier.weight(1f), style = MaterialTheme.typography.bodyLarge)
          Text(insightsPercent(amount.shareOf(costs.total), minimum = 0.01), style = MaterialTheme.typography.bodyMedium, color = muted)
          if (!separate) Text(yen, Modifier.width(98.dp), style = MaterialTheme.typography.bodyLarge, textAlign = TextAlign.End)
        }
        if (separate) Text(yen, Modifier.align(Alignment.End), style = MaterialTheme.typography.bodyLarge)
        if (title == R.string.insights_cost_openai && credit != null) {
          Text(stringResource(R.string.insights_cost_openai_subscription_credit, formatInsightsYen(credit)),
            Modifier.padding(start = 20.dp), style = MaterialTheme.typography.bodySmall, color = muted)
        }
      }
    }
  }
}
