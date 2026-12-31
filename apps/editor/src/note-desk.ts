import type { NoteClash, NoteRecord, SaveNoteResult } from "@reed/core";
import { addNoteSection, keepBoth, mergeNotes, mergedText, splitNote, type NotePart } from "@reed/schema";

export interface NoteFiles {
  readNote(name: string): Promise<NoteRecord | null>;
  saveNote(input: { name: string; base: string; text: string; settled?: boolean }): Promise<SaveNoteResult>;
}
/** One paragraph being written in, with the rest of the note untouched around it. */
export interface NoteEditing { before: string; text: string; after: string; caret: number; }
export type ClashChoice = "mine" | "theirs" | "both";
const TYPING_PAUSE_MS = 900;

/** One open note: what is on screen, what the file says as far as we know, and bringing the two together. */
export class NoteDesk {
  editing: NoteEditing | null = null;
  clash: NoteClash | null = null;
  /** The file is no longer there. What was on screen stays. */
  gone = false;
  loaded = false;
  problem = "";
  private shown = "";
  private base = "";
  /** A place for new words that nobody has written in yet, and the note without it. */
  private offered: { text: string; note: string } | null = null;
  private saving: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private closed = false;

  constructor(private readonly files: NoteFiles, readonly name: string, private readonly onChange: () => void) {}

  /** The whole note with the paragraph as it is being written. */
  get text(): string {
    if (!this.editing) return this.shown;
    if (this.offered && this.editing.text === this.offered.text) return this.offered.note;
    return this.editing.before + this.editing.text + this.editing.after;
  }

  /** The open question, paragraph by paragraph, or null when there is none. */
  get question(): NotePart[] | null { return this.clash && mergeNotes(this.clash.base, this.clash.mine, this.shown); }

  /** Looks at the file again and takes over what changed there, unless words of ours still have to be saved. */
  async look(): Promise<void> {
    if (this.saving) return;
    // Words that could not be saved are tried again.
    if (this.loaded && this.text !== this.base) { if (this.problem) await this.save(); return; }
    const before = this.text;
    try {
      const note = await this.files.readNote(this.name);
      if (this.closed || this.saving || (this.loaded && this.text !== before)) return;
      if (!note) { if (!this.gone || !this.loaded) { this.gone = true; this.loaded = true; this.onChange(); } return; }
      const news = !this.loaded || this.gone || note.text !== this.base || note.clash?.at !== this.clash?.at;
      if (!news) return;
      this.loaded = true; this.gone = false; this.problem = ""; this.clash = note.clash; this.base = note.text;
      if (note.clash) this.editing = null;
      this.show(note.text);
      this.onChange();
      const parts = this.question;
      const settled = parts && mergedText(parts);
      if (settled !== null) await this.write(settled, true);
    } catch (error) { this.fail(error); }
  }

  /** Opens a paragraph for writing. */
  open(index: number, caret: number): void {
    this.close();
    if (this.clash || this.gone) return;
    const blocks = splitNote(this.shown);
    const block = blocks[index];
    if (!block || block.kind === "properties") return;
    const join = (from: number, to: number) => blocks.slice(from, to).map((one) => one.text + one.gap).join("");
    this.editing = { before: join(0, index), text: block.text, after: block.gap + join(index + 1, blocks.length), caret };
    this.onChange();
  }

  /** Opens an empty place for a part the note doesn't tell yet. It only becomes part of the note once something is written there. */
  offer(part: string, earlierParts: readonly string[]): void {
    this.close();
    if (this.clash || this.gone) return;
    const place = addNoteSection(this.shown, part, earlierParts);
    this.offered = { text: place.text, note: this.shown };
    this.editing = { ...place, caret: place.text.length };
    this.onChange();
  }

  type(text: string): void {
    if (!this.editing) return;
    this.editing = { ...this.editing, text: this.base.includes("\r\n") ? text.replace(/\r?\n/g, "\r\n") : text };
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.save(), TYPING_PAUSE_MS);
    this.onChange();
  }

  /** Ends the writing in one paragraph and saves it. */
  close(): void {
    const { editing } = this;
    if (!editing) return;
    const emptied = !editing.text.trim() && !this.offered;
    this.shown = emptied ? editing.before + editing.after.replace(/^(\r?\n)+/, "") : this.text;
    this.editing = null;
    this.offered = null;
    this.onChange();
    void this.save();
  }

  /** Saves until the file says what the screen says. */
  save(): Promise<void> {
    clearTimeout(this.timer);
    if (this.saving) return this.saving;
    if (!this.loaded || this.gone || this.clash || this.text === this.base) return Promise.resolve();
    const run = async () => {
      while (!this.gone && !this.clash && this.text !== this.base) {
        const sent = this.text;
        const result = await this.files.saveNote({ name: this.name, base: this.base, text: sent });
        this.take(sent, result);
      }
    };
    return this.during(run);
  }

  settle(choices: readonly ClashChoice[]): Promise<void> {
    const parts = this.question;
    if (!parts) return Promise.resolve();
    let at = 0;
    return this.write(parts.map((part) => {
      if (part.kind === "same") return part.text;
      const choice = choices[at];
      at += 1;
      return choice === "mine" ? part.mine : choice === "theirs" ? part.theirs : keepBoth(part.mine, part.theirs);
    }).join(""), true);
  }

  /** Puts a whole note in place of the one on screen, such as an earlier version. */
  replace(text: string): Promise<void> { this.close(); return this.write(text, true); }

  /** The note is back, or was made again. */
  returned(note: NoteRecord): void { this.gone = false; this.clash = note.clash; this.base = note.text; this.show(note.text); this.onChange(); }

  /** Leaves the note. What was typed is still saved. */
  leave(): void { this.close(); this.closed = true; }

  private async write(text: string, settled: boolean): Promise<void> {
    await this.saving;
    await this.during(async () => { this.take(this.text, await this.files.saveNote({ name: this.name, base: this.base, text, settled }), true); });
  }

  private during(work: () => Promise<void>): Promise<void> {
    const saving = work().catch((error: unknown) => this.fail(error)).finally(() => { this.saving = null; });
    this.saving = saving;
    return saving;
  }

  private take(sent: string, result: SaveNoteResult, whole = false): void {
    this.problem = "";
    if (result.status === "gone") { this.shown = this.text; this.editing = null; this.offered = null; this.gone = true; this.onChange(); return; }
    const { note } = result;
    this.clash = note.clash;
    if (result.status === "clash" || whole) { this.editing = null; this.offered = null; this.base = note.text; this.show(note.text); this.onChange(); return; }
    const now = this.text;
    const next = now === sent ? note.text : mergedText(mergeNotes(sent, now, note.text));
    // What was typed since is measured against what was sent; if that can't be put together, the next save asks.
    this.base = next === null ? sent : note.text;
    if (next !== null) this.show(next);
    this.onChange();
  }

  /** Shows a newer text and keeps the open paragraph open where it stands now. */
  private show(next: string): void {
    const { editing } = this;
    if (!editing) { this.shown = next; return; }
    if (next === this.text) { if (this.offered) this.offered.note = next; return; }
    let at = -1;
    if (editing.text && !this.offered) for (let found = next.indexOf(editing.text); found >= 0; found = next.indexOf(editing.text, found + 1)) {
      if (at < 0 || Math.abs(found - editing.before.length) < Math.abs(at - editing.before.length)) at = found;
    }
    if (at < 0) { this.editing = null; this.offered = null; this.shown = next; return; }
    this.editing = { ...editing, before: next.slice(0, at), after: next.slice(at + editing.text.length) };
  }

  private fail(error: unknown): void { this.problem = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, "") : String(error); this.onChange(); }
}

/** Where in the Markdown the writer clicked, from the words before that point on screen. */
export function caretInSource(source: string, before: string): number {
  let at = 0;
  for (const letter of before.replace(/\s+/g, "")) {
    const next = source.indexOf(letter, at);
    if (next < 0) break;
    at = next + letter.length;
  }
  return before ? at : 0;
}

/** Splits a text into what stands the same at both ends of another one and the words between that differ. */
export function differingWords(text: string, other: string): [string, string, string] {
  const [words, others] = [text.split(/(?<=\s)/), other.split(/(?<=\s)/)];
  let start = 0;
  while (start < words.length && start < others.length && words[start] === others[start]) start += 1;
  let end = 0;
  while (end < words.length - start && end < others.length - start && words.at(-1 - end)?.trim() === others.at(-1 - end)?.trim()) end += 1;
  return [words.slice(0, start).join(""), words.slice(start, words.length - end).join(""), words.slice(words.length - end).join("")];
}

/** A file name for a scene's new note, beside the notes of the other scenes. */
export function newNoteName(sceneName: string, others: readonly string[]): string {
  const folder = others.at(-1)?.split("/").slice(0, -1).join("/") ?? "";
  const name = sceneName.replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "") || "New note";
  return folder ? `${folder}/${name}` : name;
}
