import { describe, expect, it } from "vitest";
import { addNoteSection, findNote, keepBoth, mergeNotes, mergedText, noteSection, noteTarget, splitNote } from "../src/index.js";

const note = `---
place: "[[Harbour]]"
---
# Story

The ferry is late. [[Mara|She]] waits.

1. **The quay.** Mara counts the boats.
    - One is missing.
2. **The bell (play).** She rings it twice.

After the list.

> [!note]- Later
> - An idea

| a | b |
|---|---|
| 1 | Ελένη |

\`\`\`
# not a heading

still code
\`\`\`
---
Last line`;
const joined = (text: string) => splitNote(text).map((block) => block.text + block.gap).join("");

describe("notes", () => {
  it("splits a note without losing a character", () => {
    for (const text of [note, note.replace(/\n/g, "\r\n"), `\n\n${note}\n\n\n`, "", "\n", "---\nopen", "\uFEFF# Title\n", "```\nopen", "a\n b\n\n  c", "- a\n\n  b\n- c"]) expect(joined(text)).toBe(text);
    expect(splitNote(note).map((block) => block.kind)).toEqual(["properties", "heading", "text", "item", "item", "text", "quote", "table", "code", "rule", "text"]);
  });

  it("puts edits of different paragraphs together", () => {
    const mine = note.replace("counts the boats", "counts seven boats");
    const theirs = note.replace("rings it twice", "rings it once").replace("Last line", "Last line\n\nAnother one\n");
    expect(mergedText(mergeNotes(note, mine, theirs))).toBe(theirs.replace("counts the boats", "counts seven boats"));
    expect(mergedText(mergeNotes(note, note, theirs))).toBe(theirs);
    expect(mergedText(mergeNotes(note, mine, note))).toBe(mine);
    expect(mergedText(mergeNotes("a", "b", "a\n"))).toBe("b\n");
    expect(mergedText(mergeNotes("a\n\nb", "a\n\nnew\n\nb", "a\n\nb2"))).toBe("a\n\nnew\n\nb2");
  });

  it("shows a paragraph both sides changed, and one that was deleted while it was edited", () => {
    const parts = mergeNotes(note, note.replace("the boats", "seven boats").replace("rings it", "rang it"), note.replace("the boats", "six boats"));
    expect(mergedText(parts)).toBeNull();
    expect(parts.filter((part) => part.kind === "clash")).toEqual([{ kind: "clash", mine: "1. **The quay.** Mara counts seven boats.\n    - One is missing.", theirs: "1. **The quay.** Mara counts six boats.\n    - One is missing." }]);
    expect(parts.at(-1)).toMatchObject({ kind: "same", text: expect.stringContaining("rang it") as string });
    expect(mergeNotes("a\n\nb\n\nc", "a\n\nb2\n\nc", "a\n\nc").some((part) => part.kind === "clash")).toBe(true);
    expect(keepBoth("1. a", "1. b")).toBe("1. a\n1. b");
    expect(keepBoth("a", "b")).toBe("a\n\nb");
  });

  it("never drops words silently, whatever both sides do", () => {
    let seed = 7;
    const random = (below: number) => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor(seed / 65_536) % below; };
    const edit = (words: string[], mark: string) => words.flatMap((word, index) => { const roll = random(8); return roll === 0 ? [] : roll === 1 ? [`${word}${mark}`] : roll === 2 ? [word, `${mark}new${index}`] : [word]; });
    for (let round = 0; round < 400; round += 1) {
      const base = Array.from({ length: 1 + random(9) }, (_, index) => `w${index}`);
      const [mine, theirs] = [edit(base, "M"), edit(base, "T")];
      const parts = mergeNotes(base.join("\n\n"), mine.join("\n\n"), theirs.join("\n\n"));
      const everything = parts.map((part) => part.kind === "same" ? part.text : `${part.mine}\n\n${part.theirs}`).join("\n\n");
      for (const word of [...mine, ...theirs]) if (!base.includes(word)) expect(everything.split(/\s+/)).toContain(word);
    }
  });

  it("finds the paragraphs about a part, and makes a place for a part without any", () => {
    const blocks = splitNote(note);
    const text = (part: string) => { const found = noteSection(blocks, part); return found && blocks.slice(found.start, found.end).map((block) => block.text).join("|"); };
    expect(text("The quay")).toContain("One is missing");
    expect(text("the bell")).toBe("2. **The bell (play).** She rings it twice.");
    expect(text("Story")).toContain("Last line");
    expect(text("The")).toBeNull();
    expect(text("")).toBeNull();
    const added = addNoteSection(note, "The storm", ["The quay", "The bell"]);
    expect(added.text).toBe("3. **The storm.** ");
    expect(added.before + added.after.replace(/^\n/, "")).toBe(note);
    expect(addNoteSection("", "The storm", [])).toEqual({ before: "", text: "**The storm.** ", after: "\n" });
    expect(addNoteSection("# Story\n\nWords\n\n# Goals\n", "Two", ["One"])).toEqual({ before: "# Story\n\nWords\n\n", text: "**Two.** ", after: "\n\n# Goals\n" });
    expect(addNoteSection("## One\n\nWords", "Two", ["One"])).toEqual({ before: "## One\n\nWords\n\n## Two\n\n", text: "", after: "\n" });
  });

  it("finds notes by path or by name", () => {
    const notes = ["Story/2. The Bell", "Archive/Old/2. The Bell", "People/Mara", "People/Ελένη"];
    expect(noteTarget("[[Story/2. The Bell#Later|bell]]")).toBe("Story/2. The Bell");
    expect(findNote("Story/2. The Bell.md", notes)).toBe("Story/2. The Bell");
    expect(findNote("2. the bell", notes)).toBe("Story/2. The Bell");
    expect(findNote("Moved/Mara", notes)).toBe("People/Mara");
    expect(findNote("Ελένη".normalize("NFD"), notes)).toBe("People/Ελένη");
    expect(findNote("01 — nothing", notes)).toBeNull();
  });
});
