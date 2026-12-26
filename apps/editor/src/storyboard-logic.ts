interface TimedItem { kind: "shot" | "play"; seconds: number | null; }
interface HeardLine { text: string; spokenText: string; voice: { seconds: number; breaks: readonly number[] } | null; }
export interface FilmLine<L> { line: L; start: number; end: number; pieces: Array<{ text: string; start: number }>; }
export interface FilmCut<T, L> { item: T; start: number; end: number; lines: Array<FilmLine<L>>; }

/** How long a card stays up when it has no length of its own and nobody speaks. */
export const FILM_CARD_SECONDS = 3;
const LINE_PAUSE = 0.4;
const SHOT_MARGIN = 0.5;

/** How long it takes to say a text, measured on recorded dialogue: about sixteen letters a second and half a second around them. */
export function speakingSeconds(text: string): number {
  return Math.max(1.2, 0.5 + plainText(text).length * 0.062);
}

/** The recording decides; until there is one, the words that will be heard are estimated. */
export function lineSeconds(line: HeardLine): number {
  return line.voice?.seconds ?? speakingSeconds(line.spokenText || line.text);
}

export function linesSeconds(lines: readonly HeardLine[]): number {
  return lines.length === 0 ? 0 : lines.reduce((total, line) => total + lineSeconds(line) + LINE_PAUSE, 2 * SHOT_MARGIN - LINE_PAUSE);
}

/** The whole seconds a shot's lines need, when that is more than the shot has. */
export function missingSeconds(item: TimedItem, lines: readonly HeardLine[]): number | null {
  const needed = Math.round(linesSeconds(lines));
  return item.kind === "shot" && item.seconds !== null && needed > item.seconds ? needed : null;
}

function subtitleStarts(line: HeardLine, start: number, pieces: readonly string[]): number[] {
  const { voice } = line;
  if (voice && voice.breaks.length === pieces.length - 1) return [start, ...voice.breaks.map((second) => start + second)];
  const letters = pieces.reduce((total, piece) => total + piece.length, 0);
  let spoken = 0;
  return pieces.map((piece) => { const at = start + spoken / letters * lineSeconds(line); spoken += piece.length; return at; });
}

/** Every line gets the time it takes to say. A picture waits for its words when they need longer than the shot. */
export function filmTimeline<T extends TimedItem, L extends HeardLine>(items: readonly T[], linesOf: (item: T) => readonly L[]): Array<FilmCut<T, L>> {
  let start = 0;
  return items.map((item) => {
    const said = linesOf(item);
    const needed = linesSeconds(said);
    const own = item.kind === "shot" && item.seconds ? item.seconds : said.length > 0 ? 0 : FILM_CARD_SECONDS;
    const end = start + Math.max(own, needed);
    let at = start + SHOT_MARGIN + Math.max(0, own - needed) / 2;
    const lines = said.map((line) => {
      const pieces = subtitlePieces(line.text);
      const starts = subtitleStarts(line, at, pieces);
      const timed = { line, start: at, end: at + lineSeconds(line), pieces: pieces.map((text, index) => ({ text, start: starts[index] ?? at })) };
      at = timed.end + LINE_PAUSE;
      return timed;
    });
    const cut = { item, start, end, lines };
    start = end;
    return cut;
  });
}

/** Faces every project can use without setting anything up. */
export const DEFAULT_FACES = ["neutral", "happy", "laugh", "sad", "grief", "angry", "afraid", "surprised", "determined", "worried", "tender"] as const;

interface Mark { characterId: string; face: string; at: number; }
/** A change of face at its second in the film. */
export interface FaceMoment extends Mark { time: number; lineId: string | null; }
type FacedLine = { node: { lineId: string; faces?: readonly Mark[] } };

/** Every change of face in one picture, in the order it is seen: with a line, or while nobody speaks. */
export function faceMoments(cut: { item: { faces?: readonly Mark[] }; start: number; lines: ReadonlyArray<{ line: FacedLine; start: number }> }): FaceMoment[] {
  const silent = (cut.item.faces ?? []).map((mark) => ({ ...mark, time: cut.start + mark.at, lineId: null }));
  const spoken = cut.lines.flatMap(({ line, start }) => (line.node.faces ?? []).map((mark) => ({ ...mark, time: start + mark.at, lineId: line.node.lineId })));
  return [...silent, ...spoken].sort((left, right) => left.time - right.time);
}

/** The face everybody wears at a moment: their last change before it. */
export function facesAt(moments: readonly FaceMoment[], time: number): Map<string, FaceMoment> {
  return new Map(moments.filter((moment) => moment.time <= time).map((moment) => [moment.characterId, moment]));
}

export function filmPosition(cuts: ReadonlyArray<{ end: number }>, time: number): number {
  const index = cuts.findIndex((cut) => time < cut.end);
  return index < 0 ? Math.max(0, cuts.length - 1) : index;
}

export function lineAt<L>(cut: FilmCut<unknown, L>, time: number): FilmLine<L> | null {
  return cut.lines.find((line) => time >= line.start && time < line.end) ?? null;
}

export function subtitleAt(line: FilmLine<unknown>, time: number): string {
  return line.pieces.filter((piece) => time >= piece.start).at(-1)?.text ?? "";
}

/** Where the arrows go: from line to line, and to the start of a picture without words. */
export function filmStep(cuts: ReadonlyArray<FilmCut<unknown, unknown>>, time: number, direction: -1 | 1): number {
  const stops = cuts.flatMap((cut) => cut.lines.length > 0 ? cut.lines.map((line) => line.start) : [cut.start]);
  // Shortly after a line has begun, back means the line before it, not the same one again.
  return (direction > 0 ? stops.find((stop) => stop > time + 0.05) : stops.filter((stop) => stop < time - 0.7).at(-1)) ?? (direction > 0 ? time : 0);
}

interface Talk { nodes: ReadonlyArray<{ id: string; kind: string }>; links: ReadonlyArray<{ originNodeId: string; destinationNodeId: string; priority: number }>; }

/** The nodes of a conversation in the order they are met, first answers first; what nothing leads to comes last. */
export function talkOrder<T extends Talk>(talk: T): Array<T["nodes"][number]> {
  const byId = new Map(talk.nodes.map((node) => [node.id, node]));
  const ordered = new Set<T["nodes"][number]>();
  const waiting = talk.nodes.filter((node) => node.kind === "start");
  while (waiting.length > 0) {
    const node = waiting.pop();
    if (!node || ordered.has(node)) continue;
    ordered.add(node);
    const following = talk.links.filter((link) => link.originNodeId === node.id).sort((left, right) => right.priority - left.priority);
    waiting.push(...following.flatMap((link) => byId.get(link.destinationNodeId) ?? []));
  }
  for (const node of talk.nodes) ordered.add(node);
  return [...ordered];
}

export function hasChoices(talk: Talk): boolean {
  return talk.nodes.some((node) => talk.links.filter((link) => link.originNodeId === node.id).length > 1);
}

/** A conversation's name without its folder, unless another one then has the same name: "Harbour/Arrival" becomes "Arrival". */
export function shortTitle(title: string, all: readonly string[]): string {
  const ending = (value: string) => value.slice(value.lastIndexOf("/") + 1);
  const short = ending(title);
  return short && all.filter((other) => ending(other) === short).length <= 1 ? short : title;
}

/** "Keeper: The lamp is out." names its speaker; anything else is only words. */
export function writtenLine(input: string, characters: ReadonlyArray<{ id: string; name: string; displayNames: Record<string, string> }>): { speakerId: string | null; text: string } {
  const [, name = "", rest = ""] = /^([^:]{1,60}):\s*(.*)$/su.exec(input.trim()) ?? [];
  const wanted = name.trim().toLocaleLowerCase();
  const names = (character: { name: string; displayNames: Record<string, string> }) => [character.name, ...Object.values(character.displayNames)].map((value) => value.toLocaleLowerCase());
  const speaker = wanted ? characters.find((character) => names(character).includes(wanted)) ?? unique(characters.filter((character) => names(character).some((value) => value.split(/\s+/u).includes(wanted)))) : undefined;
  return speaker ? { speakerId: speaker.id, text: rest.trim() } : { speakerId: null, text: input.trim() };
}

function unique<T>(values: readonly T[]): T | undefined { return values.length === 1 ? values[0] : undefined; }

export function dropPlacement(pointer: number, left: number, width: number): "before" | "after" {
  return pointer < left + width / 2 ? "before" : "after";
}

type PictureSlot = "picture" | "drawing";
interface PicturedItem { picturePath: string | null; drawingPath: string | null; shownPicture: PictureSlot; }

export function picturePath(item: PicturedItem, slot: PictureSlot): string | null {
  return slot === "picture" ? item.picturePath : item.drawingPath;
}

/** Which of its two images a card shows: the chosen one, or the other when the chosen one is missing. */
export function shownSlot(item: PicturedItem): PictureSlot | null {
  const other = item.shownPicture === "picture" ? "drawing" : "picture";
  return picturePath(item, item.shownPicture) ? item.shownPicture : picturePath(item, other) ? other : null;
}

/** A "|" in a line's text marks where a long subtitle changes to its next piece. */
export function subtitlePieces(text: string): string[] {
  return text.split("|").map((piece) => piece.trim()).filter(Boolean);
}

export function plainText(text: string): string {
  return subtitlePieces(text).join(" ");
}

export function lineMatches(line: { speaker: string; text: string; conversation: string; node: { lineId: string } }, query: string): boolean {
  const searched = [line.speaker, plainText(line.text), line.conversation, line.node.lineId].join(" ").toLocaleLowerCase();
  return query.toLocaleLowerCase().split(/\s+/).every((word) => searched.includes(word));
}
