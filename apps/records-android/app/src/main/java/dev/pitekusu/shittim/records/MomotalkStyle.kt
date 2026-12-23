package dev.pitekusu.shittim.records

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import dev.pitekusu.shittim.records.ui.ShittimParticipantAvatar

/** Room, paper and speaker inks are paired so the names remain readable against the sky. */
internal class MomotalkColors(val dark: Boolean) {
  val masthead = if (dark) Color(0xFF9B3153) else Color(0xFFC9325D)
  val paper = if (dark) Color(0xFF10273B) else Color.White
  val bar = if (dark) Color(0xFF182F47) else Color(0xFF233F5D)
  val sky = if (dark) Color(0xFF0D2134) else Color(0xFFD5F0FC)
  val bubble = if (dark) Color(0xFF23445D) else Color.White
  val selected = if (dark) Color(0xFF19455C) else Color(0xFFE0F6FF)
  val rule = if (dark) Color(0xFF264359) else Color(0xFFDFEBF2)
  val accent = if (dark) Color(0xFF7BDEFC) else Color(0xFF007DA4)

  fun speaker(slot: String) =
    when (slot) {
      "participant-a" -> if (dark) Color(0xFF74E1FF) else Color(0xFF006281)
      "participant-b" -> if (dark) Color(0xFFFF96B8) else Color(0xFFAE154F)
      else -> if (dark) Color(0xFFCCBAFF) else Color(0xFF62429C)
    }
}

@Composable
internal fun momotalkColors(): MomotalkColors {
  val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
  return remember(dark) { MomotalkColors(dark) }
}

@Composable
internal fun MomotalkAvatar(slot: String, size: Dp, modifier: Modifier = Modifier) {
  val colors = MaterialTheme.colorScheme
  val backdrop =
    when (slot) {
      "participant-a" -> colors.primaryContainer
      "participant-b" -> colors.secondaryContainer
      else -> colors.tertiaryContainer
    }
  ShittimParticipantAvatar(
    "",
    slot,
    size,
    modifier = modifier,
    background = backdrop,
    ring = if (momotalkColors().dark) colors.outlineVariant else Color.White,
  )
}

/** The skyline belongs to the cover only. Keep the transcript background still and quiet. */
@Composable
internal fun MomotalkCover() {
  val dark = momotalkColors().dark
  Box(
    Modifier.fillMaxWidth().height(142.dp).clipToBounds(),
    contentAlignment = Alignment.BottomCenter,
  ) {
    Canvas(Modifier.fillMaxSize()) { drawBay(dark) }
    CoverPortraits(74.dp, Modifier.padding(bottom = 15.dp))
  }
}

@Composable
internal fun MomotalkWelcome(modifier: Modifier) {
  val dark = momotalkColors().dark
  BoxWithConstraints(modifier.fillMaxSize().clipToBounds(), contentAlignment = Alignment.Center) {
    val roomy = maxHeight >= 420.dp
    val face = minOf(maxWidth * .18f, maxHeight * .19f, 148.dp)
    if (roomy) Canvas(Modifier.fillMaxSize()) { drawBay(dark, expanded = true) }
    Column(
      Modifier.offset(y = if (roomy) -maxHeight * .06f else 0.dp),
      horizontalAlignment = Alignment.CenterHorizontally,
    ) {
      if (face > 40.dp) CoverPortraits(face, Modifier.padding(bottom = 20.dp))
      Text(
        stringResource(R.string.momotalk_rooms_description),
        style = MaterialTheme.typography.titleLarge,
        fontWeight = FontWeight.Bold,
        textAlign = TextAlign.Center,
      )
      Text(
        stringResource(R.string.momotalk_publish_schedule),
        Modifier.padding(top = 6.dp),
        style = MaterialTheme.typography.bodyMedium,
      )
    }
  }
}

@Composable
private fun CoverPortraits(face: Dp, modifier: Modifier) {
  Row(
    modifier,
    horizontalArrangement = Arrangement.spacedBy(-face * .09f),
    verticalAlignment = Alignment.Bottom,
  ) {
    MomotalkAvatar("participant-c", face)
    MomotalkAvatar("participant-a", face * 1.17f, Modifier.zIndex(1f))
    MomotalkAvatar("participant-b", face)
  }
}

// Coordinates share a 360 × 142 design grid. The skyline repeats at the edges on wider displays.
private fun DrawScope.drawBay(dark: Boolean, expanded: Boolean = false) {
  val unit = if (expanded) minOf(size.height / 320f, size.width / 360f) else size.height / 142f
  val width = size.width / unit
  val extraSky = size.height / unit - 142f
  val white = Color.White
  // The tablet welcome pane puts the weekly schedule over the sky. Keep dusk dark behind it.
  val sky =
    when {
      !dark -> listOf(Color(0xFF47BCF0), Color(0xFFA4E4FC), Color(0xFFF3FDFF))
      expanded -> listOf(Color(0xFF123359), Color(0xFF315F82), Color(0xFF675880))
      else -> listOf(Color(0xFF123359), Color(0xFF36698D), Color(0xFF9385AA))
    }
  drawRect(Brush.verticalGradient(sky, endY = size.height * .74f))
  withTransform({ scale(unit, unit, Offset.Zero) }) {
    fun rect(color: Color, x: Float, y: Float, w: Float, h: Float) =
      drawRect(color, Offset(x, y), Size(w, h))
    val haze = white.copy(alpha = if (dark) .09f else .46f)
    val coast = if (dark) Color(0xFF264767) else Color(0xFF72C1E1)
    val rail = if (dark) Color(0xFF132C49) else Color(0xFF3685A8)
    val horizon = 102f + extraSky
    for (i in 0..(width / 170).toInt()) {
      val x = i * 170f - 8f
      val y = extraSky + if (i % 2 == 0) 54f else 69f
      drawPath(
        Path().apply {
          moveTo(x, y)
          relativeQuadraticTo(5f, -12f, 17f, -10f)
          relativeCubicTo(7f, -16f, 30f, -17f, 36f, 0f)
          relativeQuadraticTo(9f, -2f, 15f, 5f)
          relativeQuadraticTo(28f, 0f, 41f, 5f)
          close()
        },
        haze,
      )
    }
    val heights = intArrayOf(26, 45, 36, 19, 31, 22, 20, 29, 50, 35, 13, 27, 35, 42)
    for (i in 0..(width / 17).toInt()) {
      val x = 17f * i
      val h = heights[i % heights.size].toFloat()
      rect(coast.copy(alpha = .45f), x, horizon - h - 9, 15f, h + 9)
      if (h > 38) rect(coast, x + 7, horizon - h - 17, 1f, 17f)
      rect(coast, x + 4, horizon - h, 18f, h)
      for (floor in 1 until (h / 5).toInt()) {
        val windows = if (dark && (floor + i) % 3 == 0) Color(0xFFFFD9A2) else haze
        rect(windows, x + 7, horizon - 5 * floor, 3f, 1.5f)
        rect(windows, x + 12, horizon - 5 * floor, 5f, 1.5f)
      }
    }
    rect(rail, 0f, horizon - 2, width, 2f)
    rect(if (dark) Color(0xFF24517A) else Color(0xFF91DDF5), 0f, horizon, width, 40f)
    for (i in 0..(width / 20).toInt()) {
      rect(haze, 20f * i, horizon + 3 + i % 3, 13f, 1.5f)
      rect(haze, 20f * i - 6, horizon + 9 + i % 2, 7f, 1f)
    }
    for (i in 0..(width / 9).toInt()) rect(rail.copy(alpha = .72f), i * 9f, horizon + 15, 1.3f, 25f)
    rect(rail, 0f, horizon + 14, width, 3f)
    rect(white.copy(alpha = .65f), 0f, horizon + 13, width, 1f)

    drawContext.transform.translate(0f, extraSky * .27f)
    val planeX = width * .83f
    drawPath(
      Path().apply {
        moveTo(-8f, 63f)
        cubicTo(planeX * .35f, -52f, planeX - 54f, 81f, planeX - 42f, 25f)
        relativeCubicTo(3f, -15f, -25f, -9f, -17f, 3f)
        relativeQuadraticTo(17f, 22f, 62f, -3f)
      },
      white.copy(alpha = .94f),
      style =
        Stroke(
          1.35f,
          cap = StrokeCap.Round,
          pathEffect = PathEffect.dashPathEffect(floatArrayOf(2f, 4f)),
        ),
    )
    withTransform({ translate(planeX, 10f) }) {
      drawPath(
        Path().apply {
          moveTo(0f, 14f)
          lineTo(35f, 0f)
          lineTo(15f, 26f)
          close()
        },
        Color(0xFF8AA5D8),
      )
      drawPath(
        Path().apply {
          moveTo(0f, 14f)
          lineTo(35f, 0f)
          lineTo(12f, 17f)
          close()
          moveTo(16f, 19f)
          lineTo(35f, 0f)
          lineTo(28f, 24f)
          close()
        },
        white,
      )
      drawPath(
        Path().apply {
          moveTo(15f, 26f)
          lineTo(16f, 19f)
          lineTo(21f, 21f)
          close()
        },
        Color(0xFFFF739B),
      )
    }
    for ((x, y) in
      listOf(Offset(.13f, 69f), Offset(.35f, 31f), Offset(.92f, 81f), Offset(.67f, 53f))) {
      drawPath(
        Path().apply {
          moveTo(width * x - 4, y)
          relativeQuadraticTo(4f, 0f, 4f, -6f)
          relativeQuadraticTo(0f, 6f, 4f, 6f)
          relativeQuadraticTo(-4f, 0f, -4f, 6f)
          relativeQuadraticTo(0f, -6f, -4f, -6f)
        },
        white,
      )
    }
  }
}
