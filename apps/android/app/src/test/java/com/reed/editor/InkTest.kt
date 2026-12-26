package com.reed.editor

import com.reed.core.InkStroke
import com.reed.core.InkTool
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class InkTest {
    private fun line(vararg xy: Float) = InkStroke(InkTool.PEN, 0.004f, xy.toList().chunked(2).flatMap { it + 0.5f })

    @Test
    fun theEraserTakesTheTopmostStrokeItTouchesBetweenPoints() {
        val under = line(0.1f, 0.5f, 0.9f, 0.5f)
        val over = line(0.5f, 0.1f, 0.5f, 0.9f)

        assertEquals(1, strokeAt(listOf(under, over), 0.5f, 0.5f, 0.01f))
        assertEquals(0, strokeAt(listOf(under, over), 0.3f, 0.505f, 0.01f))
        assertEquals(-1, strokeAt(listOf(under, over), 0.3f, 0.6f, 0.01f))
        assertEquals(0, strokeAt(listOf(line(0.2f, 0.2f)), 0.205f, 0.2f, 0.01f))
    }

    @Test
    fun undoAndRedoWalkThroughEveryChange() {
        val history = InkHistory(emptyList())
        val first = listOf(line(0f, 0f, 1f, 0f))
        history.change(first)
        history.change(first + line(0f, 0f, 0f, 1f))

        history.undo()
        assertEquals(first, history.strokes)
        history.redo()
        assertEquals(2, history.strokes.size)
        history.undo()
        history.change(emptyList())
        assertFalse(history.canRedo)
        history.undo()
        history.undo()
        assertEquals(emptyList<InkStroke>(), history.strokes)
        assertFalse(history.canUndo)
        assertTrue(history.canRedo)
    }
}
