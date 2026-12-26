import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatStoryboardSeconds, type FaceMark } from "@reed/schema";
import { FaceImage, type FaceBook } from "./faces.js";
import { faceMoments, facesAt, filmPosition, filmStep, filmTimeline, lineAt, plainText, subtitleAt, type FilmCut, type FilmLine } from "./storyboard-logic.js";
import { Picture, loadPicture, type ScriptLine } from "./storyboard-shared.js";
import { loadVoice } from "./voices.js";

/** One picture of the film, a play block, or a talk that has no picture at all. */
export interface FilmScene { id: string; kind: "shot" | "play"; label: string; part: string; title: string; description: string; seconds: number | null; picture: string | null; faces?: FaceMark[]; lines: ScriptLine[]; }
type Cut = FilmCut<FilmScene, ScriptLine>;
interface Sound { line: FilmLine<ScriptLine>; state: "loading" | "sounding" | "silent"; audio: HTMLAudioElement | null; }

/** Runs the film. While a voice sounds, the voice is the clock, so picture, words, and sound cannot drift apart. */
function useFilmClock(root: string, cuts: Cut[], begin: number) {
  const total = cuts.at(-1)?.end ?? 0;
  const [time, setTime] = useState(begin);
  const [playing, setPlaying] = useState(true);
  const clock = useRef(begin);
  const sound = useRef<Sound | null>(null);
  const silence = useCallback(() => { sound.current?.audio?.pause(); sound.current = null; }, []);
  const seek = useCallback((target: number) => { silence(); clock.current = Math.min(Math.max(0, target), total); setTime(clock.current); }, [silence, total]);
  useEffect(() => {
    if (!playing) return;
    const start = async (line: FilmLine<ScriptLine>) => {
      const entry: Sound = { line, state: "loading", audio: null };
      sound.current = entry;
      try {
        if (!line.line.voice) throw new Error("No voice");
        const audio = new Audio(await loadVoice(root, line.line.voice));
        if (sound.current !== entry) return;
        entry.audio = audio;
        audio.currentTime = Math.max(0, clock.current - line.start);
        await audio.play();
        if (sound.current === entry) entry.state = "sounding"; else audio.pause();
      } catch { entry.state = "silent"; }
    };
    let frame = 0;
    let previous = performance.now();
    const tick = (now: number) => {
      const step = Math.min((now - previous) / 1_000, 0.25);
      previous = now;
      const current = sound.current;
      if (current?.state === "sounding" && current.audio) clock.current = current.audio.ended ? current.line.end : Math.max(clock.current, current.line.start + current.audio.currentTime);
      else if (current?.state !== "loading") clock.current = Math.min(total, clock.current + step);
      const cut = cuts[filmPosition(cuts, clock.current)];
      const line = cut ? lineAt(cut, clock.current) : null;
      if (line !== (sound.current?.line ?? null)) { silence(); if (line?.line.voice) void start(line); }
      setTime(clock.current);
      if (clock.current >= total) setPlaying(false);
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => { window.cancelAnimationFrame(frame); silence(); };
  }, [cuts, playing, root, silence, total]);
  const toggle = () => { if (clock.current >= total) seek(0); setPlaying(clock.current < total && !playing); };
  return { time, total, playing, seek, toggle };
}

export function FilmPlayer({ scenes, startId, root, book, title, onClose }: { scenes: FilmScene[]; startId: string | null; root: string; book: FaceBook; title: string; onClose(): void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cuts = useMemo<Cut[]>(() => filmTimeline(scenes, (scene) => scene.lines), [scenes]);
  const { time, total, playing, seek, toggle } = useFilmClock(root, cuts, cuts.find((cut) => cut.item.id === startId)?.start ?? 0);
  useEffect(() => { const dialog = dialogRef.current; if (dialog && !dialog.open) dialog.showModal(); return () => { if (dialog?.open) dialog.close(); }; }, []);
  const moments = useMemo(() => cuts.flatMap(faceMoments), [cuts]);
  const index = filmPosition(cuts, time);
  const cut = cuts[index];
  const next = cuts[index + 1];
  // The next picture and the voices around it are read before they are needed.
  useEffect(() => {
    if (next?.item.picture) void loadPicture(root, next.item.picture).catch(() => undefined);
    for (const { line } of [...(cut?.lines ?? []), ...(next?.lines ?? [])].slice(0, 12)) if (line.voice) void loadVoice(root, line.voice).catch(() => undefined);
  }, [cut, next, root]);
  const line = cut ? lineAt(cut, time) : null;
  const spokenRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (line) spokenRef.current?.scrollIntoView({ block: "nearest" }); }, [line]);
  if (!cut) return null;
  const { item, lines } = cut;
  const count = `${lines.length} ${lines.length === 1 ? "line" : "lines"}`;
  const here = new Set([...lines.map((spoken) => spoken.line.node.speakerCharacterId), ...moments.filter((moment) => moment.time >= cut.start && moment.time < cut.end).map((moment) => moment.characterId)]);
  const faces = [...facesAt(moments, time).values()].filter((moment) => here.has(moment.characterId));
  const subtitle = line ? subtitleAt(line, time) : "";
  const strip = cuts.filter((candidate) => candidate.item.part === item.part);
  return <dialog ref={dialogRef} className="storyboard-film with-lines" aria-label={`${title}, played as a film`} onCancel={(event) => { event.preventDefault(); onClose(); }}
    onKeyDown={(event) => {
      if (event.key === "Escape") { event.stopPropagation(); return; }
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") { event.preventDefault(); seek(filmStep(cuts, time, event.key === "ArrowLeft" ? -1 : 1)); }
      else if (event.key === " ") { event.preventDefault(); toggle(); }
    }}>
    <div className={`storyboard-film-frame ${item.kind}`}><Picture root={root} path={item.picture} alt="">{item.kind === "play"
      ? <span className="storyboard-play"><small>Play {item.seconds !== null && `~${formatStoryboardSeconds(item.seconds)}`}</small><strong>{item.title || item.label}</strong><span>{item.description}</span></span>
      : <span className="storyboard-empty">{item.description || `Shot ${item.label}`}</span>}</Picture>
      {subtitle && <p className="storyboard-subtitle">{subtitle}</p>}</div>
    <aside><h2>{[item.label, item.kind === "play" ? item.title : item.part].filter(Boolean).join(", ")}</h2>
      <p>{lines.length === 0 ? item.kind === "play" ? "The player plays here" : "Nobody speaks" : line ? `Line ${lines.indexOf(line) + 1} of ${lines.length}` : count}</p>
      {faces.length > 0 && <div className="film-faces">{faces.map((moment) => <figure key={moment.characterId}><FaceImage book={book} {...moment} /><figcaption><b>{book.names.get(moment.characterId)}</b>{moment.face}</figcaption></figure>)}</div>}
      {lines.map((spoken) => <button type="button" key={spoken.line.node.lineId} ref={spoken === line ? spokenRef : undefined} aria-current={spoken === line ? "true" : undefined} onClick={() => seek(spoken.start)}><b>{spoken.line.speaker || "No speaker"}</b>{plainText(spoken.line.text) || "No text in this language"}{spoken === line && <i style={{ scale: `${(time - spoken.start) / (spoken.end - spoken.start)} 1` }} />}</button>)}</aside>
    <footer><button type="button" className="primary" onClick={toggle}>{time >= total ? "Play again" : playing ? "Pause" : "Play"}</button>
      <button type="button" aria-label="Line before" title="Line before (←)" onClick={() => seek(filmStep(cuts, time, -1))}>←</button><button type="button" aria-label="Next line" title="Next line (→)" onClick={() => seek(filmStep(cuts, time, 1))}>→</button>
      <div className="storyboard-film-strip">{strip.map((candidate) => { const length = candidate.end - candidate.start; const share = (at: number) => `${(at - candidate.start) / length * 100}%`; return <button type="button" key={candidate.item.id} aria-current={candidate === cut ? "true" : undefined} aria-label={`Go to ${candidate.item.label || candidate.item.title}`} style={{ flexGrow: length }} onClick={() => seek(candidate.start)}>{candidate.item.label}{candidate.lines.map((spoken) => <u key={spoken.line.node.lineId} style={{ left: share(spoken.start), right: `calc(100% - ${share(spoken.end)})` }} />)}{candidate === cut && <s style={{ left: share(time) }} />}</button>; })}</div>
      <time>{formatStoryboardSeconds(Math.floor(time))} / {formatStoryboardSeconds(Math.round(total))}</time>{next && <button type="button" onClick={() => seek(next.start)}>{item.kind === "play" ? "Skip" : "Next shot"}</button>}<button type="button" onClick={onClose}>Close</button></footer>
  </dialog>;
}
