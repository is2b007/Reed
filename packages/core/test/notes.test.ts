import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createNote, listNotes, listNoteVersions, locateNote, readNote, readNoteVersion, saveNote, type NotesPlace } from "../src/index.js";

let root: string;
let place: NotesPlace;
const file = (name: string) => path.join(place.folder, `${name}.md`);
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "reed-notes-"));
  place = { folder: path.join(root, "vault"), history: path.join(root, "history") };
  await mkdir(path.join(place.folder, "Story"), { recursive: true });
  await mkdir(path.join(place.folder, ".hidden"));
  await writeFile(file("Story/One"), "First\n\nSecond\n\nThird");
  await writeFile(path.join(place.folder, ".hidden", "Secret.md"), "no");
  await writeFile(path.join(root, "Outside.md"), "outside");
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("notes folder", () => {
  it("lists and reads notes, and stays inside the folder", async () => {
    await symlink(path.join(root, "Outside.md"), file("Link"));
    await symlink(root, path.join(place.folder, "Up"));
    await writeFile(path.join(place.folder, "picture.png"), "x");
    expect(await listNotes(place.folder)).toEqual(["Story/One"]);
    expect(await readNote(place, "Story/One")).toMatchObject({ text: "First\n\nSecond\n\nThird", clash: null });
    expect(await readNote(place, "Story/Two")).toBeNull();
    for (const name of ["../Outside", "Link", "Up/Outside", ".hidden/Secret", "/etc/hosts", "", "a//b", "Story/../One", "a\\b"]) await expect(readNote(place, name)).rejects.toThrow();
    await expect(createNote(place, "Up/New", "x")).rejects.toThrow(/outside/);
    await expect(saveNote(place, { name: "Link", base: "outside", text: "changed" })).rejects.toThrow();
    expect(await readFile(path.join(root, "Outside.md"), "utf8")).toBe("outside");
  });

  it("saves, keeps the version before, and leaves no other file in the folder", async () => {
    const { mode } = await stat(file("Story/One"));
    expect(await saveNote(place, { name: "Story/One", base: "First\n\nSecond\n\nThird", text: "First\n\n2\n\nThird" })).toMatchObject({ status: "saved" });
    await saveNote(place, { name: "Story/One", base: "First\n\n2\n\nThird", text: "First\n\n22\n\nThird" });
    expect(await readFile(file("Story/One"), "utf8")).toBe("First\n\n22\n\nThird");
    expect((await stat(file("Story/One"))).mode).toBe(mode);
    const versions = await listNoteVersions(place, "Story/One");
    expect(versions).toHaveLength(1);
    expect(await readNoteVersion(place, "Story/One", versions[0]?.id ?? "")).toBe("First\n\nSecond\n\nThird");
    await expect(readNoteVersion(place, "Story/One", "../clash")).rejects.toThrow();
    expect(await readdir(path.join(place.folder, "Story"))).toEqual(["One.md"]);
  });

  it("puts an outside change and an edit together", async () => {
    await writeFile(file("Story/One"), "First!\n\nSecond\n\nThird\n\nFourth\n");
    const result = await saveNote(place, { name: "Story/One", base: "First\n\nSecond\n\nThird", text: "First\n\nSecond\n\n3" });
    expect(result).toMatchObject({ status: "saved", note: { text: "First!\n\nSecond\n\n3\n\nFourth\n" } });
    expect(await readFile(file("Story/One"), "utf8")).toBe("First!\n\nSecond\n\n3\n\nFourth\n");
  });

  it("asks when the same paragraph changed twice, also after a restart, and loses neither version", async () => {
    const base = "First\n\nSecond\n\nThird";
    await writeFile(file("Story/One"), "First\n\ntheirs\n\nThird");
    expect(await saveNote(place, { name: "Story/One", base, text: "First\n\nmine\n\nThird" })).toMatchObject({ status: "clash", note: { text: "First\n\ntheirs\n\nThird", clash: { base, mine: "First\n\nmine\n\nThird" } } });
    expect(await readFile(file("Story/One"), "utf8")).toBe("First\n\ntheirs\n\nThird");
    expect((await readNote(place, "Story/One"))?.clash?.mine).toBe("First\n\nmine\n\nThird");
    expect(await saveNote(place, { name: "Story/One", base: "First\n\ntheirs\n\nThird", text: "First\n\ntheirs\n\nThird", settled: true })).toMatchObject({ status: "saved" });
    expect((await readNote(place, "Story/One"))?.clash).toBeNull();
    const kept = await Promise.all((await listNoteVersions(place, "Story/One")).map(({ id }) => readNoteVersion(place, "Story/One", id)));
    expect(kept).toContain("First\n\nmine\n\nThird");
  });

  it("keeps the words when the note was moved away", async () => {
    await rm(file("Story/One"));
    expect(await saveNote(place, { name: "Story/One", base: "First", text: "Mine" })).toEqual({ status: "gone" });
    expect(await listNotes(place.folder)).toEqual([]);
    const [version] = await listNoteVersions(place, "Story/One");
    expect(await readNoteVersion(place, "Story/One", version?.id ?? "")).toBe("Mine");
  });

  it("takes many saves at once in turn", async () => {
    let base = "First\n\nSecond\n\nThird";
    await Promise.all(Array.from({ length: 12 }, (_, index) => { const text = `First ${index}\n\nSecond\n\nThird`; const saved = saveNote(place, { name: "Story/One", base, text }); base = text; return saved; }));
    expect(await readFile(file("Story/One"), "utf8")).toBe("First 11\n\nSecond\n\nThird");
  });

  it("makes a new note but never over another one, and leaves files that are not text alone", async () => {
    await createNote(place, "Story/New/Δύο", "x");
    expect(await locateNote(place, "Story/New/Δύο")).toContain("Δύο.md");
    await expect(createNote(place, "Story/One", "x")).rejects.toThrow(/already/);
    await expect(createNote(place, "Story/Beat 2: x", "x")).rejects.toThrow(/name/);
    await writeFile(file("Latin"), Buffer.from([0x61, 0xe9, 0x62]));
    await expect(readNote(place, "Latin")).rejects.toThrow(/UTF-8/);
  });
});
