import React, { useState } from "react";
import type { CharacterRecord, FaceMark, FacePictureRecord } from "@reed/core";
import { DEFAULT_FACES, faceMoments, type FaceMoment, type FilmCut } from "./storyboard-logic.js";
import { DraftField, Picture, useMenu, type ScriptLine } from "./storyboard-shared.js";

/** What the faces of the cast are called and look like. */
export interface FaceBook { root: string; names: Map<string, string>; characters: CharacterRecord[]; pictures: Map<string, string>; }

export function faceBook(root: string, characters: CharacterRecord[], names: Map<string, string>, pictures: readonly FacePictureRecord[]): FaceBook {
  return { root, characters, names, pictures: new Map(pictures.map((picture) => [`${picture.characterId} ${picture.face}`, picture.picturePath])) };
}

const secondsLabel = (seconds: number) => `${Math.round(seconds * 10) / 10} s`;

export function FaceImage({ book, characterId, face }: { book: FaceBook; characterId: string; face: string }) {
  const path = book.pictures.get(`${characterId} ${face}`) ?? null;
  return <span className={`face-image ${path ? "" : "none"}`} title={path ? undefined : "No picture of this face yet"}><Picture root={book.root} path={path} alt="" /></span>;
}

function facesOf(book: FaceBook, characterId: string, chosen: string | null): string[] {
  const own = [...book.pictures.keys()].filter((key) => key.startsWith(`${characterId} `)).map((key) => key.slice(characterId.length + 1));
  return [...new Set([...DEFAULT_FACES, ...own, ...(chosen ? [chosen] : [])])];
}

/** Who, from when, and a picture of every face to choose from. */
function FacePicker({ book, mark, fixed, timed, onChange, onRemove }: { book: FaceBook; mark: { characterId: string; face: string | null; at: number }; fixed: boolean; timed: boolean; onChange(mark: FaceMark): void; onRemove?: () => void }) {
  const [characterId, setCharacterId] = useState(mark.characterId);
  const [at, setAt] = useState(mark.at);
  const save = (changes: Partial<FaceMark>) => { const face = changes.face ?? mark.face; if (face) onChange({ characterId, at, ...changes, face }); };
  return <div className="face-picker">
    <header>{fixed ? <b className="face-person">{book.names.get(characterId)}</b> : <select aria-label="Whose face" value={characterId} onChange={(event) => { setCharacterId(event.target.value); save({ characterId: event.target.value }); }}>{book.characters.map((character) => <option key={character.id} value={character.id}>{book.names.get(character.id)}</option>)}</select>}
      {timed && <span>from <DraftField quiet label="Seconds after the shot begins" type="number" value={String(at)} onSave={(value) => { const seconds = Number(value); if (value.trim() && Number.isFinite(seconds) && seconds >= 0) { setAt(seconds); save({ at: seconds }); } }} />s</span>}
      {onRemove && <button type="button" className="face-remove" onClick={onRemove}>Remove</button>}</header>
    <div>{facesOf(book, characterId, mark.face).map((face) => <button type="button" className="face-choice" key={face} aria-pressed={face === mark.face} onClick={() => save({ face })}><FaceImage book={book} characterId={characterId} face={face} />{face}</button>)}</div>
    <p>It stays until {book.names.get(characterId) || "their"}{book.names.get(characterId) ? "’s" : ""} next face.</p>
  </div>;
}

/** A face as a small button; it opens the picker below itself. */
function FaceButton({ book, mark, children, timed = false, onChange, onRemove }: { book: FaceBook; mark: { characterId: string; face: string | null; at: number }; children: React.ReactNode; timed?: boolean; onChange(mark: FaceMark): void; onRemove?: () => void }) {
  const { open, setOpen, holder } = useMenu();
  return <div className="face-holder" ref={holder} onKeyDown={(event) => { if (open && event.key === "Escape") { event.stopPropagation(); setOpen(false); holder.current?.querySelector("button")?.focus(); } }}>
    <button type="button" className={`face-button ${mark.face ? "" : "add"}`} aria-expanded={open} aria-label={`${book.names.get(mark.characterId) ?? "Somebody"}: ${mark.face ?? "choose a face"}`} onClick={() => setOpen(!open)}>{children}</button>
    {open && <div className="workspace-menu"><FacePicker book={book} mark={mark} fixed timed={timed} onChange={(next) => { if (next.face !== mark.face) setOpen(false); onChange(next); }} onRemove={onRemove && (() => { setOpen(false); onRemove(); })} /></div>}
  </div>;
}

/** Puts one mark where another one was, or beside the others, and lets nobody have two faces at once. */
export function withMark(marks: readonly FaceMark[], old: FaceMark | null, next: FaceMark | null): FaceMark[] {
  const same = (left: FaceMark, right: FaceMark) => left.characterId === right.characterId && left.at === right.at;
  const rest = marks.filter((mark) => !(old && same(mark, old)) && !(next && same(mark, next)));
  return next ? [...rest, next] : rest;
}

/** The faces that change with a line. The speaker comes first; somebody listening is named. */
export function LineFaces({ line, book, onFaces }: { line: ScriptLine; book: FaceBook; onFaces(faces: FaceMark[]): void }) {
  const marks = line.node.faces ?? [];
  const speaker = line.node.speakerCharacterId;
  const locked = line.node.lineStatus === "final";
  const own = marks.some((mark) => mark.characterId === speaker);
  return <>{[...marks].sort((left, right) => Number(right.characterId === speaker) - Number(left.characterId === speaker)).map((mark) => { const content = <><FaceImage book={book} {...mark} />{mark.characterId !== speaker && `${book.names.get(mark.characterId) ?? "Somebody"} `}{mark.face}</>; const key = `${mark.characterId} ${mark.at}`;
    return locked ? <span className="face-button" key={key}>{content}</span> : <FaceButton key={key} book={book} mark={mark} onChange={(next) => onFaces(withMark(marks, mark, next))} onRemove={() => onFaces(withMark(marks, mark, null))}>{content}</FaceButton>; })}
    {!own && speaker && !locked && <FaceButton book={book} mark={{ characterId: speaker, face: null, at: 0 }} onChange={(next) => onFaces(withMark(marks, null, next))}>+ Face</FaceButton>}</>;
}

/** A face that changes while nobody speaks, as its own row between the lines. */
export function SilentFace({ mark, book, faces, onFaces }: { mark: FaceMark; book: FaceBook; faces: readonly FaceMark[]; onFaces(faces: FaceMark[]): void }) {
  return <li className="silent"><i /><b>{book.names.get(mark.characterId) ?? "Somebody"}</b><div><FaceButton book={book} mark={mark} timed onChange={(next) => onFaces(withMark(faces, mark, next))} onRemove={() => onFaces(withMark(faces, mark, null))}><FaceImage book={book} {...mark} />{mark.face}</FaceButton><span>no words, from {secondsLabel(mark.at)}</span></div></li>;
}

/** One row per person: which face they wear at every moment of the shot. */
export function ShotFaces({ cut, earlier, faces, book, onShot, onLine }: {
  cut: FilmCut<{ faces?: FaceMark[] }, ScriptLine>; earlier: ReadonlyMap<string, FaceMoment>; faces: readonly FaceMark[]; book: FaceBook;
  onShot(faces: FaceMark[]): void; onLine(line: ScriptLine, faces: FaceMark[]): void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const moments = faceMoments(cut);
  const length = cut.end - cut.start;
  const speakers = cut.lines.flatMap(({ line }) => line.node.speakerCharacterId ?? []);
  const people = [...new Set([...speakers, ...moments.map((moment) => moment.characterId)])].filter((id) => book.names.has(id));
  const keyOf = (moment: FaceMoment) => `${moment.lineId ?? ""} ${moment.characterId} ${moment.at}`;
  const current = moments.find((moment) => keyOf(moment) === open);
  const spoken = current?.lineId ? cut.lines.find(({ line }) => line.node.lineId === current.lineId)?.line : undefined;
  const change = (old: FaceMoment, next: FaceMark | null) => {
    const { characterId, face, at } = old;
    if (spoken) onLine(spoken, withMark(spoken.node.faces ?? [], { characterId, face, at }, next));
    else onShot(withMark(faces, { characterId, face, at }, next));
    setOpen(next ? `${old.lineId ?? ""} ${next.characterId} ${next.at}` : null);
  };
  const somebody = people[0] ?? book.characters[0]?.id;
  if (!somebody) return null;
  return <section className="shot-faces" aria-label="Faces"><header><h3>Faces</h3><button type="button" aria-expanded={open === "new"} onClick={() => setOpen(open === "new" ? null : "new")}>+ Face</button></header>
    {people.map((id) => {
      const own = moments.filter((moment) => moment.characterId === id);
      const before = earlier.get(id);
      const share = (time: number) => (time - cut.start) / length * 100;
      return <div className="face-lane" key={id}><b>{book.names.get(id)}</b><div>
        {before && (own[0]?.time ?? cut.end) > cut.start && <span className="earlier" title="Still from an earlier shot" style={{ left: 0, width: `${share(own[0]?.time ?? cut.end)}%` }}><FaceImage book={book} {...before} /><em>{before.face}</em></span>}
        {own.map((moment, index) => <button type="button" key={keyOf(moment)} aria-pressed={keyOf(moment) === open} title={`${moment.face}, from ${secondsLabel(moment.time - cut.start)}`} style={{ left: `${share(moment.time)}%`, width: `${Math.max(0, share(own[index + 1]?.time ?? cut.end) - share(moment.time))}%` }} onClick={() => setOpen(keyOf(moment) === open ? null : keyOf(moment))}><FaceImage book={book} {...moment} /><em>{moment.face}</em></button>)}
      </div></div>;
    })}
    {people.length > 0 && <div className="face-scale" aria-hidden="true"><span>0 s</span><span>{secondsLabel(length)}</span></div>}
    {open === "new" && <FacePicker key="new" book={book} mark={{ characterId: somebody, face: null, at: 0 }} fixed={false} timed onChange={(next) => { onShot(withMark(faces, null, next)); setOpen(` ${next.characterId} ${next.at}`); }} />}
    {current && <FacePicker key={open} book={book} mark={current} fixed={current.lineId !== null} timed={current.lineId === null} onChange={(next) => change(current, next)} onRemove={() => change(current, null)} />}
  </section>;
}
