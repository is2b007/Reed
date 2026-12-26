package com.reed.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest

@Serializable
enum class InkTool {
    @SerialName("pen") PEN,
    /** A broad grey marker that always lies under the pen lines. */
    @SerialName("tone") TONE,
}

/** One stroke. Points are x, y, pressure triples; x, y and width are fractions of the drawing's width. */
@Serializable
data class InkStroke(val tool: InkTool, val width: Float, val points: List<Float>)

@Serializable
data class StoryboardDrawing(
    val itemId: String,
    val label: String,
    /** Width divided by height. */
    val aspect: Float,
    /** Whether the item's picture shows faintly under the ink. */
    val frameUnderneath: Boolean,
    val strokes: List<InkStroke> = emptyList(),
)

/**
 * Pen drawings made on this device, kept as strokes so they stay editable, with a PNG beside each one.
 *
 * They live outside the Git working tree and outside the project export. The desktop app copies a drawing into the
 * project, so a tablet that only draws never competes with the writer's checkpoints.
 */
class StoryboardDrawings(private val root: File) {
    private val json = Json { ignoreUnknownKeys = true }

    @Synchronized
    fun load(projectId: String, itemId: String): StoryboardDrawing? = strokesFile(projectId, itemId)
        .takeIf(File::isFile)
        ?.let { json.decodeFromString<StoryboardDrawing>(it.readText(Charsets.UTF_8)) }

    @Synchronized
    fun save(projectId: String, drawing: StoryboardDrawing, png: ByteArray) {
        if (drawing.strokes.isEmpty()) {
            listOf(strokesFile(projectId, drawing.itemId), pictureFile(projectId, drawing.itemId), sentFile(projectId, drawing.itemId))
                .forEach(File::delete)
            return
        }
        write(pictureFile(projectId, drawing.itemId), png)
        write(strokesFile(projectId, drawing.itemId), json.encodeToString(drawing).toByteArray(Charsets.UTF_8))
    }

    /** The picture of every drawing in this project, by storyboard item. */
    @Synchronized
    fun pictures(projectId: String): Map<String, File> = folder(projectId).listFiles().orEmpty()
        .filter { it.extension == "png" }
        .associateBy { it.nameWithoutExtension }

    /** Drawings that changed since they were last sent. */
    @Synchronized
    fun unsent(projectId: String): Map<String, ByteArray> = pictures(projectId)
        .mapValues { (_, file) -> file.readBytes() }
        .filter { (itemId, bytes) -> sentFile(projectId, itemId).takeIf(File::isFile)?.readText() != digest(bytes) }

    @Synchronized
    fun markSent(projectId: String, sent: Map<String, ByteArray>) = sent.forEach { (itemId, bytes) ->
        write(sentFile(projectId, itemId), digest(bytes).toByteArray(Charsets.UTF_8))
    }

    private fun folder(projectId: String) = File(root, safe(projectId))
    private fun strokesFile(projectId: String, itemId: String) = File(folder(projectId), "${safe(itemId)}.json")
    private fun pictureFile(projectId: String, itemId: String) = File(folder(projectId), "${safe(itemId)}.png")
    private fun sentFile(projectId: String, itemId: String) = File(folder(projectId), "${safe(itemId)}.sent")

    private fun safe(id: String): String {
        require(id.matches(Regex("[A-Za-z0-9-]{1,80}"))) { "Unexpected storyboard ID" }
        return id
    }

    private fun digest(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun write(file: File, bytes: ByteArray) {
        file.parentFile?.mkdirs()
        val temporary = File(file.parentFile, ".${file.name}.tmp")
        FileOutputStream(temporary).use { stream ->
            stream.write(bytes)
            stream.fd.sync()
        }
        check(temporary.renameTo(file)) { "Unable to save ${file.name}" }
    }
}
