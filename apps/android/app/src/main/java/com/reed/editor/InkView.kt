package com.reed.editor

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.view.MotionEvent
import android.view.View
import com.reed.core.InkStroke
import com.reed.core.InkTool
import kotlin.math.hypot

internal enum class InkMode { PEN, TONE, ERASER }

/**
 * The sheet of paper. A plain View, because it takes unbuffered pen events and paints each new piece of a line at once.
 *
 * Once a pen has touched the sheet, fingers and palms are ignored. The pen's other end and its side button erase.
 */
internal class InkView(context: Context) : View(context) {
    var mode: InkMode = InkMode.PEN
    var penWidth: Float = 0.004f
    var onChange: (List<InkStroke>) -> Unit = {}

    private val renderer = InkRenderer()
    private var strokes: List<InkStroke> = emptyList()
    private var frame: Bitmap? = null
    private var paper: Bitmap? = null
    private var live: MutableList<Float>? = null
    private var liveTool = InkTool.PEN
    private var erasing: List<InkStroke>? = null
    private var activePointer = MotionEvent.INVALID_POINTER_ID
    private var penSeen = false

    fun show(next: List<InkStroke>, frameUnderneath: Bitmap?) {
        if (next === strokes && frameUnderneath === frame && paper != null) return
        strokes = next
        frame = frameUnderneath
        if (live == null && erasing == null) repaint()
    }

    override fun onSizeChanged(width: Int, height: Int, oldWidth: Int, oldHeight: Int) {
        paper?.recycle()
        paper = if (width > 0 && height > 0) Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888) else null
        repaint()
    }

    override fun onDraw(canvas: Canvas) {
        paper?.let { canvas.drawBitmap(it, 0f, 0f, null) }
        val points = live
        // The marker lies under the ink, so its live stroke is drawn whole instead of onto the paper.
        if (points != null && liveTool == InkTool.TONE) renderer.draw(canvas, liveStroke(points), width.toFloat())
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> {
                val index = event.actionIndex
                val pen = isPen(event, index)
                if (pen) penSeen = true
                if (!pen && penSeen) return true
                // A pen arriving while a palm rests on the sheet takes over from it.
                if (activePointer != MotionEvent.INVALID_POINTER_ID) if (pen) cancelStroke() else return true
                parent?.requestDisallowInterceptTouchEvent(true)
                requestUnbufferedDispatch(event)
                activePointer = event.getPointerId(index)
                if (erases(event, index)) erasing = strokes else {
                    liveTool = if (mode == InkMode.TONE) InkTool.TONE else InkTool.PEN
                    live = mutableListOf()
                }
                take(event.getX(index), event.getY(index), event.getPressure(index), pen)
            }
            MotionEvent.ACTION_MOVE -> {
                val index = event.findPointerIndex(activePointer)
                if (index < 0) return true
                val pen = isPen(event, index)
                for (step in 0 until event.historySize) {
                    take(event.getHistoricalX(index, step), event.getHistoricalY(index, step), event.getHistoricalPressure(index, step), pen)
                }
                take(event.getX(index), event.getY(index), event.getPressure(index), pen)
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_POINTER_UP ->
                if (event.getPointerId(event.actionIndex) == activePointer) finishStroke()
            MotionEvent.ACTION_CANCEL -> cancelStroke()
        }
        return true
    }

    private fun isPen(event: MotionEvent, index: Int) = event.getToolType(index).let {
        it == MotionEvent.TOOL_TYPE_STYLUS || it == MotionEvent.TOOL_TYPE_ERASER
    }

    private fun erases(event: MotionEvent, index: Int) = mode == InkMode.ERASER ||
        event.getToolType(index) == MotionEvent.TOOL_TYPE_ERASER ||
        event.buttonState and (MotionEvent.BUTTON_STYLUS_PRIMARY or MotionEvent.BUTTON_STYLUS_SECONDARY) != 0

    private fun take(x: Float, y: Float, pressure: Float, pen: Boolean) {
        val size = width.toFloat()
        if (size <= 0f) return
        val px = (x / size).coerceIn(0f, 1f)
        val py = (y / size).coerceIn(0f, height / size)
        val before = erasing
        if (before != null) {
            var left = strokes
            while (true) {
                val hit = strokeAt(left, px, py, ERASER_REACH)
                if (hit < 0) break
                left = left.filterIndexed { index, _ -> index != hit }
            }
            if (left !== strokes) {
                strokes = left
                repaint()
            }
            return
        }
        val points = live ?: return
        if (points.isNotEmpty() && hypot(px - points[points.size - 3], py - points[points.size - 2]) * size < 0.8f) return
        points += listOf(px, py, if (pen) pressure.coerceIn(0f, 1f) else 0.5f)
        if (liveTool == InkTool.PEN) {
            paper?.let { renderer.draw(Canvas(it), liveStroke(points), size, fromPoint = points.size / INK_POINT_SIZE - 1) }
        }
        invalidate()
    }

    private fun liveStroke(points: List<Float>) =
        InkStroke(liveTool, if (liveTool == InkTool.TONE) penWidth * TONE_SCALE else penWidth, points)

    private fun finishStroke() {
        val points = live
        val wasErasing = erasing != null
        live = null
        erasing = null
        activePointer = MotionEvent.INVALID_POINTER_ID
        if (points != null && points.isNotEmpty()) {
            strokes = strokes + liveStroke(points.toList())
            if (liveTool == InkTool.TONE || points.size == INK_POINT_SIZE) repaint() else invalidate()
            onChange(strokes)
        } else if (wasErasing) onChange(strokes)
    }

    private fun cancelStroke() {
        erasing?.let { strokes = it }
        live = null
        erasing = null
        activePointer = MotionEvent.INVALID_POINTER_ID
        repaint()
    }

    private fun repaint() {
        val bitmap = paper ?: return
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.WHITE)
        frame?.let { drawFaintFrame(canvas, it, bitmap.width, bitmap.height) }
        renderer.draw(canvas, strokes, bitmap.width.toFloat())
        invalidate()
    }

    companion object {
        private const val ERASER_REACH = 0.008f
        private const val TONE_SCALE = 7f
    }
}
