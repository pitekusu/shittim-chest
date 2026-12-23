package dev.pitekusu.shittim.records

import android.content.pm.ActivityInfo
import androidx.activity.compose.LocalActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.captionBarPadding
import androidx.compose.foundation.layout.displayCutoutPadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogWindowProvider
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

@Composable
internal fun GalleryFullscreenEffect() {
  val activity = LocalActivity.current
  val view = LocalView.current
  val window = (view.parent as? DialogWindowProvider)?.window
  DisposableEffect(activity, window) {
    val orientation = activity?.requestedOrientation
    val controller = window?.let { WindowCompat.getInsetsController(it, view) }
    val behavior = controller?.systemBarsBehavior
    activity?.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
    controller?.systemBarsBehavior =
      WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
    controller?.hide(WindowInsetsCompat.Type.systemBars())
    onDispose {
      controller?.show(WindowInsetsCompat.Type.systemBars())
      if (behavior != null) controller.systemBarsBehavior = behavior
      if (orientation != null) activity.requestedOrientation = orientation
    }
  }
}

// Large screens and multi-window can ignore orientation requests. Rotate the pager and its
// gesture coordinates together when the available window remains portrait.
internal fun Modifier.galleryLandscape() =
  displayCutoutPadding().captionBarPadding().layout { measurable, constraints ->
    val width = constraints.maxWidth
    val height = constraints.maxHeight
    val rotate = height > width
    val child = measurable.measure(if (rotate) Constraints.fixed(height, width) else constraints)
    layout(width, height) {
      if (rotate)
        child.placeWithLayer(width, 0) {
          transformOrigin = TransformOrigin(0f, 0f)
          rotationZ = 90f
        }
      else child.place(0, 0)
    }
  }

@Composable
internal fun GalleryExitFullscreen(onExit: () -> Unit) {
  Box(Modifier.fillMaxSize().padding(8.dp), contentAlignment = Alignment.TopEnd) {
    IconButton(
      onClick = onExit,
      modifier = Modifier.testTag("gallery-exit-fullscreen"),
      shape = CircleShape,
      colors =
        IconButtonDefaults.iconButtonColors(
          containerColor = Color.Black.copy(alpha = .48f),
          contentColor = Color.White,
        ),
    ) {
      Icon(
        painterResource(R.drawable.ic_gallery_exit_fullscreen),
        stringResource(R.string.gallery_exit_fullscreen),
      )
    }
  }
}
