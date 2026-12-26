package com.reed.editor

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Redo
import androidx.compose.material.icons.automirrored.outlined.Undo
import androidx.compose.material.icons.outlined.Check
import androidx.compose.material.icons.outlined.CloudUpload
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import com.reed.core.StoryboardItemKind
import com.reed.core.StoryboardItemRecord
import com.reed.editor.ui.ReedType
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import kotlin.math.roundToInt

internal val penWidths = listOf("Fine" to 0.002f, "Medium" to 0.004f, "Thick" to 0.009f)

/** Decodes a picture at roughly the size it is shown, so a page of frames stays light on memory. */
internal fun decodePicture(file: File, targetWidth: Int): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, bounds)
    if (bounds.outWidth <= 0) return null
    var sample = 1
    while (bounds.outWidth / (sample * 2) >= targetWidth) sample *= 2
    return BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })
}

/** A play block's length is always an estimate, so it carries a "~". */
internal fun storyboardLength(item: StoryboardItemRecord): String? = item.seconds?.let { seconds ->
    val whole = seconds.roundToInt()
    val text = if (whole < 60) "$whole s" else "${whole / 60}:${(whole % 60).toString().padStart(2, '0')}"
    if (item.kind == StoryboardItemKind.PLAY) "~$text" else text
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun StoryboardWorkspace(state: ReedUiState, viewModel: ReedViewModel, modifier: Modifier) {
    val items = state.overview?.storyboard.orEmpty()
    val scenes = state.overview?.scenes.orEmpty().filter { scene -> items.any { it.sceneId == scene.id } }
    var chosen by rememberSaveable { mutableStateOf<String?>(null) }
    var pickerOpen by remember { mutableStateOf(false) }
    val scene = scenes.firstOrNull { it.id == chosen } ?: scenes.firstOrNull()

    Column(modifier.fillMaxSize().padding(horizontal = 18.dp, vertical = 14.dp)) {
        FlowRow(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text("Storyboard", style = MaterialTheme.typography.headlineSmall)
            if (scene != null) Box {
                OutlinedButton(onClick = { pickerOpen = true }, shape = RoundedCornerShape(5.dp)) { Text(scene.name) }
                DropdownMenu(pickerOpen, { pickerOpen = false }) {
                    scenes.forEach { option ->
                        DropdownMenuItem(text = { Text(option.name) }, onClick = { chosen = option.id; pickerOpen = false })
                    }
                }
            }
            if (state.unsentDrawings > 0 && state.repository != null) {
                Button(onClick = viewModel::sendDrawings, shape = RoundedCornerShape(5.dp)) {
                    Icon(Icons.Outlined.CloudUpload, null)
                    Spacer(Modifier.width(6.dp))
                    Text(if (state.unsentDrawings == 1) "Send 1 drawing" else "Send ${state.unsentDrawings} drawings")
                }
            }
        }
        Text(
            when {
                scene == null -> "No storyboard yet. Plan shots in Reed on your computer, then pull them here to draw on them."
                state.repository == null -> "Tap a shot to draw on it. Connect Git to send drawings to your computer."
                else -> "Tap a shot to draw on it. Reed on your computer picks up the drawings you send."
            },
            Modifier.padding(top = 4.dp, bottom = 12.dp),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (scene != null) LazyVerticalGrid(
            columns = GridCells.Adaptive(250.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
            contentPadding = PaddingValues(bottom = 24.dp),
        ) {
            items.filter { it.sceneId == scene.id }.groupBy { it.part }.forEach { (part, shots) ->
                item(key = "part:$part", span = { GridItemSpan(maxLineSpan) }) {
                    Text(part.ifBlank { "Shots" }, Modifier.padding(top = 10.dp), fontSize = ReedType.title, fontWeight = FontWeight.SemiBold)
                }
                items(shots, key = { it.id }) { StoryboardCard(it, state, viewModel) }
            }
        }
    }
}

@Composable
private fun StoryboardCard(item: StoryboardItemRecord, state: ReedUiState, viewModel: ReedViewModel) {
    val drawn = state.drawings[item.id]
    val file = drawn ?: viewModel.storyboardPicture(item)
    val picture by produceState<Bitmap?>(null, file, file?.lastModified()) {
        value = file?.let { withContext(Dispatchers.IO) { decodePicture(it, 500) } }
    }
    val play = item.kind == StoryboardItemKind.PLAY
    val action = if (drawn != null) "Edit the drawing for ${item.label}" else "Draw on ${item.label}"
    Surface(
        shape = RoundedCornerShape(5.dp),
        // Play blocks also differ by a heavier outline, not by color alone.
        border = BorderStroke(if (play) 2.dp else 1.dp, if (play) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant),
    ) {
        Column(Modifier.clickable { viewModel.openDrawing(item) }.semantics { contentDescription = action }) {
            Box(
                Modifier.fillMaxWidth().aspectRatio(4f / 3f).background(if (picture == null) MaterialTheme.colorScheme.surfaceVariant else Color.White),
                contentAlignment = Alignment.Center,
            ) {
                val shown = picture
                if (shown != null) Image(shown.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
                else Text("Tap to draw", color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Column(Modifier.padding(10.dp)) {
                Text(
                    listOfNotNull(item.label, if (play) "PLAY" else null, storyboardLength(item), if (drawn != null) "drawn here" else null).joinToString(" · "),
                    fontSize = ReedType.label,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                    item.title.ifBlank { item.description }.ifBlank { "No description" },
                    maxLines = 3,
                    overflow = TextOverflow.Ellipsis,
                    fontSize = ReedType.body,
                )
            }
        }
    }
}

/** The whole screen becomes the sheet. Every stroke is saved on its own, so leaving never loses a line. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun DrawingScreen(session: DrawingSession, viewModel: ReedViewModel) {
    var mode by rememberSaveable { mutableStateOf(InkMode.PEN) }
    var width by rememberSaveable { mutableFloatStateOf(penWidths[1].second) }
    BackHandler(onBack = viewModel::closeDrawing)
    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(Modifier.fillMaxSize().safeDrawingPadding().padding(12.dp)) {
            FlowRow(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Button(onClick = viewModel::closeDrawing, shape = RoundedCornerShape(5.dp)) {
                    Icon(Icons.Outlined.Check, null)
                    Spacer(Modifier.width(6.dp))
                    Text("Done with ${session.drawing.label}")
                }
                FilterChip(mode == InkMode.PEN, { mode = InkMode.PEN }, { Text("Pen") })
                FilterChip(mode == InkMode.TONE, { mode = InkMode.TONE }, { Text("Grey") })
                FilterChip(mode == InkMode.ERASER, { mode = InkMode.ERASER }, { Text("Eraser") })
                Spacer(Modifier.width(8.dp))
                penWidths.forEach { (name, value) -> FilterChip(width == value, { width = value }, { Text(name) }) }
                Spacer(Modifier.width(8.dp))
                IconButton(onClick = viewModel::undoDrawing, enabled = session.canUndo) { Icon(Icons.AutoMirrored.Outlined.Undo, "Undo") }
                IconButton(onClick = viewModel::redoDrawing, enabled = session.canRedo) { Icon(Icons.AutoMirrored.Outlined.Redo, "Redo") }
                if (session.frame != null) {
                    FilterChip(session.drawing.frameUnderneath, viewModel::toggleDrawingFrame, { Text("Frame underneath") })
                }
                TextButton(onClick = viewModel::clearDrawing, enabled = session.drawing.strokes.isNotEmpty()) { Text("Clear") }
            }
            Box(Modifier.fillMaxWidth().weight(1f).padding(vertical = 10.dp), contentAlignment = Alignment.Center) {
                AndroidView(
                    factory = { InkView(it).apply { contentDescription = "Drawing sheet for ${session.drawing.label}" } },
                    update = { view ->
                        view.mode = mode
                        view.penWidth = width
                        view.onChange = viewModel::changeDrawing
                        view.show(session.drawing.strokes, session.frame.takeIf { session.drawing.frameUnderneath })
                    },
                    modifier = Modifier.aspectRatio(session.drawing.aspect).border(1.dp, MaterialTheme.colorScheme.outline),
                )
            }
            Text(
                session.item.description.ifBlank { session.item.title },
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
                fontSize = ReedType.bodyLarge,
            )
            Text(
                "The pen's other end or side button erases. Clear can be undone.",
                fontSize = ReedType.caption,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}
