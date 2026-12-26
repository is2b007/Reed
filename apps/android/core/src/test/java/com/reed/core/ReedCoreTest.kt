package com.reed.core

import androidx.test.core.app.ApplicationProvider
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [33])
class ReedCoreTest {
    private lateinit var core: ReedCore

    @Before
    fun setup() {
        core = ReedCore(ApplicationProvider.getApplicationContext(), "test-${System.nanoTime()}.sqlite")
    }

    @After
    fun teardown() {
        core.close()
    }

    @Test
    fun deterministicExportRoundTripsEveryConfiguredLanguage() {
        val created = core.createProject("The Salt Gate", "the-salt-gate")
        val graph = created.conversations.single()
        var version = graph.version
        val line = core.createNode(created.project.id, graph.id, NodeKind.LINE, 320.0, 180.0, version)
        version = line.version
        val texts = mapOf(
            "en" to "The gate remembers.",
            "el" to "Η πύλη θυμάται.",
            "it" to "Il cancello ricorda.",
            "de" to "Das Tor erinnert sich.",
            "griko" to "I porta en grazzi." ,
        )
        texts.forEach { (language, text) ->
            version = core.setNodeText(created.project.id, line.value.lineId, language, text, null, version).version
        }

        val first = core.exportProjectJson(created.project.id)
        core.importSnapshot(first)
        val second = core.exportProjectJson(created.project.id)

        assertEquals(first, second)
        texts.values.forEach { assertTrue(second.contains(it)) }
        assertTrue(second.contains("\"exportedAt\": null"))
    }

    @Test
    fun localizedCharacterNamesRoundTripWithoutConcreteMapSerialization() {
        val created = core.createProject("Character Test", "character-test")
        val names = sortedMapOf(
            "el" to "Αριάδνη",
            "en" to "Ariadne",
            "it" to "Arianna",
        )

        core.upsertCharacter(
            projectId = created.project.id,
            id = null,
            name = "Ariadne",
            displayNames = names,
            isPlayer = false,
            description = "Keeper of the gate",
            actorNotes = "Measured",
            voiceNotes = "Warm",
            expectedVersion = created.project.version,
        )
        val serialized = core.exportProjectJson(created.project.id)
        core.importSnapshot(serialized)

        val restored = core.projectOverview(created.project.id).characters.single()
        assertEquals(names, restored.displayNames)
    }

    @Test
    fun projectLanguageSettingsAreVersionedCanonicalAndCreateMissingTextRows() {
        val created = core.createProject("Language Test", "language-test", listOf("en", "el"), "en")
        val updated = core.updateProjectLanguages(
            created.project.id,
            listOf("en", "pt_br", "zh-hans"),
            "pt-br",
            created.project.version,
        )

        assertEquals(listOf("en", "pt-BR", "zh-Hans"), updated.value.languages)
        assertEquals("pt-BR", updated.value.defaultLanguage)
        assertEquals(created.project.version + 1, updated.version)
        val languages = core.conversationGraph(created.conversations.single().id).nodes.single().texts.map { it.language }
        assertTrue(languages.containsAll(listOf("en", "el", "pt-BR", "zh-Hans")))
    }

    @Test
    fun mutationsEnforceOptimisticVersionAndRecordedTextReturnsToRework() {
        val created = core.createProject("Voice Test", "voice-test")
        val graph = created.conversations.single()
        val node = core.createNode(created.project.id, graph.id, NodeKind.LINE, 100.0, 100.0, graph.version)
        val snapshot = core.exportSnapshot(created.project.id)
        val recorded = snapshot.copy(
            conversations = snapshot.conversations.map { conversation ->
                conversation.copy(nodes = conversation.nodes.map {
                    if (it.id == node.value.id) it.copy(voiceStatus = VoiceStatus.RECORDED) else it
                })
            }
        )
        core.importSnapshot(recorded)

        val changed = core.setNodeText(
            created.project.id, node.value.lineId, "en", "A revised recording line", null,
            expectedVersion = recorded.conversations.single().version
        )
        assertEquals(VoiceStatus.REWORK, core.conversationGraph(graph.id).nodes.first { it.id == node.value.id }.voiceStatus)

        try {
            core.setNodeText(created.project.id, node.value.lineId, "en", "stale", null, recorded.conversations.single().version)
            fail("Expected a version conflict")
        } catch (error: VersionConflictException) {
            assertEquals(changed.version, error.actual)
        }
    }

    @Test
    fun deletionRequiresThePermanentLineIdAndNeverDeletesStart() {
        val created = core.createProject("Delete Test", "delete-test")
        val graph = created.conversations.single()
        val line = core.createNode(created.project.id, graph.id, NodeKind.CHOICE, 200.0, 200.0, graph.version)

        try {
            core.deleteNode(created.project.id, line.value.lineId, "wrong-id", line.version)
            fail("Expected confirmation failure")
        } catch (_: IllegalArgumentException) {
            // expected
        }
        assertTrue(core.conversationGraph(graph.id).nodes.any { it.id == line.value.id })

        val result = core.deleteNode(created.project.id, line.value.lineId, line.value.lineId, line.version)
        assertEquals(line.value.lineId, result.value)
        assertTrue(core.conversationGraph(graph.id).nodes.none { it.id == line.value.id })
    }

    @Test
    fun editingFinalTextReopensItAndUnchangedTextKeepsVoiceStatus() {
        val created = core.createProject("Final Test", "final-test")
        val graph = created.conversations.single()
        val node = core.createNode(created.project.id, graph.id, NodeKind.LINE, 100.0, 100.0, graph.version)
        val written = core.setNodeText(created.project.id, node.value.lineId, "en", "Hold the line.", "Hold", node.version)
        val finalized = core.setLineStatus(created.project.id, node.value.lineId, TextStatus.FINAL, written.version)

        val unchanged = core.setNodeText(created.project.id, node.value.lineId, "en", "Hold the line.", "Hold", finalized.version)
        assertEquals(TextStatus.FINAL, core.nodeByLineId(created.project.id, node.value.lineId).lineStatus)

        core.setNodeText(created.project.id, node.value.lineId, "en", "Hold the harbour.", "Hold", unchanged.version)
        val reopened = core.nodeByLineId(created.project.id, node.value.lineId)
        assertEquals(TextStatus.REWORK, reopened.lineStatus)
        assertEquals("Hold", reopened.texts.first { it.language == "en" }.menuText)
    }

    @Test
    fun variablesRejectInitialValuesOfTheWrongType() {
        val created = core.createProject("Variable Test", "variable-test")
        try {
            core.upsertVariable(created.project.id, null, "Gold", "number", kotlinx.serialization.json.JsonPrimitive("five"), "", created.project.version)
            fail("Expected a type mismatch")
        } catch (error: IllegalArgumentException) {
            assertEquals("Initial value must match the number variable type", error.message)
        }
        val saved = core.upsertVariable(created.project.id, null, "Gold", "number", kotlinx.serialization.json.JsonPrimitive(5), "", created.project.version)
        assertEquals("5", saved.value.initialValue.toString())
    }

    @Test
    fun storyboardsRoundTripAndStayOutOfProjectsWithoutThem() {
        val created = core.createProject("Harbour", "harbour")
        assertTrue(!core.exportProjectJson(created.project.id).contains("\"storyboard\""))

        val scene = created.scenes.single()
        val shot = StoryboardItemRecord(
            id = "shot-1", projectId = created.project.id, sceneId = scene.id, kind = StoryboardItemKind.SHOT, position = 0,
            part = "Arrival", label = "A1", description = "Ομίχλη πάνω στο νερό", lensMm = 50.0, seconds = 8.0,
            lineIds = listOf("harbour-0000000001"), picturePath = "storyboard/arrival/a1-picture-0123456789.png",
            createdAt = scene.createdAt, updatedAt = scene.updatedAt,
        )
        val play = shot.copy(
            id = "play-1", kind = StoryboardItemKind.PLAY, position = 1, label = "P1", lensMm = null, seconds = null,
            lineIds = emptyList(), picturePath = null, gameView = true, shownPicture = StoryboardPictureSlot.DRAWING,
        )
        core.importSnapshot(created.copy(storyboard = listOf(shot, play)))
        val first = core.exportProjectJson(created.project.id)
        core.importSnapshot(first)

        assertEquals(listOf(shot, play), core.exportSnapshot(created.project.id).storyboard)
        assertEquals(first, core.exportProjectJson(created.project.id))
    }

    @Test
    fun facesRoundTripAndStayOutOfProjectsWithoutThem() {
        val created = core.createProject("Harbour", "harbour")
        assertTrue(!core.exportProjectJson(created.project.id).contains("\"faces\""))

        val scene = created.scenes.single()
        val marks = listOf(FaceMark("keeper", "worried"), FaceMark("maria", "afraid", 1.5))
        val shot = StoryboardItemRecord(
            id = "shot-1", projectId = created.project.id, sceneId = scene.id, kind = StoryboardItemKind.SHOT, position = 0,
            label = "A1", faces = marks, createdAt = scene.createdAt, updatedAt = scene.updatedAt,
        )
        val conversations = created.conversations.map { graph -> graph.copy(nodes = graph.nodes.map { it.copy(faces = marks) }) }
        core.importSnapshot(created.copy(conversations = conversations, storyboard = listOf(shot)))

        val stored = core.exportSnapshot(created.project.id)
        assertEquals(marks, stored.storyboard.single().faces)
        assertTrue(stored.conversations.flatMap { it.nodes }.all { it.faces == marks })
    }

    @Test
    fun databasesFromBeforeStoryboardsKeepTheirProjects() {
        val context = ApplicationProvider.getApplicationContext<android.content.Context>()
        val name = "upgrade-${System.nanoTime()}.sqlite"
        val projectId = ReedCore(context, name).use { it.createProject("Older", "older").project.id }
        context.openOrCreateDatabase(name, 0, null).use { db ->
            db.execSQL("DROP TABLE storyboard_items")
            db.execSQL("ALTER TABLE nodes RENAME COLUMN faces_json TO not_there_yet")
            db.version = 1
        }
        ReedCore(context, name).use { assertEquals("Older", it.exportSnapshot(projectId).project.name) }
    }
}
