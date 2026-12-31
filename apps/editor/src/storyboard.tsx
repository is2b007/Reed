import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ConversationGraph, FaceMark, FacePictureRecord, MutationResult, ProjectSnapshot, SceneRecord, StoryboardItemRecord, VoiceRecord } from "@reed/core";
import { formatStoryboardSeconds, storyboardPace, type StoryboardPictureSlot } from "@reed/schema";
import type { PromptRequest } from "./app.js";
import type { MutationName } from "./contract.js";
import { ShotFaces, faceBook } from "./faces.js";
import { FilmPlayer, type FilmScene } from "./film.js";
import { NotePanel } from "./notes.js";
import { LooseLines, ScriptRow, TalkCard, VoiceButton, sceneTalks, type ScriptActions, type Talk } from "./scene-script.js";
import { dropPlacement, faceMoments, facesAt, filmTimeline, lineMatches, type FaceMoment, picturePath, plainText, shownSlot } from "./storyboard-logic.js";
import { DraftField, Picture, cameraLabel, errorMessage, lengthLabel, shownPicture, useMenu, type ScriptLine, SubtitleField, languageName } from "./storyboard-shared.js";
import { useVoicePlayer } from "./voices.js";

/** What the page shows: a whole scene, one part of it, or what stands beside its shots. */
export interface StoryboardFocus { sceneId: string | null; part: string | null; beside?: "talks" | "loose"; }
interface StoryboardPart { name: string; items: StoryboardItemRecord[]; }
type ItemChanges = Partial<Pick<StoryboardItemRecord, "part" | "label" | "title" | "description" | "camera" | "lensMm" | "gameView" | "seconds" | "sound" | "startsWhen" | "endsWhen" | "lineIds" | "faces" | "shownPicture">>;

const commonLenses = [18, 24, 28, 35, 50, 75, 100];
const emptyItems: StoryboardItemRecord[] = [];

type SceneSide = "note" | "details";
const SIDE_KEY = "reed.scene-side";
function rememberedSide(): SceneSide | null { const side = window.localStorage.getItem(SIDE_KEY); return side === "note" || side === "details" ? side : null; }

/** What of a scene no shot or play block holds: whole talks, and single lines that were left behind. */
export function besideStoryboard(conversations: readonly ConversationGraph[], items: readonly StoryboardItemRecord[]): { talkIds: Set<string>; loose: string[] } {
  const placed = new Set(items.flatMap((item) => item.lineIds));
  const talkIds = new Set<string>();
  const loose: string[] = [];
  for (const conversation of conversations) {
    const lineIds = conversation.nodes.filter((node) => node.kind === "line" || node.kind === "choice").map((node) => node.lineId);
    if (!lineIds.some((lineId) => placed.has(lineId))) talkIds.add(conversation.id);
    else loose.push(...lineIds.filter((lineId) => !placed.has(lineId)));
  }
  return { talkIds, loose };
}

function sameFaces(left: FaceMark[] = [], right: FaceMark[] = []): boolean { return JSON.stringify(left) === JSON.stringify(right); }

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

function LineRow({ lineId, line, languages, open, playing, onToggle, onText, onVoice, onAddVoice, onGraph, onRemove }: { lineId: string; line: ScriptLine | undefined; languages: string[]; open: boolean; playing: boolean; onToggle(): void; onText(language: string, text: string, before: string): void; onVoice(): void; onAddVoice(source: File | "choose"): void; onGraph(): void; onRemove(): void }) {
  const locked = line?.node.lineStatus === "final";
  const textIn = (language: string) => line?.node.texts.find((entry) => entry.language === language)?.text ?? "";
  return <li className={open ? "open" : ""}>
    <button type="button" className="storyboard-line" aria-expanded={open} onClick={onToggle}><b>{line ? line.speaker || "No speaker" : "Missing line"}</b>{!open && <span>{line ? plainText(line.text) || "No text in this language" : "This line is no longer in the script."}</span>}</button>
    {open && <div className="storyboard-line-more">
      {line && (locked ? <><p>{plainText(line.text)}</p><p className="storyboard-hint">This line is final. Change it in Graph.</p></> : languages.map((language) => <div className="storyboard-language" key={language}><span>{languageName(language)}</span><SubtitleField label={languageName(language)} text={textIn(language)} placeholder="Not written yet" onSave={(text) => onText(language, text, textIn(language))} /></div>))}
      {line && <dl><dt>Voice</dt><dd><VoiceButton line={line} playing={playing} onPlay={onVoice} onAdd={onAddVoice} />{line.voice ? `${line.voice.seconds.toFixed(1)} s, ${line.node.voiceStatus === "rework" ? "older than the words" : line.node.voiceStatus}` : "None yet"}{line.voice && <button type="button" onClick={() => onAddVoice("choose")}>Replace…</button>}</dd>
        <dt>In the game</dt><dd>{line.conversation}, entry {line.node.entryNumericId}</dd><dt>File</dt><dd><code>{lineId}.wav</code></dd></dl>}
      <div>{line && <button type="button" onClick={onGraph}>Show in Graph</button>}<button type="button" onClick={onRemove}>Remove from shot</button></div>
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

function StoryboardInspector({ item, items, root, script, earlier, languages, open, error, playing, actions, tabs, onSave, onMove, onRename, onDelete, onPicture, onEnlarge, onText, onOpenLine, onNewPart }: {
  item: StoryboardItemRecord | null; items: StoryboardItemRecord[]; root: string; script: Map<string, ScriptLine>; earlier: ReadonlyMap<string, FaceMoment>; languages: string[]; open: boolean; error: string; playing: string | null; actions: ScriptActions; tabs: React.ReactNode;
  onSave(changes: ItemChanges): void; onMove(direction: -1 | 1): void; onRename(): void; onDelete(): void; onPicture(slot: StoryboardPictureSlot, source: File | "choose" | null): void; onEnlarge(slot: StoryboardPictureSlot): void;
  onText(line: ScriptLine, language: string, text: string, before: string): void; onOpenLine(lineId: string): void; onNewPart(): void;
}) {
  const [openLine, setOpenLine] = useState<string | null>(null);
  if (!item) return <aside id="line-inspector" className={`inspector storyboard-inspector ${open ? "panel-open" : ""}`}>{tabs}<div className="panel-empty">Select a shot or a play block to see and change it here.</div>{error && <div className="error-banner" role="alert">{error}</div>}</aside>;
  const play = item.kind === "play";
  const position = items.findIndex((candidate) => candidate.id === item.id);
  const cut = play ? undefined : filmTimeline([item], () => item.lineIds.flatMap((lineId) => script.get(lineId) ?? []))[0];
  const lensValue = item.gameView ? "game" : item.lensMm === null ? "" : String(item.lensMm);
  const lenses = item.lensMm !== null && !commonLenses.includes(item.lensMm) ? [...commonLenses, item.lensMm].sort((left, right) => left - right) : commonLenses;
  const saveSeconds = (value: string) => { const seconds = value.trim() === "" ? null : Number(value); if (seconds === null || Number.isFinite(seconds)) onSave({ seconds }); };
  return <aside id="line-inspector" className={`inspector storyboard-inspector ${open ? "panel-open" : ""}`}>{tabs}
    <header className="storyboard-panel-head"><b>{item.label}</b><span>{item.part || (play ? "Play block" : "Shot")}</span>
      <ItemMenu item={item} partNames={storyboardParts(items).map((part) => part.name)} first={position <= 0} last={position >= items.length - 1} onRename={onRename} onPart={(part) => onSave({ part })} onNewPart={onNewPart} onMove={onMove} onPicture={onPicture} onDelete={onDelete} /></header>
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
      {item.lineIds.length > 0 && <ul>{item.lineIds.map((lineId) => { const line = script.get(lineId); return <LineRow key={lineId} lineId={lineId} line={line} languages={languages} open={openLine === lineId} playing={playing === lineId} onVoice={() => { if (line) actions.onVoice(line); }} onAddVoice={(source) => { if (line) actions.onAddVoice(line, source); }} onToggle={() => setOpenLine(openLine === lineId ? null : lineId)} onText={(language, text, before) => { if (line) onText(line, language, text, before); }} onGraph={() => onOpenLine(lineId)} onRemove={() => onSave({ lineIds: item.lineIds.filter((candidate) => candidate !== lineId) })} />; })}</ul>}
      {script.size === 0 && <p className="storyboard-hint">This scene has no lines yet. Write them under a picture.</p>}
      <LinePicker item={item} items={items} script={script} onAdd={(lineId) => onSave({ lineIds: [...item.lineIds, lineId] })} />
    </section>
    {cut && <ShotFaces key={`${item.id}-faces`} cut={cut} earlier={earlier} faces={item.faces ?? []} book={actions.book} onShot={(faces) => onSave({ faces })} onLine={actions.onFaces} />}
  </aside>;
}

function PaceBar({ items, sceneName, focusPart, onPart, onPlay }: { items: StoryboardItemRecord[]; sceneName: string; focusPart: string | null; onPart(part: string): void; onPlay(): void }) {
  const pace = useMemo(() => storyboardPace(items), [items]);
  const longest = pace.longestWatch;
  return <section className="storyboard-pace" aria-label={`Pace of ${sceneName}`}>
    <button type="button" className="primary" onClick={onPlay}>▶ Play the scene</button>
    <div><header><h3>Pace</h3><span><i className="watch" aria-hidden="true" />Watch {formatStoryboardSeconds(pace.watchSeconds)}</span><span><i className="play" aria-hidden="true" />Play ~{formatStoryboardSeconds(pace.playSeconds)}</span>{longest && <em>Longest stretch without play: {formatStoryboardSeconds(longest.seconds)}</em>}</header>
    <div className="storyboard-pace-bar">{pace.segments.map((segment, index) => {
      if (segment.seconds === 0) return null;
      const time = segment.kind === "play" ? `~${formatStoryboardSeconds(segment.seconds)}` : formatStoryboardSeconds(segment.seconds);
      const name = segment.title || (segment.kind === "play" ? "Play" : "Shots");
      const inLongest = longest !== null && index >= longest.firstSegment && index <= longest.lastSegment;
      return <button type="button" key={segment.itemIds[0]} className={`${segment.kind === "play" ? "play" : "watch"} ${focusPart === null || focusPart === segment.part ? "here" : ""} ${inLongest ? `longest ${index === longest.firstSegment ? "first" : ""} ${index === longest.lastSegment ? "last" : ""}` : ""}`} style={{ flexGrow: Math.max(segment.seconds, 1) }} title={`${name}, ${segment.kind === "play" ? "played" : "watched"}, ${time}`} onClick={() => onPart(segment.part)}><b>{name}</b><span>{time}</span></button>;
    })}</div></div>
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

export function StoryboardWorkspace({ snapshot, voices, facePictures, root, scene, focus, language, reference, prompt, refresh, inspectorOpen, onInspector, onFocus, onOpenLine, onOpenTalk }: {
  snapshot: ProjectSnapshot; voices: VoiceRecord[]; facePictures: FacePictureRecord[]; root: string; scene: SceneRecord | null; focus: StoryboardFocus; language: string; reference: string; prompt: PromptRequest; refresh(): Promise<void>;
  inspectorOpen: boolean; onInspector(open: boolean): void; onFocus(focus: StoryboardFocus): void; onOpenLine(lineId: string): void; onOpenTalk(conversationId: string): void;
}) {
  const [view, setView] = useState<"script" | "pictures">("script");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [side, setSide] = useState<SceneSide>(() => rememberedSide() ?? (scene?.beatRef ? "note" : "details"));
  const [error, setError] = useState("");
  const [printed, setPrinted] = useState<string | null>(null);
  const [film, setFilm] = useState<{ title: string; scenes: FilmScene[]; startId: string | null } | null>(null);
  const menu = useMenu();
  const [enlarged, setEnlarged] = useState<{ id: string; slot: StoryboardPictureSlot } | null>(null);
  const [arrived, setArrived] = useState("");
  const [fetching, setFetching] = useState(false);
  const [dragged, setDragged] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ id: string; side: "before" | "after" } | null>(null);
  const items = useMemo(() => scene ? (snapshot.storyboard ?? emptyItems).filter((item) => item.sceneId === scene.id) : emptyItems, [scene, snapshot.storyboard]);
  const conversations = useMemo(() => snapshot.conversations.filter((conversation) => conversation.sceneId === scene?.id), [scene?.id, snapshot.conversations]);
  const names = useMemo(() => new Map(snapshot.characters.map((character) => [character.id, character.displayNames[language] || character.name])), [language, snapshot.characters]);
  const book = useMemo(() => faceBook(root, snapshot.characters, names, facePictures), [facePictures, names, root, snapshot.characters]);
  const script = useMemo(() => {
    const recorded = new Map<string, VoiceRecord[]>();
    for (const voice of voices) recorded.set(voice.lineId, [...(recorded.get(voice.lineId) ?? []), voice]);
    const lines = new Map<string, ScriptLine>();
    for (const conversation of conversations) for (const node of conversation.nodes) {
      if (node.kind !== "line" && node.kind !== "choice") continue;
      const textIn = (code: string) => node.texts.find((entry) => entry.language === code)?.text ?? "";
      const takes = recorded.get(node.lineId) ?? [];
      lines.set(node.lineId, { node, conversation: conversation.title, speaker: node.speakerCharacterId ? names.get(node.speakerCharacterId) ?? "" : "", text: textIn(language), spokenText: textIn(node.spokenLanguage), voice: takes.find((take) => take.language === node.spokenLanguage) ?? takes[0] ?? null });
    }
    return lines;
  }, [conversations, language, names, voices]);
  const talks = useMemo(() => sceneTalks(conversations, script), [conversations, script]);
  const beside = useMemo(() => besideStoryboard(conversations, items), [conversations, items]);
  const reportError = useCallback((failure: unknown) => setError(errorMessage(failure)), []);
  const voicePlayer = useVoicePlayer(root, reportError);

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
  const saveFaces = (line: ScriptLine, faces: FaceMark[]) => {
    const run = async () => {
      try {
        setError("");
        const conversation = await window.reed.getConversation(line.node.conversationId);
        const node = conversation.nodes.find((candidate) => candidate.lineId === line.node.lineId);
        if (!node || !sameFaces(node.faces, line.node.faces)) throw new Error("This line changed outside the window, so nothing was overwritten. Please look at it and try again.");
        await window.reed.mutate("updateNode", { lineId: line.node.lineId, faces, expectedVersion: conversation.version, source: "human" });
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

  if (!scene) return <main className="workspace"><div className="workspace-empty">Create the first beat with “+ Beat” on the left, then write its scene here.</div></main>;
  const parts = storyboardParts(items);
  const focusedPart = focus.part !== null && parts.some((part) => part.name === focus.part) ? focus.part : null;
  const visibleParts = focusedPart === null ? parts : parts.filter((part) => part.name === focusedPart);
  const visible = visibleParts.flatMap((part) => part.items);
  const pace = storyboardPace(visible);
  const selected = items.find((item) => item.id === selectedId) ?? null;
  // What the writer types wins over an older change to the same field; history keeps both. A list of lines is only replaced if it is still the one on screen.
  const saveItem = (item: StoryboardItemRecord, changes: ItemChanges) => void mutate("updateStoryboardItem", { id: item.id, ...changes }, (current) => {
    const latest = current.storyboard?.find((candidate) => candidate.id === item.id);
    return latest !== undefined && (changes.lineIds === undefined || latest.lineIds.join() === item.lineIds.join()) && (changes.faces === undefined || sameFaces(latest.faces, item.faces));
  });
  const mutateTalk = async (conversation: ConversationGraph, changes: { title?: string; description?: string }) => {
    try { setError(""); await window.reed.mutate("updateConversation", { id: conversation.id, ...changes, expectedVersion: conversation.version, source: "human" }); }
    catch (failure) { setError(isStale(failure) ? "This conversation changed outside the window, so nothing was overwritten. Please look at it and try again." : errorMessage(failure)); }
    finally { await refresh(); }
  };
  const actions: ScriptActions = {
    book,
    onFaces: saveFaces,
    onShotFaces: (item, faces) => saveItem(item, { faces }),
    onText: (line, text) => saveText(line, language, text, line.text),
    onVoice: (line) => { if (line.voice) void voicePlayer.toggle(line.voice); },
    onAddVoice: (line, source) => void (async () => {
      const filePath = source === "choose" ? await window.reed.chooseVoice() : window.reed.getDroppedFilePath(source);
      if (!filePath) return;
      try { setError(""); await window.reed.mutate("addVoice", { lineId: line.node.lineId, filePath, status: "recorded", source: "human" }); } catch (failure) { setError(errorMessage(failure)); } finally { await refresh(); }
    })(),
    onWrite: async (place, written) => {
      try { setError(""); await window.reed.mutate("writeLine", { ...place, text: written.text, language, ...(written.speakerId ? { speakerCharacterId: written.speakerId } : {}), source: "human" }); return null; }
      catch (failure) { return errorMessage(failure); }
      finally { await refresh(); }
    },
    onGraph: (conversationId, lineId) => { if (lineId) onOpenLine(lineId); else onOpenTalk(conversationId); },
    onRemove: (item, lineIds) => saveItem(item, { lineIds: item.lineIds.filter((lineId) => !lineIds.includes(lineId)) }),
    onPlace: (item, lineIds) => saveItem(item, { lineIds: [...item.lineIds, ...lineIds.filter((lineId) => !item.lineIds.includes(lineId))] }),
  };
  const large = enlarged && items.find((item) => item.id === enlarged.id);
  const enlarge = (item: StoryboardItemRecord, slot: StoryboardPictureSlot) => { setSelectedId(item.id); setEnlarged({ id: item.id, slot }); };
  const linesOf = (item: StoryboardItemRecord) => item.lineIds.flatMap((lineId) => script.get(lineId) ?? []);
  const select = (id: string) => { setSelectedId(id); onInspector(true); };
  const add = async (kind: "shot" | "play") => {
    const position = selected ? items.indexOf(selected) : -1;
    const following = selected ? items[position + 1] : undefined;
    const part = selected?.part ?? focusedPart ?? undefined;
    const added = await mutate<StoryboardItemRecord>("addStoryboardItem", { sceneId: scene.id, kind, part, beforeId: following?.part === part ? following?.id : undefined }, () => true);
    if (added) { setSide("details"); select(added.id); }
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
  const filmScenes = items.map((item): FilmScene => ({ id: item.id, kind: item.kind, label: item.label, part: item.part, title: item.title, description: item.description, seconds: item.seconds, picture: shownPicture(item), faces: item.faces, lines: linesOf(item) }));
  const earlier = selected ? facesAt(filmTimeline(items.slice(0, items.indexOf(selected)), linesOf).flatMap(faceMoments), Infinity) : new Map<string, FaceMoment>();
  const playScene = () => { voicePlayer.stop(); setFilm({ title: scene.name, scenes: filmScenes, startId: selected?.id ?? visible[0]?.id ?? null }); };
  const playTalk = (talk: Talk) => { voicePlayer.stop(); setFilm({ title: talk.title, startId: null, scenes: [{ id: talk.conversation.id, kind: "play", label: "", part: "", title: talk.title, description: talk.conversation.description, seconds: null, picture: null, lines: talk.lines }] }); };
  const addTalk = async () => {
    const title = await prompt({ title: "New conversation", label: "What is it about?", description: "A talk the player can have at any time, without a picture.", confirmLabel: "Create conversation" });
    if (!title?.trim()) return;
    if (await mutate("createConversation", { sceneId: scene.id, title: title.trim(), description: "" }, () => true)) onFocus({ sceneId: scene.id, part: null, beside: "talks" });
  };
  const renameTalk = async (talk: Talk) => { const title = await prompt({ title: "Rename this conversation", label: "Title", defaultValue: talk.conversation.title, confirmLabel: "Save name" }); if (title?.trim() && title.trim() !== talk.conversation.title) await mutateTalk(talk.conversation, { title: title.trim() }); };
  const freeTalks = talks.filter((talk) => beside.talkIds.has(talk.conversation.id));
  const looseLines = beside.loose.flatMap((lineId) => script.get(lineId) ?? []);
  const everything = focusedPart === null && !focus.beside;
  const blocks = items.filter((item) => item.kind === "play");
  const shots = visible.filter((item) => item.kind === "shot").length;
  const played = visible.length - shots;
  const summary = [shots && `${shots} ${shots === 1 ? "shot" : "shots"}, ${formatStoryboardSeconds(pace.watchSeconds)} to watch`, played && `${played} play ${played === 1 ? "block" : "blocks"}, ~${formatStoryboardSeconds(pace.playSeconds)}`].filter(Boolean).join(" · ");

  const title = focus.beside === "talks" ? "Conversations" : focus.beside === "loose" ? "Not placed yet" : focusedPart ?? scene.name;
  const partHead = (part: StoryboardPart) => { const index = parts.indexOf(part); return focusedPart === null && (parts.length > 1 || part.name) && <header className="storyboard-part"><h3>{part.name || "Shots"}</h3><small>{formatStoryboardSeconds(storyboardPace(part.items).watchSeconds)} to watch</small><button type="button" onClick={() => void renamePart(part.name)}>Rename</button><button type="button" aria-label={`Move ${part.name || "Shots"} earlier`} disabled={index === 0} onClick={() => movePart(index, -1)}>↑</button><button type="button" aria-label={`Move ${part.name || "Shots"} later`} disabled={index === parts.length - 1} onClick={() => movePart(index, 1)}>↓</button></header>; };
  const run = (action: () => void) => () => { menu.setOpen(false); action(); };
  const chooseSide = (next: SceneSide) => { window.localStorage.setItem(SIDE_KEY, next); setSide(next); };
  const tabs = <div className="scene-side-tabs"><div role="group" aria-label="Beside the scene">{([["note", "Story note"], ["details", "Shot details"]] as const).map(([name, label]) => <button type="button" key={name} aria-pressed={side === name} onClick={() => chooseSide(name)}>{label}</button>)}</div><button type="button" className="storyboard-icon" aria-label="Close inspector" onClick={() => onInspector(false)}>×</button></div>;
  return <><main className="workspace storyboard"><div className="storyboard-head"><hgroup><h2>{title}</h2>{!focus.beside && <p>{summary}</p>}</hgroup><div>
    {!focus.beside && <><div className="storyboard-view" role="group" aria-label="View">{(["script", "pictures"] as const).map((name) => <button type="button" key={name} aria-pressed={view === name} onClick={() => setView(name)}>{name === "script" ? "Script" : "Pictures"}</button>)}</div>
      <button type="button" onClick={() => void add("shot")}>+ Shot</button><button type="button" onClick={() => void add("play")}>+ Play</button></>}
    {(focus.beside === "talks" || everything) && <button type="button" onClick={() => void addTalk()}>+ Conversation</button>}
    {items.length > 0 && <div className="storyboard-menu" ref={menu.holder}><button type="button" className="storyboard-icon" aria-label="More for this scene" aria-expanded={menu.open} onClick={() => menu.setOpen(!menu.open)}>⋯</button>{menu.open && <div className="workspace-menu"><div className="workspace-menu-section"><button type="button" onClick={run(() => void print())}>Print sheets to draw on</button>{snapshot.project.pullRequestProvider === "github" && <button type="button" onClick={run(() => void fetchDrawings())}>Get drawings from the tablet</button>}</div></div>}</div>}</div></div>
    {fetching && <div className="storyboard-printed" role="status"><span>Looking for new drawings…</span></div>}
    {arrived && <div className="storyboard-printed" role="status"><span>{arrived}</span><button type="button" aria-label="Dismiss" onClick={() => setArrived("")}>×</button></div>}
    {printed && <div className="storyboard-printed" role="status"><span>The sheets are ready, with an empty box beside each picture to draw in.</span><button type="button" onClick={() => void window.reed.revealInFinder(printed)}>Show in Finder</button><button type="button" aria-label="Dismiss" onClick={() => setPrinted(null)}>×</button></div>}
    {error && (!inspectorOpen || focus.beside || side === "note") && <div className="error-banner" role="alert">{error}</div>}
    <div className="storyboard-strip">{items.length === 0 && !focus.beside && <div className="workspace-empty">No shots yet. Add a shot for what the player watches, and a play block for what the player does.</div>}
      {!focus.beside && visibleParts.map((part) => <section key={part.name} aria-label={part.name || "Shots"} className={view === "script" ? "script" : undefined}>{partHead(part)}
        {view === "script" ? part.items.map((item) => <ScriptRow key={item.id} item={item} root={root} talks={talks} free={freeTalks} script={script} characters={snapshot.characters} selected={selected?.id === item.id} playing={voicePlayer.playing} actions={actions} onSelect={() => select(item.id)} onEnlarge={(slot) => enlarge(item, slot)} onPictureFile={(file) => { setSelectedId(item.id); void setPicture(item, "picture", file); }} />)
          : <div className="storyboard-grid">{part.items.map((item) => <StoryboardCard key={item.id} item={item} root={root} lines={linesOf(item)} selected={selected?.id === item.id} dragging={dragged === item.id} dropSide={dragged && dragged !== item.id && dropTarget?.id === item.id ? dropTarget.side : null}
          onSelect={() => select(item.id)} onEnlarge={(slot) => enlarge(item, slot)} onDragStart={() => setDragged(item.id)} onDragEnd={() => { setDragged(null); setDropTarget(null); }} onDragOverCard={(side) => { if (dropTarget?.id !== item.id || dropTarget.side !== side) setDropTarget({ id: item.id, side }); }}
          onDropCard={(side) => { if (dragged) place(dragged, item, side); setDragged(null); setDropTarget(null); }} onPictureFile={(file) => { setSelectedId(item.id); void setPicture(item, "picture", file); }} />)}</div>}</section>)}
      {(focus.beside === "talks" || (everything && freeTalks.length > 0)) && <section className="script" aria-label="Conversations">{everything && <header className="storyboard-part"><h3>Conversations</h3><small>whenever the player walks up to somebody</small></header>}
        {freeTalks.length === 0 && <p className="storyboard-hint">Talks the player can have at any time go here. They need no picture and don’t count in the scene’s length.</p>}
        {freeTalks.map((talk) => <TalkCard key={talk.conversation.id} talk={talk} blocks={blocks} characters={snapshot.characters} playing={voicePlayer.playing} actions={actions} onPlayAll={() => playTalk(talk)} onRename={() => void renameTalk(talk)} onWhen={(description) => void mutateTalk(talk.conversation, { description })} />)}</section>}
      {(focus.beside === "loose" || everything) && looseLines.length > 0 && <section className="script" aria-label="Not placed yet">{everything && <header className="storyboard-part"><h3>Not placed yet</h3><small>the rest of their talk is on a shot already</small></header>}<LooseLines lines={looseLines} items={items} playing={voicePlayer.playing} actions={actions} /></section>}
      {focus.beside === "loose" && looseLines.length === 0 && <p className="storyboard-hint">Every line has its place.</p>}</div>
    {items.length > 0 && <PaceBar items={items} sceneName={scene.name} focusPart={focusedPart} onPart={(part) => onFocus({ sceneId: scene.id, part: focusedPart === part ? null : part })} onPlay={playScene} />}
  </main>
    {!focus.beside && (side === "note" ? <NotePanel key={scene.id} scene={scene} references={snapshot.scenes.map((candidate) => candidate.beatRef)} root={root} part={selected?.part || focusedPart || null} partNames={parts.map((part) => part.name)} shotId={selected?.id ?? null} tabs={tabs} open={inspectorOpen} prompt={prompt} onLink={async (beatRef) => { await mutate("updateScene", { id: scene.id, beatRef }, () => true); }} />
      : <StoryboardInspector item={selected} items={items} root={root} script={script} earlier={earlier} languages={[...new Set([language, reference])]} open={inspectorOpen} error={error} playing={voicePlayer.playing} actions={actions} tabs={tabs} onSave={(changes) => { if (selected) saveItem(selected, changes); }} onMove={(direction) => { if (selected) step(selected, direction); }} onRename={() => { if (selected) void rename(selected); }} onDelete={() => { if (selected) void remove(selected); }} onPicture={(slot, source) => { if (selected) void setPicture(selected, slot, source); }} onEnlarge={(slot) => { if (selected) enlarge(selected, slot); }} onText={saveText} onOpenLine={onOpenLine} onNewPart={() => { if (selected) void newPart(selected); }} />)}
    {large && enlarged && <LargePicture item={large} slot={enlarged.slot} items={visible} root={root} lines={linesOf(large)} onShow={enlarge} onClose={() => setEnlarged(null)} />}
    {film && <FilmPlayer {...film} root={root} book={book} onClose={() => setFilm(null)} />}</>;
}
