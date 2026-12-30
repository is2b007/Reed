import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ReedProject } from "../src/index.js";

// Regression: .gstack/qa-reports/qa-report-reed-electron-2026-07-17.md, ISSUE-004.
describe("story structure metadata", () => {
  it("updates scene and conversation metadata through versioned mutations", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "reed-structure-metadata-"));
    const project = await ReedProject.create(root, { name: "Test Story", slug: "test-story", languages: ["en", "el"], defaultLanguage: "en" });
    try {
      const createdScene = await project.createScene({ name: "Harbour", slug: "harbour" });
      const prefix = createdScene.value.lineIdPrefix;
      const updatedScene = await project.updateScene({ id: createdScene.value.id, name: "Old Harbour", beatRef: "Vault/Act 1/Arrival", sortOrder: 4, expectedVersion: createdScene.version });

      expect(updatedScene.value).toMatchObject({ name: "Old Harbour", beatRef: "Vault/Act 1/Arrival", sortOrder: 4, lineIdPrefix: prefix });

      const createdConversation = await project.createConversation({ sceneId: createdScene.value.id, title: "Arrival", expectedVersion: updatedScene.version });
      const updatedConversation = await project.updateConversation({ id: createdConversation.value.id, title: "First Arrival", description: "Eleni meets the traveller.", expectedVersion: createdConversation.value.version });

      expect(updatedConversation.value).toMatchObject({ title: "First Arrival", description: "Eleni meets the traveller.", version: 2 });
      expect(project.getChanges().map((change) => change.operation)).toEqual(expect.arrayContaining(["scene.update", "conversation.update"]));
    } finally {
      project.close();
    }
  });

  it("moves a conversation to another scene without changing its Line IDs or losing its words", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "reed-move-conversation-"));
    const project = await ReedProject.create(root, { name: "Test Story", slug: "test-story", languages: ["en", "el"], defaultLanguage: "en" });
    try {
      const harbour = (await project.createScene({ name: "Harbour", slug: "harbour" })).value;
      const lighthouse = (await project.createScene({ name: "Lighthouse", slug: "lighthouse" })).value;
      const before = await project.importConversation({ sceneId: harbour.id, title: "Lamp", nodes: [{ key: "a", texts: { en: "The lamp is out.", el: "Έσβησε η λάμπα." } }] });

      const moved = (await project.updateConversation({ id: before.id, sceneId: lighthouse.id, expectedVersion: before.version })).value;

      expect(moved).toMatchObject({ sceneId: lighthouse.id, title: "Lamp", numericId: before.numericId, version: before.version + 1 });
      expect(moved.nodes.map((node) => [node.lineId, node.entryNumericId, node.texts.map((text) => text.text)])).toEqual(before.nodes.map((node) => [node.lineId, node.entryNumericId, node.texts.map((text) => text.text)]));
      expect(project.getChanges().at(-1)?.changes).toMatchObject({ before: { sceneId: harbour.id }, after: { sceneId: lighthouse.id } });

      const added = await project.addNode({ conversationId: before.id, kind: "line", texts: { en: "Light it." } });
      expect(added.value.lineId).toMatch(/^lighthouse-/);
      await expect(project.updateConversation({ id: before.id, sceneId: "00000000-0000-4000-8000-000000000000" })).rejects.toThrow(/Scene/);
      expect(project.getConversation(before.id).sceneId).toBe(lighthouse.id);
    } finally {
      project.close();
    }
  });

  it("deletes a conversation only by its title and when no storyboard shows it, and never issues its number again", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "reed-delete-conversation-"));
    const project = await ReedProject.create(root, { name: "Test Story", slug: "test-story", languages: ["en"], defaultLanguage: "en" });
    try {
      const harbour = (await project.createScene({ name: "Harbour", slug: "harbour" })).value;
      const kept = await project.importConversation({ sceneId: harbour.id, title: "Boat", nodes: [{ key: "a", texts: { en: "A boat." } }] });
      const lamp = await project.importConversation({ sceneId: harbour.id, title: "Lamp", nodes: [{ key: "a", texts: { en: "The lantern is out." } }] });
      const lineId = lamp.nodes.find((node) => node.kind === "line")!.lineId;
      const shot = (await project.addStoryboardItem({ sceneId: harbour.id, kind: "shot", label: "A1", lineIds: [lineId] })).value;

      await expect(project.deleteConversation({ id: lamp.id, confirmation: "lamp" })).rejects.toThrow(/exactly match/);
      await expect(project.deleteConversation({ id: lamp.id, confirmation: "Lamp" })).rejects.toThrow(/storyboard/);
      await project.updateStoryboardItem({ id: shot.id, lineIds: [] });
      await project.deleteConversation({ id: lamp.id, confirmation: "Lamp" });

      expect(project.listConversations().map((conversation) => conversation.id)).toEqual([kept.id]);
      expect(project.find("lantern")).toEqual([]);
      expect(project.getChanges().at(-1)).toMatchObject({ operation: "conversation.delete", changes: { deleted: { title: "Lamp" } } });
      const next = await project.createConversation({ sceneId: harbour.id, title: "Rope" });
      expect(next.value.numericId).toBeGreaterThan(lamp.numericId);
    } finally {
      project.close();
    }
  });
});
