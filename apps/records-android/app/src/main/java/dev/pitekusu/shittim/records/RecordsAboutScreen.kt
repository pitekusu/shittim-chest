package dev.pitekusu.shittim.records

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.PrimaryScrollableTabRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.produceState
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerializationException

@Composable
internal fun RecordsAboutScreen(onBack: () -> Unit) {
  val assets = LocalContext.current.assets
  val snapshot by
    produceState<Result<RecordsAboutData>?>(null, assets) {
      value =
        withContext(Dispatchers.IO) {
          try {
            Result.success(readRecordsAbout(assets))
          } catch (error: IOException) {
            Result.failure(error)
          } catch (error: SerializationException) {
            Result.failure(error)
          }
        }
    }
  MaterialTheme(colorScheme = insightsColors()) {
    Surface(Modifier.fillMaxSize().testTag("about-screen")) {
      Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        BoxWithConstraints(Modifier.widthIn(max = 1080.dp).fillMaxSize()) {
          val scale = LocalDensity.current.fontScale
          val wide = maxWidth >= 800.dp && maxHeight >= 580.dp && scale <= 1.15f
          val compact = maxHeight < 540.dp || scale >= 1.5f
          val scrollTabs = !wide && maxWidth.value < 320 * scale
          val margin = if (wide) 36.dp else 20.dp
          val contentWidth = maxWidth - margin * 2
          val gap = 40.dp
          val modelWidth = if (wide) (contentWidth - gap) * 0.47f else contentWidth
          val labels =
            if (wide) listOf(R.string.about_overview, R.string.about_history)
            else
              listOf(
                R.string.about_model_tab,
                R.string.about_technology_tab,
                R.string.about_github,
                R.string.about_history,
              )
          val scope = rememberCoroutineScope()
          val pager = key(wide) { rememberPagerState { labels.size } }
          Column(Modifier.padding(horizontal = margin)) {
            Box(Modifier.fillMaxWidth()) {
              if (wide)
                HorizontalDivider(
                  Modifier.align(Alignment.BottomCenter),
                  color = MaterialTheme.colorScheme.outline,
                )
              Column {
                AboutHeading(wide, compact, onBack)
                if (!wide && !compact) AboutPortraits(Modifier.align(Alignment.CenterHorizontally))
                AboutTabs(
                  labels.map { stringResource(it) },
                  pager.currentPage,
                  scrollable = scrollTabs,
                  modifier = if (wide) Modifier.width(190.dp) else Modifier.fillMaxWidth(),
                ) {
                  scope.launch { pager.scrollToPage(it) }
                }
              }
              if (wide) AboutPortraits(Modifier.align(Alignment.BottomEnd))
            }
            val data = snapshot?.getOrNull()
            if (data != null) {
              HorizontalPager(
                pager,
                Modifier.fillMaxSize().testTag("about-loaded"),
                verticalAlignment = Alignment.Top,
              ) { page ->
                when {
                  page == labels.lastIndex -> AboutHistory(data.history, wide)
                  wide ->
                    Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
                      Row(
                        Modifier.height(IntrinsicSize.Min),
                        horizontalArrangement = Arrangement.spacedBy(gap),
                      ) {
                        Column(
                          Modifier.width(modelWidth).fillMaxHeight(),
                          verticalArrangement = Arrangement.SpaceBetween,
                        ) {
                          Column { AboutModels(data.models, modelWidth, wide = true) }
                          Column { AboutSources(data, wide = true) }
                        }
                        Column(Modifier.weight(1f).fillMaxHeight()) {
                          AboutTechnologies(data.technologies, wide = true, stacked = false)
                        }
                      }
                      AboutLatest(data.history, wide = true)
                      AboutNote(
                        stringResource(R.string.about_snapshot),
                        Modifier.padding(top = 12.dp),
                      )
                    }
                  else ->
                    Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
                      when (page) {
                        0 -> {
                          AboutModels(data.models, modelWidth, wide = false)
                          AboutLatest(data.history, wide = false)
                        }
                        1 ->
                          AboutTechnologies(
                            data.technologies,
                            wide = false,
                            stacked = contentWidth.value < 286 * scale,
                          )
                        2 -> AboutSources(data, wide = false)
                      }
                    }
                }
              }
            } else if (snapshot?.isFailure == true) {
              Text(stringResource(R.string.about_load_error), Modifier.padding(vertical = 20.dp))
            }
          }
        }
      }
    }
  }
}

@Composable
private fun AboutHeading(wide: Boolean, compact: Boolean, onBack: () -> Unit) {
  val title = stringResource(R.string.records_about_title)
  Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.offset(x = (-12).dp)) {
    IconButton(onClick = onBack) {
      Icon(painterResource(R.drawable.ic_arrow_back), stringResource(R.string.about_back))
    }
    if (compact) {
      Text(
        title,
        Modifier.semantics { heading() },
        fontWeight = FontWeight.Bold,
        fontSize = 17.sp,
        lineHeight = 23.sp,
      )
    } else {
      InsightsMark()
      Text(
        stringResource(R.string.about_edition),
        Modifier.padding(start = 6.dp),
        fontSize = 12.sp,
        letterSpacing = 1.4.sp,
        fontWeight = FontWeight.Bold,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
  }
  if (!compact) {
    Text(
      title,
      Modifier.padding(bottom = 8.dp).semantics { heading() },
      fontWeight = FontWeight.Bold,
      fontSize = if (wide) 32.sp else 26.sp,
      letterSpacing = (-1).sp,
      lineHeight = if (wide) 42.sp else 34.sp,
    )
  }
}

private val ribbon = listOf(Color(0xFF48B5CF), Color(0xFFE788AC), Color(0xFF9E8BE0))

@Composable
private fun AboutPortraits(modifier: Modifier) {
  BoxWithConstraints(modifier.widthIn(max = 344.dp).fillMaxWidth()) {
    val width = maxWidth
    val height = width / 3
    Box(
      Modifier.fillMaxWidth().height(height).drawBehind {
        val top = size.height * 0.46f
        val skew = size.height * 0.20f
        val band = (size.width - skew) / ribbon.size
        ribbon.forEachIndexed { index, color ->
          val start = index * band
          val end = start + band - 2.dp.toPx()
          drawPath(
            Path().apply {
              moveTo(start + skew, top)
              lineTo(end + skew, top)
              lineTo(end, size.height)
              lineTo(start, size.height)
              close()
            },
            color,
          )
        }
      },
    ) {
      INSIGHTS_PARTICIPANTS.forEachIndexed { index, slot ->
        val size = if (index == 2) height * 0.84f else height
        InsightsPortrait(
          "",
          slot,
          size,
          Modifier.align(Alignment.BottomStart).offset(x = width * (0.08f + index * 0.28f)),
        )
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AboutTabs(
  labels: List<String>,
  selected: Int,
  scrollable: Boolean,
  modifier: Modifier,
  choose: (Int) -> Unit,
) {
  if (scrollable) {
    PrimaryScrollableTabRow(selectedTabIndex = selected, edgePadding = 0.dp, modifier = modifier) {
      labels.forEachIndexed { i, label ->
        Tab(
          selected == i,
          { choose(i) },
          Modifier.testTag("about-tab-$i"),
          text = { Text(label, softWrap = false, fontWeight = FontWeight.Bold) },
        )
      }
    }
  } else {
    InsightsTabs(labels, selected, { "about-tab-$it" }, choose, modifier)
  }
}
