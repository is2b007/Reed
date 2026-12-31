import React, { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import type { NoteVersion, SceneRecord } from "@reed/core";
import { findNote, noteSection, noteTarget, splitNote } from "@reed/schema";
import type { PromptRequest } from "./app.js";
import type { NotesState } from "./contract.js";
import { NoteDesk, caretInSource, differingWords, newNoteName, type ClashChoice } from "./note-desk.js";
import { NoteBlockView, NoteText, type NoteLinks } from "./note-view.js";
import { errorMessage, useMenu } from "./storyboard-shared.js";

const LOOK_AGAIN_MS = 1_500;
const PICKER_ROWS = 60;

let known: { root: string; state: NotesState } | null = null;
/** The notes folder of this project. The list is read again whenever the writer comes back to Reed. */
function useNotes(root: string, onError: (error: unknown) => void) {
  const [state, setState] = useState<NotesState | null>(known?.root === root ? known.state : null);
  const put = useCallback((next: NotesState) => { known = { root, state: next }; setState(next); }, [root]);
  const read = useCallback(() => window.reed.getNotes().then(put, onError), [onError, put]);
  useEffect(() => {
    void read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [read]);
  const choose = useCallback(async () => { try { const next = await window.reed.chooseNotesFolder(); if (next) put(next); } catch (error) { onError(error); } }, [onError, put]);
  return { state, read, choose };
}

function useDesk(name: string): NoteDesk {
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const desk = useMemo(() => new NoteDesk(window.reed, name, redraw), [name]);
  useEffect(() => {
    void desk.look();
    const timer = window.setInterval(() => void desk.look(), LOOK_AGAIN_MS);
    const save = () => void desk.save();
    window.addEventListener("beforeunload", save);
    return () => { window.clearInterval(timer); window.removeEventListener("beforeunload", save); desk.leave(); };
  }, [desk]);
  return desk;
}

function clickedBefore(event: React.MouseEvent<HTMLElement>): string | null {
  const range = document.caretRangeFromPoint(event.clientX, event.clientY);
  if (!range || !event.currentTarget.contains(range.startContainer)) return null;
  const before = document.createRange();
  before.setStart(event.currentTarget, 0);
  before.setEnd(range.startContainer, range.startOffset);
  return before.toString();
}

/** The paragraph being written, in Markdown, exactly as it stands in the file. */
function Writing({ desk, onStep, onDone }: { desk: NoteDesk; onStep(direction: -1 | 1): void; onDone(): void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [caret] = useState(desk.editing?.caret ?? 0);
  useLayoutEffect(() => { const area = field.current; if (!area) return; area.focus({ preventScroll: true }); area.setSelectionRange(caret, caret); area.scrollIntoView({ block: "nearest" }); }, [caret]);
  return <textarea ref={field} className="note-writing" rows={1} aria-label="Write in this paragraph" value={(desk.editing?.text ?? "").replace(/\r\n/g, "\n")} onChange={(event) => desk.type(event.target.value)}
    onBlur={() => { if (document.activeElement === field.current) void desk.save(); else desk.close(); }}
    onKeyDown={(event) => {
      const { selectionStart, selectionEnd, value } = event.currentTarget;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onDone(); }
      else if (event.key === "ArrowUp" && selectionEnd === 0) { event.preventDefault(); onStep(-1); }
      else if (event.key === "ArrowDown" && selectionStart === value.length) { event.preventDefault(); onStep(1); }
    }} />;
}

function NotePage({ desk, part, earlierParts, shotId, links }: { desk: NoteDesk; part: string | null; earlierParts: string[]; shotId: string | null; links: NoteLinks }) {
  const page = useRef<HTMLDivElement>(null);
  const opened = useRef(0);
  const refocus = useRef<number | null>(null);
  const { editing, text } = desk;
  const whole = useMemo(() => splitNote(text), [text]);
  const before = editing ? splitNote(editing.before) : whole;
  const after = editing ? splitNote(editing.after) : [];
  const section = part ? noteSection(whole, part) : null;
  const start = section?.start ?? -1;
  const found = start >= 0;
  const place = useRef({ start, writing: false });
  place.current = { start, writing: editing !== null };
  // Goes to the words about the chosen shot, but never pulls the page away from somebody who is writing.
  useEffect(() => {
    if (!found || place.current.writing) return;
    const block = page.current?.querySelector<HTMLElement>(`[data-block="${place.current.start}"]`);
    if (block) page.current?.scrollTo({ top: block.offsetTop - 28, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [found, part, shotId]);
  const open = (index: number, caret: number) => { opened.current += 1; desk.open(index, caret); };
  /** Opens a block beside the one being written. Closing that one can change how many blocks stand before the others, so those after it are counted from the end. */
  const openAt = (at: { index: number } | { fromEnd: number }, caretIn: (source: string) => number) => {
    desk.close();
    const blocks = splitNote(desk.text);
    const index = "index" in at ? at.index : blocks.length - at.fromEnd;
    const block = blocks[index];
    if (block && block.kind !== "properties") open(index, caretIn(block.text));
  };
  const done = () => { refocus.current = before.length; desk.close(); };
  useLayoutEffect(() => {
    if (refocus.current === null || editing) return;
    page.current?.querySelector<HTMLElement>(`[data-block="${refocus.current}"]`)?.focus({ preventScroll: true });
    refocus.current = null;
  });
  const step = (direction: -1 | 1) => {
    if (direction < 0) { if (before.some((block) => block.text && block.kind !== "properties")) openAt({ index: before.length - 1 }, (source) => source.length); return; }
    const next = after.findIndex((block) => block.text);
    if (next >= 0) openAt({ fromEnd: after.length - next }, () => 0);
  };
  const row = (block: (typeof before)[number], key: string, at: { index: number } | { fromEnd: number }, index: number) => {
    if (!block.text) return null;
    if (block.kind === "properties") return <NoteBlockView key={key} block={block} links={links} />;
    const here = section !== null && index >= section.start && index < section.end;
    return <div key={key} data-block={index} className={`note-block ${here ? "here" : ""}`} tabIndex={0}
      onClick={(event) => {
        if ((event.target as HTMLElement).closest("button, summary") || (!editing && window.getSelection()?.isCollapsed === false)) return;
        const words = clickedBefore(event);
        openAt(at, (source) => words === null ? source.length : caretInSource(source, words));
      }}
      onKeyDown={(event) => { if (event.key === "Enter" && event.target === event.currentTarget) { event.preventDefault(); openAt(at, (source) => source.length); } }}><NoteBlockView block={block} links={links} /></div>;
  };
  const written = whole.length - after.filter((block) => block.text).length;
  const empty = !editing && whole.every((block) => !block.text || block.kind === "properties");
  return <>
    {part && !section && !editing && !empty && <div className="note-missing-part"><span>Nothing about “{part}” in this note yet.</span><button type="button" onClick={() => { opened.current += 1; desk.offer(part, earlierParts); }}>Write about it</button></div>}
    <div className="note-page" ref={page} onMouseDown={(event) => { if (editing && !(event.target as HTMLElement).closest("textarea")) event.preventDefault(); }} onClick={(event) => { if (event.target === event.currentTarget) desk.close(); }}>
      {before.map((block, index) => row(block, `${index}`, { index }, index))}
      {editing && <Writing key={`writing-${opened.current}`} desk={desk} onStep={step} onDone={done} />}
      {after.filter((block) => block.text).map((block, index, rest) => row(block, `after-${rest.length - index}`, { fromEnd: rest.length - index }, written + index))}
      {empty && <button type="button" onClick={() => { opened.current += 1; desk.offer(part ?? "Story", []); }}>Start writing</button>}
    </div>
  </>;
}

/** The same paragraph changed here and in the file: both versions side by side, and the writer picks. */
function Question({ desk }: { desk: NoteDesk }) {
  const parts = desk.question ?? [];
  const clashes = parts.filter((part) => part.kind === "clash");
  const [choices, setChoices] = useState<ClashChoice[]>([]);
  const [busy, setBusy] = useState(false);
  const index = choices.length;
  const clash = clashes[index];
  if (!clash) return null;
  const choose = async (choice: ClashChoice) => {
    const next = [...choices, choice];
    if (next.length < clashes.length) { setChoices(next); return; }
    setBusy(true);
    await desk.settle(next);
    setBusy(false); setChoices([]);
  };
  const time = desk.clash ? new Date(desk.clash.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
  const version = (text: string, other: string) => { const [before, changed, after] = differingWords(text.trim(), other.trim()); return text.trim() ? <p>{before}<mark>{changed}</mark>{after}</p> : <p><em>Deleted</em></p>; };
  return <section className="note-question" role="alert">
    <h3>This paragraph changed in both places{clashes.length > 1 ? ` (${index + 1} of ${clashes.length})` : ""}</h3>
    <div><div><b>Here in Reed, {time}</b>{version(clash.mine, clash.theirs)}</div><div><b>In the file</b>{version(clash.theirs, clash.mine)}</div></div>
    <footer><button type="button" className="primary" disabled={busy} onClick={() => void choose("mine")}>Keep Reed’s</button><button type="button" disabled={busy} onClick={() => void choose("theirs")}>Take the file’s</button><button type="button" disabled={busy} onClick={() => void choose("both")}>Keep both</button></footer>
    <small>Whatever you pick, the other version stays under “Earlier versions”.</small>
  </section>;
}

function Versions({ desk, links, onClose, onError }: { desk: NoteDesk; links: NoteLinks; onClose(): void; onError(error: unknown): void }) {
  const [versions, setVersions] = useState<NoteVersion[] | null>(null);
  const [shown, setShown] = useState<{ version: NoteVersion; text: string } | null>(null);
  useEffect(() => { window.reed.listNoteVersions(desk.name).then(setVersions, onError); }, [desk, onError]);
  const label = (version: NoteVersion) => new Date(version.at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  const show = async (version: NoteVersion) => { try { setShown({ version, text: await window.reed.readNoteVersion(desk.name, version.id) }); } catch (error) { onError(error); } };
  return <div className="note-page note-versions"><header><button type="button" onClick={() => { if (shown) setShown(null); else onClose(); }}>← {shown ? "Earlier versions" : "Back to the note"}</button>
    {shown && <button type="button" className="primary" onClick={() => void desk.replace(shown.text).then(onClose)}>Bring this one back</button>}</header>
    {shown ? <><h3>{label(shown.version)}</h3><NoteText text={shown.text} links={links} /></>
      : versions?.length === 0 ? <p>None yet. Reed keeps the version before each change it makes, at most one every ten minutes while you write.</p>
      : <ul>{versions?.map((version) => <li key={version.id}><button type="button" onClick={() => void show(version)}>{label(version)}</button></li>)}</ul>}
  </div>;
}

function OpenNote({ name, notes, part, earlierParts, shotId, onFollow, onBack, onPick, onFolder, onError }: {
  name: string; notes: NotesState; part: string | null; earlierParts: string[]; shotId: string | null; onFollow(name: string): void; onBack: (() => void) | null; onPick(): void; onFolder(): void; onError(error: unknown): void;
}) {
  const desk = useDesk(name);
  const menu = useMenu();
  const [versions, setVersions] = useState(false);
  const links = useMemo<NoteLinks>(() => ({ exists: (target) => findNote(target, notes.notes) !== null, follow: (target) => { const found = findNote(target, notes.notes); if (found) onFollow(found); } }), [notes.notes, onFollow]);
  const run = (action: () => void) => () => { menu.setOpen(false); action(); };
  const openOutside = () => void desk.save().then(() => window.reed.openNote(name)).catch(onError);
  const again = async () => { try { desk.returned(await window.reed.createNote(name, desk.text)); } catch (error) { onError(error); } };
  return <>
    <div className="note-bar">{onBack && <button type="button" className="storyboard-icon" aria-label="Back to the scene’s note" onClick={onBack}>←</button>}<span title={name}>{name.split("/").at(-1)}</span>
      <button type="button" className="note-outside" onClick={openOutside}>{notes.obsidian ? "Open in Obsidian" : "Open the file"}</button>
      <div className="storyboard-menu" ref={menu.holder}><button type="button" className="storyboard-icon" aria-label="More for this note" aria-expanded={menu.open} onClick={() => menu.setOpen(!menu.open)}>⋯</button>{menu.open && <div className="workspace-menu"><div className="workspace-menu-section"><button type="button" onClick={run(() => setVersions(true))}>Earlier versions</button><button type="button" onClick={run(onPick)}>Link another note…</button><button type="button" onClick={run(onFolder)}>Change the notes folder…</button></div></div>}</div></div>
    {desk.problem && <div className="error-banner" role="alert">{desk.problem}</div>}
    {desk.gone && <div className="note-missing-part" role="alert"><span>This note was moved, renamed, or deleted outside Reed.</span>{desk.text && <button type="button" onClick={() => void again()}>Put it back</button>}<button type="button" onClick={onPick}>Link another note</button></div>}
    {versions ? <Versions desk={desk} links={links} onClose={() => setVersions(false)} onError={onError} />
      : desk.question ? <><Question key={desk.clash?.at} desk={desk} /><div className="note-page"><NoteText text={desk.text} links={links} /></div></>
      : desk.loaded && <NotePage desk={desk} part={part} earlierParts={earlierParts} shotId={shotId} links={links} />}
  </>;
}

function NotePicker({ notes, suggested, prompt, onPick, onCancel, onError }: { notes: string[]; suggested: string; prompt: PromptRequest; onPick(name: string): void; onCancel: (() => void) | null; onError(error: unknown): void }) {
  const [query, setQuery] = useState("");
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matching = notes.filter((name) => words.every((word) => name.toLowerCase().includes(word)));
  const create = async () => {
    const name = await prompt({ title: "New note", label: "Name", description: "With its folder in front, separated by slashes.", defaultValue: suggested, confirmLabel: "Create note" });
    if (!name?.trim()) return;
    try { onPick((await window.reed.createNote(noteTarget(name), "")).name); } catch (error) { onError(error); }
  };
  return <div className="note-picker"><input autoFocus={onCancel !== null} type="search" aria-label="Find a note" placeholder="Find a note by its name" value={query} onChange={(event) => setQuery(event.target.value)} />
    <ul>{matching.slice(0, PICKER_ROWS).map((name) => <li key={name}><button type="button" onClick={() => onPick(name)}><b>{name.split("/").at(-1)}</b><small>{name.split("/").slice(0, -1).join("/")}</small></button></li>)}</ul>
    {matching.length > PICKER_ROWS && <p className="storyboard-hint">{matching.length - PICKER_ROWS} more. Type a word of the name.</p>}
    {matching.length === 0 && <p className="storyboard-hint">No note fits.</p>}
    <footer><button type="button" onClick={() => void create()}>New note…</button>{onCancel && <button type="button" onClick={onCancel}>Cancel</button>}</footer>
  </div>;
}

/** The scene's story note beside its shots: the writer's own file, opened where it tells the chosen shot. */
export function NotePanel({ scene, references, root, part, partNames, shotId, tabs, open, prompt, onLink }: {
  scene: SceneRecord; references: string[]; root: string; part: string | null; partNames: string[]; shotId: string | null; tabs: React.ReactNode; open: boolean; prompt: PromptRequest; onLink(name: string): Promise<void>;
}) {
  const [error, setError] = useState("");
  const [picking, setPicking] = useState(false);
  const [trail, setTrail] = useState<string[]>([]);
  const report = useCallback((failure: unknown) => setError(errorMessage(failure)), []);
  const { state, read, choose } = useNotes(root, report);
  const own = state && findNote(scene.beatRef, state.notes);
  const name = trail.at(-1) ?? own;
  const follow = useCallback((next: string) => setTrail((current) => [...current, next]), []);
  const others = state ? references.flatMap((reference) => findNote(reference, state.notes) ?? []) : [];
  const pick = (chosen: string) => { setPicking(false); setTrail([]); setError(""); void onLink(chosen).then(read); };
  const content = () => {
    if (!state) return null;
    if (!state.folder) return <div className="note-setup"><p>Read and write this scene’s story note here, beside its shots. It stays the same file, so you can go on with it in Obsidian or any other program.</p><button type="button" className="primary" onClick={() => void choose()}>Choose the folder of your notes</button></div>;
    if (picking || !name) return <>{!picking && <p className="note-setup">{scene.beatRef ? `There is no note called “${noteTarget(scene.beatRef)}” in your notes folder. Which one tells this scene?` : "Which note tells this scene?"}</p>}
      <NotePicker notes={state.notes} suggested={newNoteName(scene.name, others)} prompt={prompt} onPick={pick} onCancel={picking ? () => setPicking(false) : null} onError={report} />
      {!picking && <button type="button" className="note-folder" onClick={() => void choose()}>Change the notes folder…</button>}</>;
    return <OpenNote key={name} name={name} notes={state} part={trail.length > 0 ? null : part} earlierParts={part === null ? [] : partNames.slice(0, partNames.indexOf(part))} shotId={shotId} onFollow={follow} onBack={trail.length > 0 ? () => setTrail((current) => current.slice(0, -1)) : null} onPick={() => setPicking(true)} onFolder={() => void choose()} onError={report} />;
  };
  return <aside id="line-inspector" className={`inspector storyboard-inspector note-panel ${open ? "panel-open" : ""}`}>{tabs}{error && <div className="error-banner" role="alert">{error}<button type="button" aria-label="Dismiss" onClick={() => setError("")}>×</button></div>}{content()}</aside>;
}
