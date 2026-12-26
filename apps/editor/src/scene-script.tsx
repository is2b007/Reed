import React, { useRef, useState } from "react";
import type { CharacterRecord, ConversationGraph, FaceMark, StoryboardItemRecord } from "@reed/core";
import { formatStoryboardSeconds, type StoryboardPictureSlot } from "@reed/schema";
import { LineFaces, SilentFace, type FaceBook } from "./faces.js";
import { filmTimeline, hasChoices, lineSeconds, missingSeconds, plainText, shortTitle, shownSlot, talkOrder, writtenLine } from "./storyboard-logic.js";
import { DraftField, Picture, SubtitleField, cameraLabel, errorMessage, lengthLabel, shownPicture, useMenu, type ScriptLine } from "./storyboard-shared.js";

/** A conversation of the scene with its lines in the order they are met. */
export interface Talk { conversation: ConversationGraph; title: string; lines: ScriptLine[]; choices: boolean; }

export interface ScriptActions {
  book: FaceBook;
  onText(line: ScriptLine, text: string): void;
  onVoice(line: ScriptLine): void;
  onFaces(line: ScriptLine, faces: FaceMark[]): void;
  onShotFaces(item: StoryboardItemRecord, faces: FaceMark[]): void;
  onAddVoice(line: ScriptLine, source: File | "choose"): void;
  /** Resolves to an explanation when the line could not be written. */
  onWrite(place: { itemId?: string; conversationId?: string }, written: { speakerId: string | null; text: string }): Promise<string | null>;
  onGraph(conversationId: string, lineId?: string): void;
  onRemove(item: StoryboardItemRecord, lineIds: string[]): void;
  onPlace(item: StoryboardItemRecord, lineIds: string[]): void;
}

const names = new Intl.ListFormat("en", { type: "conjunction" });

export function sceneTalks(conversations: readonly ConversationGraph[], script: ReadonlyMap<string, ScriptLine>): Talk[] {
  const titles = conversations.map((conversation) => conversation.title);
  return conversations.map((conversation) => ({
    conversation, title: shortTitle(conversation.title, titles), choices: hasChoices(conversation),
    lines: talkOrder(conversation).flatMap((node) => script.get(node.lineId) ?? []),
  }));
}

/** "Maria, Keeper and Porter": the people a talk is with. */
export function talkPeople(talk: Talk): string {
  return names.format([...new Set(talk.lines.map((line) => line.speaker).filter(Boolean))]);
}

function countLabel(count: number): string { return count === 0 ? "no lines yet" : `${count} ${count === 1 ? "line" : "lines"}`; }

export function VoiceButton({ line, playing, onPlay, onAdd }: { line: ScriptLine; playing: boolean; onPlay(): void; onAdd(source: File | "choose"): void }) {
  const old = line.node.voiceStatus === "rework";
  const label = !line.voice ? "No voice yet. Click to choose a WAV file, or drop one here." : playing ? "Stop" : old ? "Play the voice. The words changed after it was recorded." : `Play the voice, ${line.voice.seconds.toFixed(1)} s`;
  return <button type="button" className={`voice-button ${line.voice ? old ? "old" : "" : "none"}`} aria-label={label} title={label} onClick={(event) => { event.stopPropagation(); if (line.voice) onPlay(); else onAdd("choose"); }}
    onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); event.stopPropagation(); const file = event.dataTransfer.files[0]; if (file) onAdd(file); }}>
    <svg viewBox="0 0 10 10" aria-hidden="true">{playing ? <path d="M2 2h6v6H2z" /> : <path d="M3 1.6 8.4 5 3 8.4z" />}</svg></button>;
}

function ScriptLines({ lines, item, playing, actions, after }: { lines: ScriptLine[]; item?: StoryboardItemRecord; playing: string | null; actions: ScriptActions; after?(line: ScriptLine): React.ReactNode }) {
  const silent = item?.faces ?? [];
  if (lines.length === 0 && silent.length === 0) return null;
  const starts = item && silent.length > 0 ? filmTimeline([item], () => lines)[0]?.lines.map((line) => line.start) ?? [] : [];
  // A face that changes without words stands before the first line that begins after it.
  const silentBefore = (index: number) => item ? silent.filter((mark) => starts.filter((start) => start <= mark.at).length === index).map((mark) => <SilentFace key={`${mark.characterId} ${mark.at}`} mark={mark} faces={silent} book={actions.book} onFaces={(faces) => actions.onShotFaces(item, faces)} />) : null;
  return <ul className="script-lines">{lines.map((line, index) => { const { lineId, lineStatus } = line.node; return <React.Fragment key={lineId}>{silentBefore(index)}<li>
    <VoiceButton line={line} playing={playing === lineId} onPlay={() => actions.onVoice(line)} onAdd={(source) => actions.onAddVoice(line, source)} />
    <div className="script-speaker"><b>{line.speaker || "No speaker"}</b><LineFaces line={line} book={actions.book} onFaces={(faces) => actions.onFaces(line, faces)} /></div>
    {lineStatus === "final" ? <p title="This line is final. Change it in Graph.">{plainText(line.text)}</p> : <SubtitleField label={`What ${line.speaker || "this line"} says`} text={line.text} placeholder="No text in this language" onSave={(text) => actions.onText(line, text)} />}
    {after?.(line)}
  </li></React.Fragment>; })}{silentBefore(lines.length)}</ul>;
}

/** The empty row under a shot or talk. Enter keeps the line and leaves the cursor for the next one. */
function WriteLine({ place, characters, actions }: { place: { itemId?: string; conversationId?: string }; characters: CharacterRecord[]; actions: ScriptActions }) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const writing = useRef(false);
  const write = async () => {
    const written = writtenLine(draft, characters);
    if (!written.text || writing.current) return;
    writing.current = true;
    const problem = await actions.onWrite(place, written).catch(errorMessage);
    writing.current = false;
    setError(problem ?? "");
    if (!problem) setDraft((current) => current === draft ? "" : current);
  };
  return <><input className="script-write storyboard-quiet" aria-label="Write a line" placeholder="Write a line, or a name and a colon first" value={draft} onClick={(event) => event.stopPropagation()} onChange={(event) => { setDraft(event.target.value); setError(""); }} onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void write(); } }} />
    {error && <p className="script-problem" role="alert">{error}</p>}</>;
}

function TalkBlock({ talk, lines, item, playing, characters, actions }: { talk: Talk; lines: ScriptLine[]; item: StoryboardItemRecord; playing: string | null; characters: CharacterRecord[]; actions: ScriptActions }) {
  const [open, setOpen] = useState(lines.length <= 3);
  return <section className="script-talk"><header><button type="button" className="script-talk-title" aria-expanded={open} onClick={() => setOpen(!open)}><span aria-hidden="true">{open ? "⌄" : "›"}</span><b>{talk.title}</b><small>{countLabel(lines.length)}</small></button>
    {talk.choices && <button type="button" className="script-link" onClick={() => actions.onGraph(talk.conversation.id)} title="This talk has choices or branches">Open in Graph</button>}
    <button type="button" className="script-link quiet" title="The conversation itself stays" onClick={() => actions.onRemove(item, lines.map((line) => line.node.lineId))}>Remove from this block</button></header>
    {open && <><ScriptLines lines={lines} playing={playing} actions={actions} />{!talk.choices && <WriteLine place={{ itemId: item.id, conversationId: talk.conversation.id }} characters={characters} actions={actions} />}</>}
  </section>;
}

export function ScriptRow({ item, root, talks, free, script, characters, selected, playing, actions, onSelect, onEnlarge, onPictureFile }: {
  item: StoryboardItemRecord; root: string; talks: Talk[]; free: Talk[]; script: ReadonlyMap<string, ScriptLine>; characters: CharacterRecord[]; selected: boolean; playing: string | null; actions: ScriptActions;
  onSelect(): void; onEnlarge(slot: StoryboardPictureSlot): void; onPictureFile(file: File): void;
}) {
  const lines = item.lineIds.flatMap((lineId) => script.get(lineId) ?? []);
  const slot = shownSlot(item);
  const play = item.kind === "play";
  const missing = missingSeconds(item, lines);
  const here = play ? talks.map((talk) => ({ talk, lines: lines.filter((line) => line.node.conversationId === talk.conversation.id) })).filter((entry) => entry.lines.length > 0) : [];
  return <article className={`script-row ${item.kind} ${selected ? "selected" : ""}`} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); const file = event.dataTransfer.files[0]; if (file) onPictureFile(file); }}>
    <button type="button" className="script-picture" aria-label={slot ? `See the picture of ${item.label} larger` : `Open ${item.label}`} onClick={() => { if (slot) onEnlarge(slot); else onSelect(); }}><Picture root={root} path={shownPicture(item)} alt="">{play ? <span className="storyboard-play"><small>Play</small><strong>{item.title || item.label}</strong></span> : <span>Drop a picture here</span>}</Picture></button>
    <div>
      <button type="button" className="script-head" aria-pressed={selected} title="Show the details" onClick={onSelect}><b>{item.label}</b><span>{play ? item.title || "Play block" : cameraLabel(item, "")}</span><time>{lengthLabel(item)}{missing !== null && <em>, the lines need {missing} s</em>}</time></button>
      {item.description && <p>{item.description}</p>}
      {play && (item.startsWhen || item.endsWhen) && <p className="script-when">{[item.startsWhen && `Starts when: ${item.startsWhen}`, item.endsWhen && `Ends when: ${item.endsWhen}`].filter(Boolean).join(" · ")}</p>}
      {play ? here.map((entry) => <TalkBlock key={entry.talk.conversation.id} talk={entry.talk} lines={entry.lines} item={item} playing={playing} characters={characters} actions={actions} />)
        : <ScriptLines lines={lines} item={item} playing={playing} actions={actions} />}
      {(!play || here.length === 0) && <WriteLine place={{ itemId: item.id }} characters={characters} actions={actions} />}
      {play && free.length > 0 && <select className="script-place" aria-label={`Put a conversation into ${item.label}`} value="" onChange={(event) => { const talk = free.find((candidate) => candidate.conversation.id === event.target.value); if (talk) actions.onPlace(item, talk.lines.map((line) => line.node.lineId)); }}><option value="">+ Put a conversation here</option>{free.map((talk) => <option key={talk.conversation.id} value={talk.conversation.id}>{talk.title}</option>)}</select>}
    </div>
  </article>;
}

/** A talk the player can have at any time: no picture, no place in the order, no length in the scene. */
export function TalkCard({ talk, blocks, characters, playing, actions, onPlayAll, onRename, onWhen }: { talk: Talk; blocks: StoryboardItemRecord[]; characters: CharacterRecord[]; playing: string | null; actions: ScriptActions; onPlayAll(): void; onRename(): void; onWhen(when: string): void }) {
  const [open, setOpen] = useState(talk.lines.length <= 3);
  const { open: menuOpen, setOpen: setMenuOpen, holder } = useMenu();
  const people = talkPeople(talk);
  const seconds = talk.lines.reduce((total, line) => total + lineSeconds(line), 0);
  const run = (action: () => void) => () => { setMenuOpen(false); action(); };
  return <article className="script-row talk"><div>
    <header><button type="button" className="script-talk-title" aria-expanded={open} onClick={() => setOpen(!open)}><span aria-hidden="true">{open ? "⌄" : "›"}</span><b>{people || talk.title}</b><small>{people && `${talk.title} · `}{countLabel(talk.lines.length)}{seconds > 0 && `, about ${formatStoryboardSeconds(Math.round(seconds))}`}</small></button>
      {talk.choices && <button type="button" className="script-link" onClick={() => actions.onGraph(talk.conversation.id)} title="This talk has choices or branches">Open in Graph</button>}
      {talk.lines.length > 0 && !talk.choices && <button type="button" className="script-link" onClick={onPlayAll}>▶ Play</button>}
      <div className="storyboard-menu" ref={holder}><button type="button" className="storyboard-icon" aria-label={`More for ${talk.title}`} aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}>⋯</button>
        {menuOpen && <div className="workspace-menu"><div className="workspace-menu-section"><button type="button" onClick={run(onRename)}>Rename…</button><button type="button" onClick={run(() => actions.onGraph(talk.conversation.id))}>Open in Graph</button></div>
          {blocks.length > 0 && talk.lines.length > 0 && <div className="workspace-menu-section"><span className="workspace-menu-label">Put into</span>{blocks.map((block) => <button type="button" key={block.id} onClick={run(() => actions.onPlace(block, talk.lines.map((line) => line.node.lineId)))}>{block.label} {block.title}</button>)}</div>}</div>}</div></header>
    <DraftField quiet label="When it can happen" placeholder="When can it happen?" rows={1} value={talk.conversation.description} onSave={onWhen} />
    {open && <><ScriptLines lines={talk.lines} playing={playing} actions={actions} />{!talk.choices && <WriteLine place={{ conversationId: talk.conversation.id }} characters={characters} actions={actions} />}</>}
  </div></article>;
}

/** Lines of talks that are partly on the storyboard already, so somebody forgot them. */
export function LooseLines({ lines, items, playing, actions }: { lines: ScriptLine[]; items: StoryboardItemRecord[]; playing: string | null; actions: ScriptActions }) {
  return <article className="script-row talk"><div><ScriptLines lines={lines} playing={playing} actions={actions} after={(line) => <select className="script-place" aria-label="Put this line on a shot" value="" onChange={(event) => { const item = items.find((candidate) => candidate.id === event.target.value); if (item) actions.onPlace(item, [line.node.lineId]); }}><option value="">Put it on…</option>{items.map((item) => <option key={item.id} value={item.id}>{item.label} {(item.title || item.description).slice(0, 50)}</option>)}</select>} /></div></article>;
}
