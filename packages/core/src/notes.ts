import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { mergeNotes, mergedText } from "@reed/schema";
import { atomicWriteFile } from "./atomic-write.js";
import { ConflictError, GuardrailError, NotFoundError } from "./errors.js";

/**
 * Story notes are Markdown files in a folder the writer chose, such as an Obsidian vault. They stay the only copy:
 * Reed reads and writes the same files and expects somebody else to change them at any moment.
 */
export interface NotesPlace {
  /** The folder the notes lie in. */
  folder: string;
  /** Where replaced versions are kept, outside the notes folder and outside the project. */
  history: string;
}
/** What the writer had in Reed when the same paragraph had changed in the file. It waits here until the writer chooses. */
export interface NoteClash { base: string; mine: string; at: string; }
export interface NoteRecord { name: string; text: string; clash: NoteClash | null; }
export type SaveNoteResult = { status: "saved" | "clash"; note: NoteRecord } | { status: "gone" };
export interface NoteVersion { id: string; at: string; }

const MAX_NOTE_BYTES = 2 * 1_024 * 1_024;
const MAX_NOTES = 20_000;
const VERSIONS_KEPT = 60;
const VERSION_PAUSE_MS = 10 * 60_000;
const CLASH_FILE = "clash.json";
const versionId = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

/** The file of a note. Refuses everything that is not a Markdown file inside the notes folder, also through links. */
async function noteFile(place: NotesPlace, name: string): Promise<{ file: string; exists: boolean }> {
  const steps = name.split("/");
  if (!name || name.length > 1_000 || /[\\\0]/.test(name) || path.isAbsolute(name) || steps.some((step) => !step || step.startsWith("."))) throw new GuardrailError("This is not the name of a note", { name });
  const root = await realpath(place.folder).catch(() => { throw new NotFoundError("Notes folder", place.folder); });
  const file = path.join(root, `${name}.md`);
  let real: string;
  try { real = await realpath(file); }
  catch (error) {
    if (!isMissing(error) && (error as NodeJS.ErrnoException).code !== "ENOTDIR") throw error;
    if (await lstat(file).catch(() => null)) throw new GuardrailError("This note is a broken link", { name });
    // The folders that do exist on the way must lie inside too.
    for (let folder = path.dirname(file); folder !== root; folder = path.dirname(folder)) {
      const found = await realpath(folder).catch(() => null);
      if (found) { inside(root, found, name); break; }
    }
    return { file, exists: false };
  }
  inside(root, real, name);
  if (!real.toLowerCase().endsWith(".md")) throw new GuardrailError("Reed only opens Markdown notes", { name });
  return { file: real, exists: true };
}

function inside(root: string, target: string, name: string): void {
  const relative = path.relative(root, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new GuardrailError("This note lies outside the notes folder", { name });
}

async function readText(file: string): Promise<string | null> {
  const info = await stat(file).catch((error: unknown) => { if (isMissing(error)) return null; throw error; });
  if (!info) return null;
  if (!info.isFile() || info.size > MAX_NOTE_BYTES) throw new GuardrailError("Reed opens notes of up to 2 MB", { file });
  const bytes = await readFile(file).catch((error: unknown) => { if (isMissing(error)) return null; throw error; });
  if (!bytes) return null;
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new ConflictError("This note is not UTF-8 text, so Reed leaves it alone", { file }); }
}

/** Every note in the folder, by its path without the ending. Hidden folders are left out. */
export async function listNotes(folder: string): Promise<string[]> {
  const root = path.resolve(folder);
  const notes: string[] = [];
  const walk = async (directory: string, prefix: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true }).catch((error: unknown) => { if (!prefix) throw new NotFoundError("Notes folder", root); if (isMissing(error)) return []; throw error; });
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (entry.name.startsWith(".") || notes.length >= MAX_NOTES) continue;
      if (entry.isDirectory()) await walk(path.join(directory, entry.name), `${prefix}${entry.name}/`);
      else if (entry.isFile() && entry.name.endsWith(".md")) notes.push(`${prefix}${entry.name.slice(0, -3)}`);
    }
  };
  await walk(root, "");
  return notes;
}

function versionsFolder(place: NotesPlace, file: string): string {
  return path.join(place.history, createHash("sha256").update(file.normalize("NFC")).digest("hex").slice(0, 20));
}

async function versionIds(folder: string): Promise<string[]> {
  return (await readdir(folder).catch(() => [])).filter((name) => name.endsWith(".md")).map((name) => name.slice(0, -3)).filter((id) => versionId.test(id)).sort().reverse();
}

function timeOf(id: string): string { return id.replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, "T$1:$2:$3.$4Z"); }

/** Keeps a version that is about to be replaced. While somebody types, one every ten minutes is enough. */
async function keepVersion(folder: string, text: string, always: boolean): Promise<void> {
  const ids = await versionIds(folder);
  const newest = ids[0];
  if (newest) {
    if (!always && Date.now() - Date.parse(timeOf(newest)) < VERSION_PAUSE_MS) return;
    if (await readFile(path.join(folder, `${newest}.md`), "utf8").catch(() => null) === text) return;
  }
  await mkdir(folder, { recursive: true });
  for (let at = Date.now(); ; at += 1) {
    const id = new Date(at).toISOString().replace(/[:.]/g, "-");
    try { await writeFile(path.join(folder, `${id}.md`), text, { encoding: "utf8", flag: "wx" }); break; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  }
  await Promise.all(ids.slice(VERSIONS_KEPT - 1).map((id) => rm(path.join(folder, `${id}.md`), { force: true })));
}

async function readClash(folder: string): Promise<NoteClash | null> {
  const text = await readFile(path.join(folder, CLASH_FILE), "utf8").catch(() => null);
  if (text === null) return null;
  try {
    const value = JSON.parse(text) as Partial<NoteClash>;
    return typeof value.base === "string" && typeof value.mine === "string" && typeof value.at === "string" ? { base: value.base, mine: value.mine, at: value.at } : null;
  } catch { return null; }
}

const queues = new Map<string, Promise<unknown>>();
/** One change to a note at a time, in the order they were asked for. */
function inTurn<T>(note: string, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(note) ?? Promise.resolve()).then(work, work);
  const settled = next.catch(() => undefined).then(() => { if (queues.get(note) === settled) queues.delete(note); });
  queues.set(note, settled);
  return next;
}

export async function readNote(place: NotesPlace, name: string): Promise<NoteRecord | null> {
  const { file, exists } = await noteFile(place, name);
  const text = exists ? await readText(file) : null;
  return text === null ? null : { name, text, clash: await readClash(versionsFolder(place, file)) };
}

class ChangedMeanwhile extends Error {}

/**
 * Saves what the writer made out of `base`. If the file changed meanwhile, both edits are put together paragraph by paragraph.
 * If both changed the same paragraph, the file stays as it is and the writer's version is kept until they choose.
 * `settled` says that this text is the writer's choice.
 */
export async function saveNote(place: NotesPlace, input: { name: string; base: string; text: string; settled?: boolean }): Promise<SaveNoteResult> {
  if (Buffer.byteLength(input.text) > MAX_NOTE_BYTES) throw new GuardrailError("Reed saves notes of up to 2 MB", { name: input.name });
  return inTurn(path.join(path.resolve(place.folder), input.name), async () => {
    const { file } = await noteFile(place, input.name);
    const versions = versionsFolder(place, file);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const disk = await readText(file);
      if (disk === null) { await keepVersion(versions, input.text, true); return { status: "gone" }; }
      const open = await readClash(versions);
      const next = mergedText(mergeNotes(input.base, input.text, disk));
      if (next === null || (open && !input.settled)) {
        const clash = next === null ? { base: input.base, mine: input.text, at: new Date().toISOString() } : open;
        if (next === null) {
          await keepVersion(versions, input.text, true);
          await atomicWriteFile(path.join(versions, CLASH_FILE), JSON.stringify(clash));
        }
        return { status: "clash", note: { name: input.name, text: disk, clash } };
      }
      if (next !== disk) {
        await keepVersion(versions, disk, input.settled === true || disk !== input.base);
        const { mode } = await stat(file);
        try {
          await atomicWriteFile(file, next, async () => { if (await readText(file) !== disk) throw new ChangedMeanwhile(); });
          await chmod(file, mode);
        } catch (error) { if (error instanceof ChangedMeanwhile) continue; throw error; }
      }
      if (open) { await keepVersion(versions, open.mine, true); await rm(path.join(versions, CLASH_FILE), { force: true }); }
      return { status: "saved", note: { name: input.name, text: next, clash: null } };
    }
    throw new ConflictError("This note keeps changing on disk. Nothing was overwritten; please try again in a moment.", { name: input.name });
  });
}

/** Makes a new note. A note that is already there is never touched. */
export async function createNote(place: NotesPlace, name: string, text: string): Promise<NoteRecord> {
  if (/[:*?"<>|#^[\]]/.test(name)) throw new GuardrailError('A note’s name can’t hold any of these: : * ? " < > | # ^ [ ]', { name });
  const { file, exists } = await noteFile(place, name);
  if (exists) throw new ConflictError("There is already a note with this name", { name });
  await mkdir(path.dirname(file), { recursive: true });
  try { await writeFile(file, text, { encoding: "utf8", flag: "wx" }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new ConflictError("There is already a note with this name", { name }); throw error; }
  return { name, text, clash: null };
}

/** Where a note lies on this computer, for handing it to another program. */
export async function locateNote(place: NotesPlace, name: string): Promise<string> {
  const { file, exists } = await noteFile(place, name);
  if (!exists) throw new NotFoundError("Note", name);
  return file;
}

export async function listNoteVersions(place: NotesPlace, name: string): Promise<NoteVersion[]> {
  const { file } = await noteFile(place, name);
  return (await versionIds(versionsFolder(place, file))).map((id) => ({ id, at: timeOf(id) }));
}

export async function readNoteVersion(place: NotesPlace, name: string, id: string): Promise<string> {
  if (!versionId.test(id)) throw new NotFoundError("Version", id);
  const { file } = await noteFile(place, name);
  const text = await readFile(path.join(versionsFolder(place, file), `${id}.md`), "utf8").catch(() => null);
  if (text === null) throw new NotFoundError("Version", id);
  return text;
}
