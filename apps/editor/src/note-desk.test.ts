import type { NoteRecord, SaveNoteResult } from "@reed/core";
import { mergeNotes, mergedText } from "@reed/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NoteDesk, caretInSource, differingWords, newNoteName, type NoteFiles } from "./note-desk.js";

/** A notes folder with one file, which follows the rules of the real one. */
class Folder implements NoteFiles {
  disk: string | null = "One\n\nTwo\n\nThree\n";
  clash: NoteRecord["clash"] = null;
  saves = 0;
  slow: Promise<void> | null = null;
  async readNote(name: string): Promise<NoteRecord | null> { return this.disk === null ? null : { name, text: this.disk, clash: this.clash }; }
  async saveNote(input: { name: string; base: string; text: string; settled?: boolean }): Promise<SaveNoteResult> {
    this.saves += 1;
    await this.slow;
    if (this.disk === null) return { status: "gone" };
    const next = mergedText(mergeNotes(input.base, input.text, this.disk));
    if (next === null) this.clash = { base: input.base, mine: input.text, at: String(this.saves) };
    else if (!this.clash || input.settled) { this.disk = next; this.clash = null; }
    return { status: this.clash ? "clash" : "saved", note: { name: input.name, text: this.disk, clash: this.clash } };
  }
}
let folder: Folder;
let desk: NoteDesk;
beforeEach(async () => { vi.useFakeTimers(); folder = new Folder(); desk = new NoteDesk(folder, "Note", () => undefined); await desk.look(); });
afterEach(() => vi.useRealTimers());

describe("note desk", () => {
  it("saves a paragraph after a pause and leaves the rest alone", async () => {
    desk.open(1, 0);
    desk.type("Two!");
    await vi.advanceTimersByTimeAsync(500);
    expect(folder.saves).toBe(0);
    await vi.advanceTimersByTimeAsync(500);
    expect(folder.disk).toBe("One\n\nTwo!\n\nThree\n");
    expect(desk.editing?.text).toBe("Two!");
    desk.close();
    await vi.runAllTimersAsync();
    expect(folder.saves).toBe(1);
  });

  it("takes over outside changes while a paragraph is open, and keeps it open", async () => {
    desk.open(1, 0);
    folder.disk = "Zero\n\nOne\n\nTwo\n\nThree\n";
    await desk.look();
    expect(desk.editing).toMatchObject({ before: "Zero\n\nOne\n\n", text: "Two" });
    desk.type("Two!");
    folder.disk = "Zero\n\nOne\n\nTwo\n\nThree and four\n";
    await desk.look();
    desk.close();
    await vi.runAllTimersAsync();
    expect(folder.disk).toBe("Zero\n\nOne\n\nTwo!\n\nThree and four\n");
    expect(desk.text).toBe(folder.disk);
  });

  it("keeps what is typed while a save is on its way", async () => {
    let finish = () => undefined as void;
    folder.slow = new Promise((resolve) => { finish = resolve; });
    desk.open(1, 0);
    desk.type("Two a");
    const saved = desk.save();
    desk.type("Two a b");
    folder.disk = "Zero\n\nOne\n\nTwo\n\nThree\n";
    finish();
    await saved;
    expect(folder.disk).toBe("Zero\n\nOne\n\nTwo a b\n\nThree\n");
    expect(desk.editing?.text).toBe("Two a b");
  });

  it("asks about a paragraph that changed twice and writes the choice", async () => {
    for (const [choice, expected] of [["mine", "Mine"], ["theirs", "Theirs"], ["both", "Mine\n\nTheirs"]] as const) {
      folder.disk = "One\n\nTwo\n\nThree\n";
      await desk.look();
      desk.open(1, 0);
      desk.type("Mine");
      folder.disk = "One\n\nTheirs\n\nThree\n";
      await desk.save();
      expect(desk.question?.filter((part) => part.kind === "clash")).toEqual([{ kind: "clash", mine: "Mine", theirs: "Theirs" }]);
      expect(folder.disk).toBe("One\n\nTheirs\n\nThree\n");
      desk.open(0, 0);
      expect(desk.editing).toBeNull();
      await desk.settle([choice]);
      expect(folder.disk).toBe(`One\n\n${expected}\n\nThree\n`);
      expect(desk.question).toBeNull();
    }
  });

  it("answers by itself when the other side was put back", async () => {
    desk.open(1, 0);
    desk.type("Mine");
    folder.disk = "One\n\nTheirs\n\nThree\n";
    await desk.save();
    folder.disk = "One\n\nTwo\n\nThree\n";
    await desk.look();
    expect(folder.disk).toBe("One\n\nMine\n\nThree\n");
    expect(desk.question).toBeNull();
  });

  it("offers a place for a new part, and takes it back when nothing is written", async () => {
    desk.offer("Four", []);
    expect(desk.editing?.text).toBe("**Four.** ");
    await desk.look();
    desk.close();
    await vi.runAllTimersAsync();
    expect(folder.saves).toBe(0);
    desk.offer("Four", []);
    desk.type("**Four.** Words");
    desk.close();
    await vi.runAllTimersAsync();
    expect(folder.disk).toBe("One\n\nTwo\n\nThree\n\n**Four.** Words\n");
  });

  it("closes the gap when a paragraph is emptied, and saves when the note is left", async () => {
    desk.open(1, 0);
    desk.type("");
    desk.leave();
    await vi.runAllTimersAsync();
    expect(folder.disk).toBe("One\n\nThree\n");
  });

  it("keeps the words on screen when the note is moved away, and Windows line ends in the file", async () => {
    folder.disk = "One\r\n\r\nTwo\r\nlines\r\n";
    await desk.look();
    desk.open(1, 0);
    desk.type("Two\nmore\nlines");
    await desk.save();
    expect(folder.disk).toBe("One\r\n\r\nTwo\r\nmore\r\nlines\r\n");
    desk.type("Two");
    folder.disk = null;
    await desk.save();
    expect(desk.gone).toBe(true);
    expect(desk.text).toBe("One\r\n\r\nTwo\r\n");
  });

  it("finds the clicked place in the Markdown and names new notes", () => {
    expect(caretInSource("1. **The quay.** Mara waits", "The quay. Ma")).toBe("1. **The quay.** Ma".length);
    expect(caretInSource("words", "")).toBe(0);
    expect(differingWords("She rings it twice at night.", "She rings it once at night.")).toEqual(["She rings it ", "twice ", "at night."]);
    expect(differingWords("a b", "a b c")).toEqual(["a ", "b", ""]);
    expect(newNoteName("Beat 2: The bell?", ["Story/One"])).toBe("Story/Beat 2 The bell");
  });
});
