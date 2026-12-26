import type { MutationRecord } from "@reed/core";
import { describe, expect, it } from "vitest";
import { reviewGroups } from "./review-logic.js";

let sequence = 0;
const change = (operation: string, changes: unknown, conversationId: string | null = null, source = "human") => ({ sequence: ++sequence, aggregateType: "project", aggregateId: "p", conversationId, baseVersion: 1, newVersion: 2, operation, source, changes, createdAt: "" }) as unknown as MutationRecord;
const snapshot = {
  scenes: [], characters: [{ id: "k", name: "Keeper" }],
  conversations: [{ id: "c", title: "Harbour/Arrival", nodes: [{ id: "n", lineId: "arrival-1", kind: "line", speakerCharacterId: "k", texts: [{ language: "en", text: "The lamp | is out." }] }] }],
} as unknown as Parameters<typeof reviewGroups>[1];

describe("review in plain words", () => {
  it("tells several changes to one text as one, from how it was to how it is", () => {
    const groups = reviewGroups([
      change("text.set", { lineId: "arrival-1", language: "en", before: { text: "The light is out." }, after: { text: "The lamp." } }, "c"),
      change("text.set", { lineId: "arrival-1", language: "en", before: { text: "The lamp." }, after: { text: "The lamp | is out." } }, "c", "agent"),
    ], snapshot);
    expect(groups).toEqual([{ key: "c", title: "Arrival", entries: [{ key: "text:arrival-1:en", what: "Keeper, English", before: "The light is out.", after: "The lamp is out.", byAgent: true }] }]);
  });

  it("tells a new line once, and leaves out what was put back", () => {
    expect(reviewGroups([
      change("node.create", { id: "n", lineId: "arrival-1", kind: "line" }, "c"),
      change("link.create", { originNodeId: "s", destinationNodeId: "n" }, "c"),
      change("node.update", { lineId: "arrival-1", fields: { conditions: "", tags_json: "[]" } }, "c"),
      change("storyboard.update", { id: "i", label: "A1", before: { seconds: 6 }, after: { seconds: 7 } }),
      change("storyboard.update", { id: "i", label: "A1", before: { seconds: 7 }, after: { seconds: 6 } }),
    ], snapshot)).toEqual([{ key: "c", title: "Arrival", entries: [{ key: "node:arrival-1", what: "Keeper, new line", before: "", after: "The lamp is out.", byAgent: false }] }]);
  });

  it("tells whose face changes, and when", () => {
    const [character] = snapshot.characters;
    const groups = reviewGroups([
      change("node.update", { lineId: "arrival-1", fields: { faces_json: JSON.stringify([{ characterId: character?.id, face: "worried", at: 0 }]) } }, "c"),
      change("storyboard.update", { id: "i", label: "A1", before: {}, after: { faces: [{ characterId: character?.id, face: "sad", at: 2.5 }] } }),
    ], snapshot);
    expect(groups.flatMap((group) => group.entries.map((entry) => `${entry.what}: ${entry.after}`))).toEqual(["Keeper, “The lamp is out.”: faces: Keeper worried", "A1: faces: Keeper sad from 2.5 s"]);
  });

  it("names shots, beats, and characters", () => {
    const groups = reviewGroups([
      change("storyboard.update", { id: "i", label: "A1", before: { seconds: 6 }, after: { seconds: 75 } }),
      change("character.create", { id: "k", name: "Keeper" }),
      change("scene.update", { id: "s", before: { name: "One" }, after: { name: "Two" } }),
    ], snapshot);
    expect(groups.map((group) => [group.title, group.entries.map((entry) => `${entry.what}: ${entry.before} > ${entry.after}`)])).toEqual([
      ["Storyboard", ["A1: seconds: 6 s > 1:15"]],
      ["Story", ["New character:  > Keeper", "Beat: name: One > Two"]],
    ]);
  });
});
