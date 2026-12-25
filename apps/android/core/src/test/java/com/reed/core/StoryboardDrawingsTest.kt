package com.reed.core

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test
import java.nio.file.Files

class StoryboardDrawingsTest {
    private val drawings = StoryboardDrawings(Files.createTempDirectory("reed-drawings").toFile())
    private val drawing = StoryboardDrawing(
        itemId = "shot-1", label = "A1", aspect = 4f / 3f, frameUnderneath = true,
        strokes = listOf(InkStroke(InkTool.PEN, 0.004f, listOf(0.1f, 0.1f, 0.5f, 0.2f, 0.2f, 0.9f))),
    )

    @Test
    fun drawingsStayEditableAndAreSentOncePerChange() {
        val first = byteArrayOf(1, 2, 3)
        drawings.save("project", drawing, first)
        assertEquals(drawing, drawings.load("project", "shot-1"))
        assertArrayEquals(first, drawings.unsent("project").getValue("shot-1"))

        drawings.markSent("project", drawings.unsent("project"))
        assertEquals(emptySet<String>(), drawings.unsent("project").keys)

        drawings.save("project", drawing, byteArrayOf(4))
        assertEquals(setOf("shot-1"), drawings.unsent("project").keys)
    }

    @Test
    fun aDrawingWithNothingLeftOnItIsRemoved() {
        drawings.save("project", drawing, byteArrayOf(1))
        drawings.save("project", drawing.copy(strokes = emptyList()), byteArrayOf(1))
        assertNull(drawings.load("project", "shot-1"))
        assertEquals(emptyMap<String, Any>(), drawings.pictures("project"))
    }

    @Test
    fun idsCannotLeaveTheDrawingsFolder() {
        assertThrows(IllegalArgumentException::class.java) { drawings.load("..", "shot-1") }
        assertThrows(IllegalArgumentException::class.java) { drawings.load("project", "../shot-1") }
    }
}
