import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DialogueNodeRecord, MutationResult, ProjectSnapshot, SceneRecord, StoryboardItemRecord } from "@reed/core";
import { formatStoryboardSeconds, storyboardPace, type StoryboardPictureSlot } from "@reed/schema";
import type { PromptRequest } from "./app.js";
import type { MutationName } from "./contract.js";
import { dropPlacement, filmPosition, filmTimeline, lineMatches, picturePath, plainText, shownSlot, subtitleAt, subtitlePieces, type FilmCut } from "./storyboard-logic.js";

export interface StoryboardFocus { sceneId: string | null; part: string | null; }
interface StoryboardPart { name: string; items: StoryboardItemRecord[]; }
interface ScriptLine { node: DialogueNodeRecord; speaker: string; text: string; conversation: string; }
type ItemChanges = Partial<Pick<StoryboardItemRecord, "part" | "label" | "title" | "description" | "camera" | "lensMm" | "gameView" | "seconds" | "sound" | "startsWhen" | "endsWhen" | "lineIds" | "shownPicture">>;

const commonLenses = [18, 24, 28, 35, 50, 75, 100];
const emptyItems: StoryboardItemRecord[] = [];

function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function isStale(error: unknown): boolean { return errorMessage(error).includes("Stale write"); }

export function storyboardParts(items: readonly StoryboardItemRecord[]): StoryboardPart[] {
  const parts: StoryboardPart[] = [];
  for (const item of items) {
    const last = parts.at(-1);
    if (last?.name === item.part) last.items.push(item);
    else parts.push({ name: item.part, items: [item] });
  }
  return parts;
}

function lengthLabel(item: StoryboardItemRecord): string {
  if (item.seconds === null) return item.kind === "play" ? "no length yet" : "same moment";
  return item.kind === "play" ? `~${formatStoryboardSeconds(item.seconds)}` : `${item.seconds} s`;
}

function cameraLabel(item: StoryboardItemRecord): string {
  const lens = item.gameView ? "Game camera" : item.lensMm ? `${item.lensMm} mm` : "";
  return [lens, item.camera].filter(Boolean).join(" · ") || "No camera yet";
}

// Pictures are named by their content, so a path always means the same image.
const pictureCache = new Map<string, Promise<string>>();
function loadPicture(root: string, path: string): Promise<string> {
  const key = `${root}\u001f${path}`;
  const cached = pictureCache.get(key);
  if (cached) return cached;
  const loading = window.reed.getStoryboardPicture(path);
  loading.catch(() => pictureCache.delete(key));
  pictureCache.set(key, loading);
  if (pictureCache.size > 200) pictureCache.delete(pictureCache.keys().next().value ?? "");
  return loading;
}

function Picture({ root, path, alt, children }: { root: string; path: string | null; alt: string; children?: React.ReactNode }) {
  const [loaded, setLoaded] = useState<{ path: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!path) return;
    let current = true;
    loadPicture(root, path).then((url) => { if (current) setLoaded({ path, url }); }, () => { if (current) setLoaded({ path, url: null }); });
    return () => { current = false; };
  }, [path, root]);
  if (!path) return <>{children}</>;
  if (loaded?.path !== path) return <span className="storyboard-loading">Loading picture…</span>;
  return loaded.url ? <img src={loaded.url} alt={alt} draggable={false} /> : <span className="storyboard-loading">The picture file is missing from the storyboard folder</span>;
}

function shownPicture(item: StoryboardItemRecord): string | null {
  const slot = shownSlot(item);
  return slot && picturePath(item, slot);
}

/** Text that saves itself after a pause or when the field is left, and takes over outside changes while it is not being edited. */
function DraftField({ label, value, rows, type = "text", quiet = false, placeholder, onSave }: { label: string; value: string; rows?: number; type?: "text" | "number"; quiet?: boolean; placeholder?: string; onSave(value: string): void }) {
  const [draft, setDraft] = useState(value);
  const known = useRef(value);
  const sent = useRef<string | null>(null);
  const save = useRef(onSave);
  save.current = onSave;
  useEffect(() => {
    const previous = known.current;
    known.current = value;
    sent.current = null;
    setDraft((current) => current === previous ? value : current);
  }, [value]);
  const commit = useCallback((next: string) => {
    if (next === known.current || next === sent.current) return;
    sent.current = next;
    save.current(next);
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => commit(draft), 900);
    return () => window.clearTimeout(timer);
  }, [commit, draft]);
  const shared = { value: draft, placeholder, className: quiet ? "storyboard-quiet" : undefined, "aria-label": quiet ? label : undefined, title: quiet ? label : undefined, onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(event.target.value), onBlur: () => commit(draft) };
  const field = rows ? <textarea rows={rows} {...shared} /> : <input type={type} min={type === "number" ? 0 : undefined} step={type === "number" ? "any" : undefined} {...shared} />;
  return quiet ? field : <label>{label}{field}</label>;
}

function StoryboardCard({ item, root, lines, selected, dragging, dropSide, onSelect, onEnlarge, onDragStart, onDragEnd, onDragOverCard, onDropCard, onPictureFile }: {
  item: StoryboardItemRecord; root: string; lines: ScriptLine[]; selected: boolean; dragging: boolean; dropSide: "before" | "after" | null;
  onSelect(): void; onEnlarge(slot: StoryboardPictureSlot): void; onDragStart(): void; onDragEnd(): void; onDragOverCard(side: "before" | "after"): void; onDropCard(side: "before" | "after"): void; onPictureFile(file: File): void;
}) {
  const [fileOver, setFileOver] = useState(false);
  const side = (event: React.DragEvent<HTMLElement>) => { const box = event.currentTarget.getBoundingClientRect(); return dropPlacement(event.clientX, box.left, box.width); };
  const hasFile = (event: React.DragEvent) => event.dataTransfer.types.includes("Files");
  const heading = item.kind === "play" ? `Play block ${item.label}, ${item.title || "no name yet"}` : `Shot ${item.label}`;
  const slot = shownSlot(item);
  return <article className={`storyboard-card ${item.kind} ${selected ? "selected" : ""} ${dragging ? "dragging" : ""} ${fileOver ? "file-over" : ""} ${dropSide ? `drop-${dropSide}` : ""}`} draggable
    onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", item.label); onDragStart(); }} onDragEnd={onDragEnd}
    onDragOver={(event) => { event.preventDefault(); if (hasFile(event)) setFileOver(true); else onDragOverCard(side(event)); }} onDragLeave={() => setFileOver(false)}
    onDrop={(event) => { event.preventDefault(); event.stopPropagation(); setFileOver(false); const file = event.dataTransfer.files[0]; if (file) onPictureFile(file); else onDropCard(side(event)); }}>
    <button type="button" className="storyboard-open" aria-pressed={selected} aria-label={`${heading}, ${lengthLabel(item)}`} onClick={onSelect} />
    {slot && <button type="button" className="storyboard-enlarge" title="See it larger" aria-label={`See the picture of ${item.label} larger`} onClick={() => onEnlarge(slot)} />}
    <div className="storyboard-picture"><Picture root={root} path={shownPicture(item)} alt="">{item.kind === "play"
      ? <span className="storyboard-play"><small>Play</small><strong>{item.title || "What does the player do?"}</strong><span>{item.description}</span></span>
      : <span className="storyboard-empty">No picture yet<small>Drop one here</small></span>}</Picture></div>
    <header><b>{item.label}</b><span>{item.kind === "play" ? "played, not watched" : cameraLabel(item)}</span><time>{lengthLabel(item)}</time></header>
    {item.kind === "shot" ? <>
      {item.description && <p>{item.description}</p>}
      {lines.map((line) => <p className="storyboard-said" key={line.node.lineId}><b>{line.speaker || "No speaker"}</b>{plainText(line.text) || "No text in this language"}</p>)}
      {item.lineIds.length === 0 && <p className="storyboard-silent">No words in this shot</p>}
    </> : <>
      {item.startsWhen && <p>Starts when: {item.startsWhen}</p>}
      {item.endsWhen && <p>Ends when: {item.endsWhen}</p>}
      {shownPicture(item) && <p><b>{item.title}</b> {item.description}</p>}
    </>}
  </article>;
}

function useMenu() {
  const [open, setOpen] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!holder.current?.contains(event.target as Node)) setOpen(false); };
    window.addEventListener("pointerdown", outside);
    return () => window.removeEventListener("pointerdown", outside);
  }, [open]);
  return { open, setOpen, holder };
}

/** Everything about a shot that is needed now and then: its picture files, its name, its place, and deleting it. */
function ItemMenu({ item, partNames, first, last, onRename, onPart, onNewPart, onMove, onPicture, onDelete }: {
  item: StoryboardItemRecord; partNames: string[]; first: boolean; last: boolean;
  onRename(): void; onPart(part: string): void; onNewPart(): void; onMove(direction: -1 | 1): void; onPicture(slot: StoryboardPictureSlot, source: "choose" | null): void; onDelete(): void;
}) {
  const { open, setOpen, holder } = useMenu();
  const slot = shownSlot(item);
  const slotName = slot === "drawing" ? "drawing" : "picture";
  const run = (action: () => void) => () => { setOpen(false); action(); };
  return <div className="storyboard-menu" ref={holder} onKeyDown={(event) => { if (open && event.key === "Escape") { event.stopPropagation(); setOpen(false); holder.current?.querySelector("button")?.focus(); } }}>
    <button type="button" className="storyboard-icon" aria-label={`More for ${item.label}`} aria-expanded={open} onClick={() => setOpen(!open)}>⋯</button>
    {open && <div className="workspace-menu">
      {slot && <div className="workspace-menu-section"><button type="button" onClick={run(() => onPicture(slot, "choose"))}>Replace the {slotName}…</button><button type="button" onClick={run(() => onPicture(slot, null))}>Take the {slotName} off</button></div>}
      <div className="workspace-menu-section"><button type="button" onClick={run(onRename)}>Rename {item.label}…</button><button type="button" disabled={first} onClick={run(() => onMove(-1))}>Move earlier</button><button type="button" disabled={last} onClick={run(() => onMove(1))}>Move later</button></div>
      <div className="workspace-menu-section"><span className="workspace-menu-label">Move to</span>{partNames.filter((name) => name !== item.part).map((name) => <button type="button" key={name} onClick={run(() => onPart(name))}>{name || "Shots"}</button>)}<button type="button" onClick={run(onNewPart)}>New part…</button></div>
      <div className="workspace-menu-section"><button type="button" className="storyboard-delete" onClick={run(onDelete)}>Delete {item.label}…</button></div>
    </div>}
  </div>;
}

/** The picture of a shot across the panel. The two names under it switch between picture and drawing, or bring in the missing one. */
function PanelPicture({ item, root, onPicture, onShow, onEnlarge }: { item: StoryboardItemRecord; root: string; onPicture(slot: StoryboardPictureSlot, source: File | "choose"): void; onShow(slot: StoryboardPictureSlot): void; onEnlarge(slot: StoryboardPictureSlot): void }) {
  const shown = shownSlot(item);
  const drop = (slot: StoryboardPictureSlot) => ({
    onDragOver: (event: React.DragEvent) => event.preventDefault(),
    onDrop: (event: React.DragEvent) => { event.preventDefault(); event.stopPropagation(); const file = event.dataTransfer.files[0]; if (file) onPicture(slot, file); },
  });
  return <div className={`storyboard-panel-picture ${shown ? "" : "none"}`}>
    <button type="button" className="storyboard-panel-image" aria-label={shown ? "See it larger" : "Choose a picture"} onClick={() => { if (shown) onEnlarge(shown); else onPicture("picture", "choose"); }} {...drop(shown ?? "picture")}>
      <Picture root={root} path={shownPicture(item)} alt=""><span>Drop a picture here, or click to choose one</span></Picture>
    </button>
    <div>{(["picture", "drawing"] as const).map((slot) => { const name = slot === "picture" ? "Picture" : "Drawing"; const there = picturePath(item, slot) !== null; return !shown && slot === "picture" ? null : <button type="button" key={slot} aria-pressed={shown === slot} onClick={() => { if (there) onShow(slot); else onPicture(slot, "choose"); }} {...drop(slot)}>{there ? name : `+ ${name}`}</button>; })}</div>
  </div>;
}

function languageName(code: string): string {
  try { return new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? code; } catch { return code; }
}

function LineRow({ lineId, line, languages, open, onToggle, onText, onGraph, onRemove }: { lineId: string; line: ScriptLine | undefined; languages: string[]; open: boolean; onToggle(): void; onText(language: string, text: string, before: string): void; onGraph(): void; onRemove(): void }) {
  const locked = line?.node.lineStatus === "final";
  const textIn = (language: string) => line?.node.texts.find((entry) => entry.language === language)?.text ?? "";
  return <li className={open ? "open" : ""}>
    <button type="button" className="storyboard-line" aria-expanded={open} onClick={onToggle}><b>{line ? line.speaker || "No speaker" : "Missing line"}</b>{!open && <span>{line ? plainText(line.text) || "No text in this language" : "This line is no longer in the script."}</span>}</button>
    {open && <div className="storyboard-line-more">
      {line && (locked ? <><p>{plainText(line.text)}</p><p className="storyboard-hint">This line is final. Change it in Graph.</p></> : languages.map((language) => <DraftField key={language} label={languageName(language)} rows={1} value={textIn(language)} onSave={(text) => onText(language, text, textIn(language))} />))}
      <div>{line && <button type="button" onClick={onGraph}>Show in Graph</button>}<button type="button" onClick={onRemove}>Remove from shot</button></div>
      <code>{lineId}</code>
    </div>}
  </li>;
}

/** Finds a line by its words, speaker, or conversation. Lines that no shot has yet come first. */
function LinePicker({ item, items, script, onAdd }: { item: StoryboardItemRecord; items: StoryboardItemRecord[]; script: Map<string, ScriptLine>; onAdd(lineId: string): void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const free = [...script.values()].filter((line) => !item.lineIds.includes(line.node.lineId));
  if (!open) return free.length > 0 ? <button type="button" className="storyboard-add-line" onClick={() => setOpen(true)}>+ Add a line</button> : null;
  const shotOf = (lineId: string) => items.find((candidate) => candidate.lineIds.includes(lineId))?.label;
  const found = free.filter((line) => lineMatches(line, query)).map((line) => ({ line, shot: shotOf(line.node.lineId) })).sort((left, right) => Number(left.shot !== undefined) - Number(right.shot !== undefined));
  return <div className="storyboard-picker" onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setOpen(false); } }}>
    <div><input autoFocus type="search" aria-label="Find a line" placeholder="Find a line by its words or speaker" value={query} onChange={(event) => setQuery(event.target.value)} /><button type="button" onClick={() => { setOpen(false); setQuery(""); }}>Done</button></div>
    <ul>{found.map(({ line, shot }) => <li key={line.node.lineId}><button type="button" onClick={() => onAdd(line.node.lineId)}><b>{line.speaker || "No speaker"}</b>{plainText(line.text) || line.node.lineId}<small>{line.conversation}{shot ? `, already in ${shot}` : ""}</small></button></li>)}</ul>
    {found.length === 0 && <p className="storyboard-hint">No line fits.</p>}
  </div>;
}

function StoryboardInspector({ item, items, root, script, languages, open, error, onSave, onMove, onRename, onDelete, onPicture, onEnlarge, onText, onOpenLine, onNewPart, onClose }: {
  item: StoryboardItemRecord | null; items: StoryboardItemRecord[]; root: string; script: Map<string, ScriptLine>; languages: string[]; open: boolean; error: string;
  onSave(changes: ItemChanges): void; onMove(direction: -1 | 1): void; onRename(): void; onDelete(): void; onPicture(slot: StoryboardPictureSlot, source: File | "choose" | null): void; onEnlarge(slot: StoryboardPictureSlot): void;
  onText(line: ScriptLine, language: string, text: string, before: string): void; onOpenLine(lineId: string): void; onNewPart(): void; onClose(): void;
}) {
  const [openLine, setOpenLine] = useState<string | null>(null);
  const close = <button type="button" className="storyboard-icon" aria-label="Close inspector" onClick={onClose}>×</button>;
  if (!item) return <aside id="line-inspector" className={`inspector storyboard-inspector ${open ? "panel-open" : ""}`}><header className="storyboard-panel-head"><span>Storyboard</span>{close}</header><div className="panel-empty">Select a shot or a play block to see and change it here.</div>{error && <div className="error-banner" role="alert">{error}</div>}</aside>;
  const play = item.kind === "play";
  const position = items.findIndex((candidate) => candidate.id === item.id);
  const lensValue = item.gameView ? "game" : item.lensMm === null ? "" : String(item.lensMm);
  const lenses = item.lensMm !== null && !commonLenses.includes(item.lensMm) ? [...commonLenses, item.lensMm].sort((left, right) => left - right) : commonLenses;
  const saveSeconds = (value: string) => { const seconds = value.trim() === "" ? null : Number(value); if (seconds === null || Number.isFinite(seconds)) onSave({ seconds }); };
  return <aside id="line-inspector" className={`inspector storyboard-inspector ${open ? "panel-open" : ""}`}>
    <header className="storyboard-panel-head"><b>{item.label}</b><span>{item.part || (play ? "Play block" : "Shot")}</span>
      <ItemMenu item={item} partNames={storyboardParts(items).map((part) => part.name)} first={position <= 0} last={position >= items.length - 1} onRename={onRename} onPart={(part) => onSave({ part })} onNewPart={onNewPart} onMove={onMove} onPicture={onPicture} onDelete={onDelete} />{close}</header>
    {error && <div className="error-banner" role="alert">{error}</div>}
    <PanelPicture item={item} root={root} onPicture={onPicture} onShow={(slot) => onSave({ shownPicture: slot })} onEnlarge={onEnlarge} />
    <section className="storyboard-facts" key={item.id}>
      {play && <DraftField quiet label="Name" placeholder="Name this play block" value={item.title} onSave={(title) => onSave({ title })} />}
      <DraftField quiet label={play ? "What the player does" : "What we see"} placeholder={play ? "What does the player do?" : "What do we see?"} rows={1} value={item.description} onSave={(description) => onSave({ description })} />
      <div className="storyboard-chips">
        <span title={play ? "A guess until the scene can be played" : "Leave it empty when the shot happens at the same moment as something else"}>{play && "~"}<DraftField quiet label="Seconds" type="number" placeholder="–" value={item.seconds === null ? "" : String(item.seconds)} onSave={saveSeconds} />s</span>
        {!play && <><select className="storyboard-quiet" aria-label="Lens" title="Lens" value={lensValue} onChange={(event) => { const value = event.target.value; onSave(value === "game" ? { gameView: true } : { gameView: false, lensMm: value ? Number(value) : null }); }}><option value="">Lens</option><option value="game">Game camera</option>{lenses.map((lens) => <option key={lens} value={lens}>{lens} mm</option>)}</select>
          <DraftField quiet label="Camera" placeholder="Camera" value={item.camera} onSave={(camera) => onSave({ camera })} /></>}
      </div>
      {play && <><div className="storyboard-fact"><span>Starts</span><DraftField quiet label="Starts when" placeholder="when…" rows={1} value={item.startsWhen} onSave={(startsWhen) => onSave({ startsWhen })} /></div>
        <div className="storyboard-fact"><span>Ends</span><DraftField quiet label="Ends when" placeholder="when…" rows={1} value={item.endsWhen} onSave={(endsWhen) => onSave({ endsWhen })} /></div></>}
      <div className="storyboard-fact"><span aria-hidden="true">♪</span><DraftField quiet label="Sound" placeholder="Sound" rows={1} value={item.sound} onSave={(sound) => onSave({ sound })} /></div>
    </section>
    <section className="storyboard-lines" aria-label={play ? "Lines heard while playing" : "Lines said in this shot"} key={`${item.id}-lines`}>
      {item.lineIds.length > 0 && <ul>{item.lineIds.map((lineId) => { const line = script.get(lineId); return <LineRow key={lineId} lineId={lineId} line={line} languages={languages} open={openLine === lineId} onToggle={() => setOpenLine(openLine === lineId ? null : lineId)} onText={(language, text, before) => { if (line) onText(line, language, text, before); }} onGraph={() => onOpenLine(lineId)} onRemove={() => onSave({ lineIds: item.lineIds.filter((candidate) => candidate !== lineId) })} />; })}</ul>}
      {script.size === 0 && <p className="storyboard-hint">This scene has no lines yet. Write them in Graph.</p>}
      <LinePicker item={item} items={items} script={script} onAdd={(lineId) => onSave({ lineIds: [...item.lineIds, lineId] })} />
    </section>
  </aside>;
}

function PaceBar({ items, sceneName, focusPart, onPart }: { items: StoryboardItemRecord[]; sceneName: string; focusPart: string | null; onPart(part: string): void }) {
  const pace = useMemo(() => storyboardPace(items), [items]);
  const longest = pace.longestWatch;
  return <section className="storyboard-pace" aria-label={`Pace of ${sceneName}`}>
    <header><h3>Pace of the whole scene</h3><span><i className="watch" aria-hidden="true" />Watch {formatStoryboardSeconds(pace.watchSeconds)}</span><span><i className="play" aria-hidden="true" />Play ~{formatStoryboardSeconds(pace.playSeconds)}</span>{longest && <em>Longest stretch without play: {formatStoryboardSeconds(longest.seconds)}</em>}</header>
    <div className="storyboard-pace-bar">{pace.segments.map((segment, index) => {
      if (segment.seconds === 0) return null;
      const time = segment.kind === "play" ? `~${formatStoryboardSeconds(segment.seconds)}` : formatStoryboardSeconds(segment.seconds);
      const name = segment.title || (segment.kind === "play" ? "Play" : "Shots");
      const inLongest = longest !== null && index >= longest.firstSegment && index <= longest.lastSegment;
      return <button type="button" key={segment.itemIds[0]} className={`${segment.kind === "play" ? "play" : "watch"} ${focusPart === null || focusPart === segment.part ? "here" : ""} ${inLongest ? `longest ${index === longest.firstSegment ? "first" : ""} ${index === longest.lastSegment ? "last" : ""}` : ""}`} style={{ flexGrow: Math.max(segment.seconds, 1) }} title={`${name}, ${segment.kind === "play" ? "played" : "watched"}, ${time}`} onClick={() => onPart(segment.part)}><b>{name}</b><span>{time}</span></button>;
    })}</div>
  </section>;
}

/** One picture as large as the window, with the words that belong to it. The arrows go on to the next shot that has a picture. */
function LargePicture({ item, slot, items, root, lines, onShow, onClose }: { item: StoryboardItemRecord; slot: StoryboardPictureSlot; items: StoryboardItemRecord[]; root: string; lines: ScriptLine[]; onShow(item: StoryboardItemRecord, slot: StoryboardPictureSlot): void; onClose(): void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => { const dialog = dialogRef.current; if (dialog && !dialog.open) dialog.showModal(); return () => { if (dialog?.open) dialog.close(); }; }, []);
  const pictured = items.filter((candidate) => shownSlot(candidate) !== null || candidate.id === item.id);
  const position = pictured.findIndex((candidate) => candidate.id === item.id);
  const neighbour = (step: -1 | 1) => pictured[position + step];
  const go = (step: -1 | 1) => { const target = neighbour(step); if (target) onShow(target, shownSlot(target) ?? "picture"); };
  const other = slot === "picture" ? "drawing" : "picture";
  return <dialog ref={dialogRef} className="storyboard-film storyboard-large" aria-label={`Picture of ${item.label}, large`} onCancel={(event) => { event.preventDefault(); onClose(); }}
    onKeyDown={(event) => { if (event.key === "ArrowLeft") { event.preventDefault(); go(-1); } else if (event.key === "ArrowRight") { event.preventDefault(); go(1); } else if (event.key === "Escape") event.stopPropagation(); }}>
    <button type="button" className="storyboard-film-frame" aria-label="Close the large picture" onClick={onClose}><Picture root={root} path={picturePath(item, slot)} alt={item.description} /></button>
    <footer><button type="button" aria-label="Previous picture" disabled={!neighbour(-1)} onClick={() => go(-1)}>←</button><button type="button" aria-label="Next picture" disabled={!neighbour(1)} onClick={() => go(1)}>→</button>
      <strong>{item.label}</strong><p>{item.kind === "play" && item.title ? `${item.title}. ` : ""}{item.description}{lines.map((line) => <q key={line.node.lineId}><b>{line.speaker}</b> {plainText(line.text)}</q>)}</p>
      {picturePath(item, other) && <button type="button" onClick={() => onShow(item, other)}>{other === "drawing" ? "Your drawing" : "Picture"}</button>}<button type="button" onClick={onClose}>Close</button></footer>
  </dialog>;
}

function FilmPlayer({ items, root, title, script, onClose }: { items: StoryboardItemRecord[]; root: string; title: string; script: Map<string, ScriptLine>; onClose(): void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cuts = useMemo<Array<FilmCut<StoryboardItemRecord>>>(() => filmTimeline(items), [items]);
  const total = cuts.at(-1)?.end ?? 0;
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(true);
  useEffect(() => { const dialog = dialogRef.current; if (dialog && !dialog.open) dialog.showModal(); return () => { if (dialog?.open) dialog.close(); }; }, []);
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    let previous = performance.now();
    const tick = (now: number) => { const step = (now - previous) / 1_000; previous = now; setTime((value) => Math.min(total, value + step)); frame = window.requestAnimationFrame(tick); };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [playing, total]);
  useEffect(() => { if (time >= total) setPlaying(false); }, [time, total]);
  // The next picture is read before its cut, so it is there on time.
  const index = filmPosition(cuts, time);
  const cut = cuts[index];
  const next = cuts[index + 1]?.item;
  const nextPath = next ? shownPicture(next) : null;
  useEffect(() => { if (nextPath) void loadPicture(root, nextPath).catch(() => undefined); }, [nextPath, root]);
  if (!cut) return null;
  const spoken = cut.item.lineIds.flatMap((lineId) => { const line = script.get(lineId); return line?.text ? subtitlePieces(line.text).map((text) => ({ speaker: line.speaker, text })) : []; });
  const line = subtitleAt(spoken, time - cut.start, cut.end - cut.start);
  const jump = (step: -1 | 1) => { const target = step < 0 && time - cut.start > 1 ? index : index + step; setTime(cuts[Math.max(0, target)]?.start ?? total); };
  const toggle = () => { if (time >= total) { setTime(0); setPlaying(true); } else setPlaying((value) => !value); };
  return <dialog ref={dialogRef} className="storyboard-film" aria-label={`${title}, played as a film`} onCancel={(event) => { event.preventDefault(); onClose(); }}
    onKeyDown={(event) => { if (event.key === "ArrowLeft") { event.preventDefault(); jump(-1); } else if (event.key === "ArrowRight") { event.preventDefault(); jump(1); } else if (event.key === " ") { event.preventDefault(); toggle(); } else if (event.key === "Escape") event.stopPropagation(); }}>
    <div className={`storyboard-film-frame ${cut.item.kind}`}><Picture root={root} path={shownPicture(cut.item)} alt="">{cut.item.kind === "play"
      ? <span className="storyboard-play"><small>Play {cut.item.seconds !== null && `~${formatStoryboardSeconds(cut.item.seconds)}`}</small><strong>{cut.item.title || cut.item.label}</strong><span>{cut.item.description}</span></span>
      : <span className="storyboard-empty">{cut.item.description || `Shot ${cut.item.label}`}</span>}</Picture>
      {line && <p className="storyboard-subtitle"><b>{line.speaker}</b>{line.text}</p>}</div>
    <footer><button type="button" aria-label="Previous shot" onClick={() => jump(-1)}>←</button><button type="button" className="primary" onClick={toggle}>{time >= total ? "Play again" : playing ? "Pause" : "Play"}</button><button type="button" aria-label="Next shot" onClick={() => jump(1)}>→</button>
      <strong>{cut.item.label}</strong><span>{cut.item.sound || cut.item.camera}</span>
      <input type="range" aria-label="Time" min={0} max={total} step={0.1} value={time} onChange={(event) => { setPlaying(false); setTime(Number(event.target.value)); }} />
      <time>{formatStoryboardSeconds(Math.floor(time))} / {formatStoryboardSeconds(total)}</time><button type="button" onClick={onClose}>Close</button></footer>
  </dialog>;
}

export function StoryboardWorkspace({ snapshot, root, scene, focus, language, reference, prompt, refresh, inspectorOpen, onInspector, onFocus, onOpenLine }: {
  snapshot: ProjectSnapshot; root: string; scene: SceneRecord | null; focus: StoryboardFocus; language: string; reference: string; prompt: PromptRequest; refresh(): Promise<void>;
  inspectorOpen: boolean; onInspector(open: boolean): void; onFocus(focus: StoryboardFocus): void; onOpenLine(lineId: string): void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [printed, setPrinted] = useState<string | null>(null);
  const [filming, setFilming] = useState(false);
  const [enlarged, setEnlarged] = useState<{ id: string; slot: StoryboardPictureSlot } | null>(null);
  const [arrived, setArrived] = useState("");
  const [fetching, setFetching] = useState(false);
  const [dragged, setDragged] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; side: "before" | "after" } | null>(null);
  const items = useMemo(() => scene ? (snapshot.storyboard ?? emptyItems).filter((item) => item.sceneId === scene.id) : emptyItems, [scene, snapshot.storyboard]);
  const script = useMemo(() => {
    const names = new Map(snapshot.characters.map((character) => [character.id, character.displayNames[language] || character.name]));
    const lines = new Map<string, ScriptLine>();
    for (const conversation of snapshot.conversations) {
      if (conversation.sceneId !== scene?.id) continue;
      for (const node of conversation.nodes) if (node.kind === "line" || node.kind === "choice") lines.set(node.lineId, { node, conversation: conversation.title, speaker: node.speakerCharacterId ? names.get(node.speakerCharacterId) ?? "" : "", text: node.texts.find((entry) => entry.language === language)?.text ?? "" });
    }
    return lines;
  }, [language, scene?.id, snapshot.characters, snapshot.conversations]);

  const version = useRef(snapshot.project.version);
  useEffect(() => { version.current = Math.max(version.current, snapshot.project.version); }, [snapshot.project.version]);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const saveText = (line: ScriptLine, lineLanguage: string, text: string, before: string) => {
    const run = async () => {
      try {
        setError("");
        const conversation = await window.reed.getConversation(line.node.conversationId);
        const node = conversation.nodes.find((candidate) => candidate.lineId === line.node.lineId);
        if (!node || (node.texts.find((entry) => entry.language === lineLanguage)?.text ?? "") !== before) throw new Error("This line changed outside the window, so nothing was overwritten. Please look at it and try again.");
        await window.reed.mutate("setNodeText", { lineId: line.node.lineId, language: lineLanguage, text, expectedVersion: conversation.version, source: "human" });
      } catch (failure) { setError(errorMessage(failure)); }
      finally { await refresh(); }
    };
    queue.current = queue.current.then(run, run);
  };
  /** Runs one change after the other, each against the version the last one left behind. */
  const mutate = useCallback(<T,>(name: MutationName, input: Record<string, unknown>, stillTrue?: (current: ProjectSnapshot) => boolean): Promise<T | null> => {
    const send = async () => {
      const result = await window.reed.mutate(name, { ...input, expectedVersion: version.current, source: "human" }) as MutationResult<T>;
      version.current = result.version;
      return result.value;
    };
    const run = async (): Promise<T | null> => {
      try {
        setError("");
        try { return await send(); }
        catch (failure) {
          if (!isStale(failure)) throw failure;
          // Something else in the project changed meanwhile. Go on only if what this edit started from is untouched.
          const latest = await window.reed.getBootstrap();
          if (!latest) throw failure;
          version.current = latest.snapshot.project.version;
          if (!stillTrue?.(latest.snapshot)) throw new Error("This changed outside the window, so nothing was overwritten. Please look at it and try again.");
          return await send();
        }
      } catch (failure) { setError(errorMessage(failure)); return null; }
      finally { await refresh(); }
    };
    const next = queue.current.then(run, run);
    queue.current = next;
    return next;
  }, [refresh]);

  // A file that misses a card must not replace the whole window.
  useEffect(() => {
    const ignore = (event: DragEvent) => event.preventDefault();
    window.addEventListener("dragover", ignore); window.addEventListener("drop", ignore);
    return () => { window.removeEventListener("dragover", ignore); window.removeEventListener("drop", ignore); };
  }, []);

  if (!scene) return <main className="workspace"><div className="workspace-empty">Create a scene in Beats, then lay out its shots here.</div></main>;
  const parts = storyboardParts(items);
  const focusedPart = focus.part !== null && parts.some((part) => part.name === focus.part) ? focus.part : null;
  const visibleParts = focusedPart === null ? parts : parts.filter((part) => part.name === focusedPart);
  const visible = visibleParts.flatMap((part) => part.items);
  const pace = storyboardPace(visible);
  const selected = items.find((item) => item.id === selectedId) ?? null;
  // What the writer types wins over an older change to the same field; history keeps both. A list of lines is only replaced if it is still the one on screen.
  const saveItem = (item: StoryboardItemRecord, changes: ItemChanges) => void mutate("updateStoryboardItem", { id: item.id, ...changes }, (current) => {
    const latest = current.storyboard?.find((candidate) => candidate.id === item.id);
    return latest !== undefined && (changes.lineIds === undefined || latest.lineIds.join() === item.lineIds.join());
  });
  const large = enlarged && items.find((item) => item.id === enlarged.id);
  const enlarge = (item: StoryboardItemRecord, slot: StoryboardPictureSlot) => { setSelectedId(item.id); setEnlarged({ id: item.id, slot }); };
  const linesOf = (item: StoryboardItemRecord) => item.lineIds.flatMap((lineId) => script.get(lineId) ?? []);
  const select = (id: string) => { setSelectedId(id); onInspector(true); };
  const add = async (kind: "shot" | "play") => {
    const position = selected ? items.indexOf(selected) : -1;
    const following = selected ? items[position + 1] : undefined;
    const part = selected?.part ?? focusedPart ?? undefined;
    const added = await mutate<StoryboardItemRecord>("addStoryboardItem", { sceneId: scene.id, kind, part, beforeId: following?.part === part ? following?.id : undefined }, () => true);
    if (added) select(added.id);
  };
  const setPicture = async (item: StoryboardItemRecord, slot: StoryboardPictureSlot, source: File | "choose" | null) => {
    const filePath = source === "choose" ? await window.reed.chooseStoryboardPicture() : source === null ? null : window.reed.getDroppedFilePath(source);
    if (source !== null && !filePath) { if (source !== "choose") setError("Drop a PNG or JPEG file from Finder. Pictures dragged out of a web page have no file."); return; }
    await mutate("setStoryboardPicture", { id: item.id, slot, filePath }, () => true);
  };
  const place = (id: string, target: StoryboardItemRecord, side: "before" | "after") => {
    if (id === target.id) return;
    const rest = items.filter((item) => item.id !== id);
    const following = rest[rest.findIndex((item) => item.id === target.id) + 1];
    const beforeId = side === "before" ? target.id : following?.part === target.part ? following.id : null;
    void mutate("moveStoryboardItem", { id, beforeId, part: target.part });
  };
  const step = (item: StoryboardItemRecord, direction: -1 | 1) => { const neighbour = items[items.indexOf(item) + direction]; if (!neighbour) return; place(item.id, neighbour, neighbour.part === item.part ? (direction < 0 ? "before" : "after") : (direction < 0 ? "after" : "before")); };
  const rename = async (item: StoryboardItemRecord) => { const label = await prompt({ title: `Rename ${item.label}`, label: "Label", description: "The short name people use for it, such as B4.", defaultValue: item.label, confirmLabel: "Save name" }); if (label?.trim() && label.trim() !== item.label) saveItem(item, { label: label.trim() }); };
  const renamePart = async (part: string) => { const name = await prompt({ title: "Name this part", label: "Part name", defaultValue: part, confirmLabel: "Save name" }); if (name !== null && name.trim() !== part && await mutate("updateStoryboardPart", { sceneId: scene.id, part, name }) && focus.part === part) onFocus({ sceneId: scene.id, part: name.trim() }); };
  const movePart = (index: number, direction: -1 | 1) => { const beforePart = direction < 0 ? parts[index - 1]?.name : parts[index + 2]?.name ?? null; if (beforePart !== undefined) void mutate("updateStoryboardPart", { sceneId: scene.id, part: parts[index]?.name, beforePart }); };
  const newPart = async (item: StoryboardItemRecord) => { const name = await prompt({ title: "Start a new part", label: "Part name", description: `${item.label} becomes its first ${item.kind === "play" ? "play block" : "shot"}.`, confirmLabel: "Create part" }); if (name?.trim()) { saveItem(item, { part: name.trim() }); if (focus.part !== null) onFocus({ sceneId: scene.id, part: name.trim() }); } };
  const remove = async (item: StoryboardItemRecord) => { if (window.confirm(`Delete ${item.kind === "play" ? "play block" : "shot"} ${item.label}? Its pictures stay in the storyboard folder, and the lines stay in the script.`)) { await mutate("deleteStoryboardItem", { id: item.id, confirmation: item.label }); setSelectedId(null); } };
  const print = async () => { try { setError(""); setPrinted((await window.reed.export("storyboard-sheets", { sceneId: scene.id, language }) as { pdfPath: string }).pdfPath); } catch (failure) { setError(errorMessage(failure)); } };
  const fetchDrawings = async () => {
    setFetching(true); setError(""); setArrived("");
    try {
      const { added, unknown } = await window.reed.takeInStoryboardDrawings();
      await refresh();
      setArrived([
        added.length === 0 ? "No new drawings from the tablet." : `New ${added.length === 1 ? "drawing" : "drawings"} for ${added.join(", ")}.`,
        unknown > 0 && `${unknown} ${unknown === 1 ? "drawing belongs to a shot" : "drawings belong to shots"} this project no longer has.`,
      ].filter(Boolean).join(" "));
    } catch (failure) { setError(errorMessage(failure)); } finally { setFetching(false); }
  };
  const shots = visible.filter((item) => item.kind === "shot").length;
  const played = visible.length - shots;
  const summary = [shots && `${shots} ${shots === 1 ? "shot" : "shots"}, ${formatStoryboardSeconds(pace.watchSeconds)} to watch`, played && `${played} play ${played === 1 ? "block" : "blocks"}, ~${formatStoryboardSeconds(pace.playSeconds)}`].filter(Boolean).join(" · ");

  return <><main className="workspace storyboard"><div className="storyboard-head"><h2>{focusedPart ?? scene.name}</h2><span>{summary}</span><div><button type="button" onClick={() => void add("shot")}>+ Shot</button><button type="button" onClick={() => void add("play")}>+ Play</button><button type="button" disabled={visible.length === 0} onClick={() => setFilming(true)}>▶ Play as film</button><button type="button" disabled={items.length === 0} onClick={() => void print()}>Print sheets</button>{snapshot.project.pullRequestProvider === "github" && items.length > 0 && <button type="button" disabled={fetching} title="Bring in what was drawn in Reed on a tablet" onClick={() => void fetchDrawings()}>{fetching ? "Looking…" : "Get drawings"}</button>}</div></div>
    {arrived && <div className="storyboard-printed" role="status"><span>{arrived}</span><button type="button" aria-label="Dismiss" onClick={() => setArrived("")}>×</button></div>}
    {printed && <div className="storyboard-printed" role="status"><span>The sheets are ready, with an empty box beside each picture to draw in.</span><button type="button" onClick={() => void window.reed.revealInFinder(printed)}>Show in Finder</button><button type="button" aria-label="Dismiss" onClick={() => setPrinted(null)}>×</button></div>}
    {error && !inspectorOpen && <div className="error-banner" role="alert">{error}</div>}
    <div className="storyboard-strip">{items.length === 0 && <div className="workspace-empty">No shots yet. Add a shot for what the player watches, and a play block for what the player does.</div>}
      {visibleParts.map((part) => { const index = parts.indexOf(part); return <section key={part.name} aria-label={part.name || "Shots"}>{focusedPart === null && (parts.length > 1 || part.name) && <header className="storyboard-part"><h3>{part.name || "Shots"}</h3><button type="button" onClick={() => void renamePart(part.name)}>Rename</button><button type="button" aria-label={`Move ${part.name || "Shots"} earlier`} disabled={index === 0} onClick={() => movePart(index, -1)}>↑</button><button type="button" aria-label={`Move ${part.name || "Shots"} later`} disabled={index === parts.length - 1} onClick={() => movePart(index, 1)}>↓</button></header>}
        <div className="storyboard-grid">{part.items.map((item) => <StoryboardCard key={item.id} item={item} root={root} lines={linesOf(item)} selected={selected?.id === item.id} dragging={dragged === item.id} dropSide={dragged && dragged !== item.id && dropTarget?.id === item.id ? dropTarget.side : null}
          onSelect={() => select(item.id)} onEnlarge={(slot) => enlarge(item, slot)} onDragStart={() => setDragged(item.id)} onDragEnd={() => { setDragged(null); setDropTarget(null); }} onDragOverCard={(side) => { if (dropTarget?.id !== item.id || dropTarget.side !== side) setDropTarget({ id: item.id, side }); }}
          onDropCard={(side) => { if (dragged) place(dragged, item, side); setDragged(null); setDropTarget(null); }} onPictureFile={(file) => { setSelectedId(item.id); void setPicture(item, "picture", file); }} />)}</div></section>; })}</div>
    {items.length > 0 && <PaceBar items={items} sceneName={scene.name} focusPart={focusedPart} onPart={(part) => onFocus({ sceneId: scene.id, part: focusedPart === part ? null : part })} />}
  </main>
    <StoryboardInspector item={selected} items={items} root={root} script={script} languages={[...new Set([language, reference])]} open={inspectorOpen} error={error} onSave={(changes) => { if (selected) saveItem(selected, changes); }} onMove={(direction) => { if (selected) step(selected, direction); }} onRename={() => { if (selected) void rename(selected); }} onDelete={() => { if (selected) void remove(selected); }} onPicture={(slot, source) => { if (selected) void setPicture(selected, slot, source); }} onEnlarge={(slot) => { if (selected) enlarge(selected, slot); }} onText={saveText} onOpenLine={onOpenLine} onNewPart={() => { if (selected) void newPart(selected); }} onClose={() => onInspector(false)} />
    {large && enlarged && <LargePicture item={large} slot={enlarged.slot} items={visible} root={root} lines={linesOf(large)} onShow={enlarge} onClose={() => setEnlarged(null)} />}
    {filming && <FilmPlayer items={visible} root={root} title={focusedPart ?? scene.name} script={script} onClose={() => setFilming(false)} />}</>;
}
