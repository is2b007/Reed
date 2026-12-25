package com.reed.editor

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import com.reed.core.InkStroke
import com.reed.core.InkTool
import com.reed.core.StoryboardDrawing
import java.io.ByteArrayOutputStream
import kotlin.math.hypot
import kotlin.math.roundToInt

/** Numbers per point in [InkStroke.points]. */
internal const val INK_POINT_SIZE = 3
internal const val INK_EXPORT_WIDTH = 1600

/** Finds the topmost stroke under a point. All values are fractions of the drawing's width. */
internal fun strokeAt(strokes: List<InkStroke>, x: Float, y: Float, reach: Float): Int = strokes.indexOfLast { stroke ->
    val limit = reach + stroke.width / 2f
    val points = stroke.points
    val count = points.size / INK_POINT_SIZE
    if (count == 1) return@indexOfLast hypot(points[0] - x, points[1] - y) <= limit
    (1 until count).any { index ->
        val from = (index - 1) * INK_POINT_SIZE
        val to = index * INK_POINT_SIZE
        distanceToSegment(x, y, points[from], points[from + 1], points[to], points[to + 1]) <= limit
    }
}

internal fun distanceToSegment(x: Float, y: Float, ax: Float, ay: Float, bx: Float, by: Float): Float {
    val dx = bx - ax
    val dy = by - ay
    val length = dx * dx + dy * dy
    val along = if (length == 0f) 0f else (((x - ax) * dx + (y - ay) * dy) / length).coerceIn(0f, 1f)
    return hypot(x - (ax + along * dx), y - (ay + along * dy))
}

/** Every step of one drawing session, so a slip of the pen or of the eraser is never final. */
internal class InkHistory(initial: List<InkStroke>) {
    private val past = ArrayDeque<List<InkStroke>>()
    private val future = ArrayDeque<List<InkStroke>>()
    var strokes: List<InkStroke> = initial
        private set
    val canUndo get() = past.isNotEmpty()
    val canRedo get() = future.isNotEmpty()

    fun change(next: List<InkStroke>) {
        if (next == strokes) return
        past.addLast(strokes)
        if (past.size > 200) past.removeFirst()
        future.clear()
        strokes = next
    }

    fun undo() {
        val previous = past.removeLastOrNull() ?: return
        future.addLast(strokes)
        strokes = previous
    }

    fun redo() {
        val next = future.removeLastOrNull() ?: return
        past.addLast(strokes)
        strokes = next
    }
}

/** Draws strokes at any size. Tones first, so pen lines stay readable on top of them. */
internal class InkRenderer {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    private val path = Path()

    fun draw(canvas: Canvas, strokes: List<InkStroke>, size: Float) {
        strokes.forEach { if (it.tool == InkTool.TONE) draw(canvas, it, size) }
        strokes.forEach { if (it.tool == InkTool.PEN) draw(canvas, it, size) }
    }

    fun draw(canvas: Canvas, stroke: InkStroke, size: Float, fromPoint: Int = 0) {
        val points = stroke.points
        val count = points.size / INK_POINT_SIZE
        if (count == 0) return
        paint.color = if (stroke.tool == InkTool.TONE) TONE_COLOR else Color.BLACK
        if (stroke.tool == InkTool.TONE) {
            // One path, so the marker keeps a single even grey where it crosses itself.
            paint.strokeWidth = stroke.width * size
            path.rewind()
            path.moveTo(points[0] * size, points[1] * size)
            if (count == 1) path.lineTo(points[0] * size + 0.1f, points[1] * size)
            for (index in 1 until count) path.lineTo(points[index * INK_POINT_SIZE] * size, points[index * INK_POINT_SIZE + 1] * size)
            canvas.drawPath(path, paint)
            return
        }
        if (count == 1) {
            paint.strokeWidth = penWidth(stroke, 0) * size
            canvas.drawPoint(points[0] * size, points[1] * size, paint)
            return
        }
        for (index in maxOf(1, fromPoint) until count) {
            val from = (index - 1) * INK_POINT_SIZE
            val to = index * INK_POINT_SIZE
            paint.strokeWidth = penWidth(stroke, index) * size
            canvas.drawLine(points[from] * size, points[from + 1] * size, points[to] * size, points[to + 1] * size, paint)
        }
    }

    private fun penWidth(stroke: InkStroke, index: Int) =
        stroke.width * (0.35f + 0.9f * stroke.points[index * INK_POINT_SIZE + 2].coerceIn(0f, 1f))

    companion object {
        private const val TONE_COLOR = 0xFFC4C4C4.toInt()
    }
}

/** What the storyboard shows: ink on white paper, over a faint frame when the artist drew on one. */
internal fun renderDrawing(drawing: StoryboardDrawing, frame: Bitmap?, width: Int = INK_EXPORT_WIDTH): ByteArray {
    val height = (width / drawing.aspect).roundToInt().coerceAtLeast(1)
    val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    canvas.drawColor(Color.WHITE)
    if (drawing.frameUnderneath && frame != null) drawFaintFrame(canvas, frame, width, height)
    InkRenderer().draw(canvas, drawing.strokes, width.toFloat())
    return ByteArrayOutputStream().use { stream ->
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, stream)
        bitmap.recycle()
        stream.toByteArray()
    }
}

internal fun drawFaintFrame(canvas: Canvas, frame: Bitmap, width: Int, height: Int) {
    val paint = Paint(Paint.FILTER_BITMAP_FLAG).apply { alpha = 90 }
    canvas.drawBitmap(frame, null, RectF(0f, 0f, width.toFloat(), height.toFloat()), paint)
}
