interface TimedItem { kind: "shot" | "play"; seconds: number | null; }
export interface FilmCut<T> { item: T; start: number; end: number; }

/** How long a card stays up when it has no length of its own, and how long a play block interrupts the film. */
export const FILM_CARD_SECONDS = 3;

export function filmTimeline<T extends TimedItem>(items: readonly T[]): Array<FilmCut<T>> {
  let start = 0;
  return items.map((item) => {
    const length = item.kind === "shot" && item.seconds ? item.seconds : FILM_CARD_SECONDS;
    const cut = { item, start, end: start + length };
    start = cut.end;
    return cut;
  });
}

export function filmPosition(cuts: ReadonlyArray<FilmCut<unknown>>, time: number): number {
  const index = cuts.findIndex((cut) => time < cut.end);
  return index < 0 ? Math.max(0, cuts.length - 1) : index;
}

/** Shares a shot's time between its lines by their length, so a long line stays up longer. */
export function subtitleAt<T extends { text: string }>(lines: readonly T[], time: number, length: number): T | null {
  const characters = lines.reduce((total, line) => total + line.text.length, 0);
  if (characters === 0 || time < 0) return null;
  let end = 0;
  for (const line of lines) {
    end += line.text.length / characters * length;
    if (time < end) return line;
  }
  return lines.at(-1) ?? null;
}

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
