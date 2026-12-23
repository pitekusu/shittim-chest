package dev.pitekusu.shittim.records

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.pitekusu.shittim.records.ui.participantVisualSlot
import java.math.BigDecimal
import java.math.MathContext
import java.math.RoundingMode
import java.text.NumberFormat
import java.util.Locale

// Shared paper, ink and rules for Insights and About, including the separately hosted app bar.
@Composable
internal fun insightsColors() =
  MaterialTheme.colorScheme.let { base ->
    remember(base) {
      val dark = base.background.luminance() < 0.5f
      val paper = if (dark) Color(0xFF11243C) else Color(0xFFF7F8F3)
      val ink = if (dark) Color(0xFFF2F3EC) else Color(0xFF172944)
      val avatar = if (dark) Color(0xFF26394F) else Color(0xFFE0E5E8)
      base.copy(
        background = paper,
        surface = paper,
        onBackground = ink,
        onSurface = ink,
        onSurfaceVariant = if (dark) Color(0xFFC4D0DC) else Color(0xFF485B70),
        primary = if (dark) Color(0xFFF6D678) else Color(0xFF805611),
        onPrimary = paper,
        primaryContainer = avatar,
        secondaryContainer = avatar,
        tertiaryContainer = avatar,
        outline = if (dark) Color(0xFF94A4B3) else Color(0xFF7F8C98),
        outlineVariant = if (dark) Color(0xFF384B60) else Color(0xFFC7D0D5),
      )
    }
  }

@Composable
internal fun personaInk(slot: String?): Color {
  val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
  return when (slot) {
    "participant-a" -> if (dark) Color(0xFF48B5CF) else Color(0xFF147F97)
    "participant-b" -> if (dark) Color(0xFFE788AC) else Color(0xFFC24D7E)
    "participant-c" -> if (dark) Color(0xFFAA97E9) else Color(0xFF7760BE)
    else -> MaterialTheme.colorScheme.outline
  }
}

@Composable
internal fun InsightsMark() {
  Row(Modifier.padding(horizontal = 4.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
    INSIGHTS_PARTICIPANTS.forEach {
      Spacer(Modifier.rotate(21f).width(4.dp).height(12.dp).background(personaInk(it)))
    }
  }
}

@Composable
internal fun InsightsTabs(
  labels: List<String>,
  selected: Int,
  tag: (Int) -> String,
  choose: (Int) -> Unit,
  modifier: Modifier = Modifier,
  primary: Boolean = false,
) {
  val colors = MaterialTheme.colorScheme
  val textSize =
    when {
      primary -> 16.sp
      LocalDensity.current.fontScale >= 1.5f -> 12.sp
      else -> 14.sp
    }
  Row(modifier.height(IntrinsicSize.Min).selectableGroup()) {
    labels.forEachIndexed { index, label ->
      val active = index == selected
      Box(
        Modifier.weight(1f)
          .heightIn(min = 48.dp)
          .fillMaxHeight()
          .selectable(active, role = Role.Tab, onClick = { choose(index) })
          .testTag(tag(index)),
        contentAlignment = Alignment.Center,
      ) {
        Text(
          label,
          Modifier.padding(vertical = 10.dp),
          textAlign = TextAlign.Center,
          fontSize = textSize,
          fontWeight = FontWeight.Bold,
          color = if (active) colors.onSurface else colors.onSurfaceVariant,
        )
        HorizontalDivider(
          Modifier.align(Alignment.BottomCenter),
          thickness = if (active) 3.dp else Dp.Hairline,
          color = if (active) colors.primary else colors.outline,
        )
      }
    }
  }
}

@Composable
internal fun InsightsPortrait(
  name: String,
  slot: String?,
  size: Dp,
  modifier: Modifier = Modifier,
) {
  val drawable =
    when (participantVisualSlot(name, slot)) {
      "participant-a" -> R.drawable.participant_a
      "participant-b" -> R.drawable.participant_b
      "participant-c" -> R.drawable.participant_c_cutout
      else -> null
    }
  if (drawable != null) Image(painterResource(drawable), null, modifier.size(size))
  else Icon(painterResource(R.drawable.ic_person), null, modifier.size(size))
}

// Halftone behind the cutout, fading at the edge facing the text.
internal fun Modifier.portraitDots(ink: Color) = drawBehind {
  val step = 6.dp.toPx()
  for (x in 0 until (size.width / step).toInt()) {
    for (y in 0 until (size.height / step).toInt()) {
      val center = Offset(size.width - step * (x + 0.5f), size.height - step * (y + 0.5f))
      val fade =
        (center.x / size.width * 0.75f + center.y / size.height * 0.45f - 0.24f).coerceIn(0f, 1f)
      drawCircle(ink.copy(alpha = 0.7f * fade), 0.95.dp.toPx(), center)
    }
  }
}

@Composable
internal fun InsightsRank(rank: Int, modifier: Modifier = Modifier) {
  Text(
    stringResource(R.string.insights_rank, rank),
    modifier,
    style = MaterialTheme.typography.labelMedium,
    fontWeight = if (rank == 1) FontWeight.Bold else FontWeight.Normal,
    color =
      if (rank == 1) MaterialTheme.colorScheme.primary
      else MaterialTheme.colorScheme.onSurfaceVariant,
  )
}

@Composable
internal fun insightsNumberStyle(leader: Boolean) =
  MaterialTheme.typography.titleLarge.copy(
    fontFamily = if (leader) FontFamily.Serif else MaterialTheme.typography.titleLarge.fontFamily,
    fontStyle = if (leader) FontStyle.Italic else FontStyle.Normal,
    fontWeight = FontWeight.Bold,
    fontSize = if (leader) 26.sp else 22.sp,
    lineHeight = 32.sp,
    letterSpacing = (-0.6).sp,
    color = if (leader) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
  )

@Composable
internal fun InsightsBar(amounts: List<BigDecimal>, colors: List<Color>, height: Dp) {
  val sum = amounts.sumOf { it }
  Row(Modifier.fillMaxWidth().height(height), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
    amounts.forEachIndexed { index, amount ->
      val share = amount.shareOf(sum).toFloat()
      if (share > 0f) Spacer(Modifier.weight(share).height(height).background(colors[index]))
    }
  }
}

internal fun BigDecimal.shareOf(total: BigDecimal): Double =
  if (total.signum() > 0) divide(total, MathContext.DECIMAL64).toDouble() else 0.0

@Composable
internal fun insightsPercent(share: Double, minimum: Double = 0.005): String =
  if (share > 0 && share < minimum) stringResource(R.string.insights_below_one)
  else
    NumberFormat.getPercentInstance(Locale.JAPAN)
      .apply { roundingMode = RoundingMode.HALF_UP }
      .format(share)
