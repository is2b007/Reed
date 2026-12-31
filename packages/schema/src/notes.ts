/** A note is a Markdown file somebody else also writes in, so nothing here may change a character that was not edited. */

export type NoteBlockKind = "properties" | "heading" | "text" | "item" | "quote" | "table" | "code" | "rule";
/** One piece of a note as a writer sees it. Joining text and gap of every block gives the file back exactly. */
export interface NoteBlock { kind: NoteBlockKind; text: string; gap: string; }
export type NotePart = { kind: "same"; text: string } | { kind: "clash"; mine: string; theirs: string };

const blank = /^\s*$/;
const heading = /^ {0,3}#{1,6}(\s|$)/;
const rule = /^ {0,3}([-*_])( *\1){2,} *$/;
const item = /^ {0,3}([-*+]|\d{1,9}[.)])\s/;
const quote = /^ {0,3}>/;
const table = /^ {0,3}\|/;
const fence = /^ {0,3}(`{3,}|~{3,})/;
const indented = /^( {2,}|\t)\S/;

function kindOf(line: string): NoteBlockKind {
  if (heading.test(line)) return "heading";
  if (rule.test(line)) return "rule";
  if (item.test(line)) return "item";
  if (quote.test(line)) return "quote";
  if (table.test(line)) return "table";
  if (fence.test(line)) return "code";
  return "text";
}

export function splitNote(note: string): NoteBlock[] {
  const raw = note.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const lines = raw.map((line) => line.replace(/\r?\n$/, ""));
  const blocks: NoteBlock[] = [];
  const add = (kind: NoteBlockKind, from: number, to: number): number => {
    let next = to;
    while (next < lines.length && blank.test(lines[next] ?? "")) next += 1;
    const last = lines[to - 1] ?? "";
    const text = to > from ? raw.slice(from, to - 1).join("") + last : "";
    const ending = to > from ? (raw[to - 1] ?? "").slice(last.length) : "";
    blocks.push({ kind, text, gap: ending + raw.slice(to, next).join("") });
    return next;
  };
  let at = 0;
  if (/^\uFEFF?---\s*$/.test(lines[0] ?? "")) {
    const end = lines.findIndex((line, index) => index > 0 && /^(---|\.\.\.)\s*$/.test(line));
    if (end > 0) at = add("properties", 0, end + 1);
  }
  if (at === 0 && blank.test(lines[0] ?? "x")) at = add("text", 0, 0);
  while (at < lines.length) {
    const line = lines[at] ?? "";
    const kind = kindOf(line);
    let end = at + 1;
    if (kind === "code") {
      const mark = fence.exec(line)?.[1] ?? "```";
      while (end < lines.length && !(lines[end] ?? "").trim().startsWith(mark)) end += 1;
      end = Math.min(end + 1, lines.length);
    } else if (kind === "quote" || kind === "table") {
      while (end < lines.length && kindOf(lines[end] ?? "") === kind) end += 1;
    } else if (kind === "text") {
      while (end < lines.length && !blank.test(lines[end] ?? "") && kindOf(lines[end] ?? "") === "text") end += 1;
    } else if (kind === "item") {
      // What is indented under an item belongs to it, also after an empty line.
      for (;;) {
        let next = end;
        while (next < lines.length && blank.test(lines[next] ?? "")) next += 1;
        const following = lines[next];
        if (following === undefined || !(indented.test(following) || (next === end && kindOf(following) === "text"))) break;
        end = next + 1;
      }
    }
    at = add(kind, at, end);
  }
  return blocks;
}

function tokens(note: string): string[] { return splitNote(note).flatMap((block) => block.gap ? [block.text, block.gap] : [block.text]); }

/** For every token of the first list, where it stands in the second one, or -1. */
function matches(from: string[], to: string[]): number[] {
  const found = new Array<number>(from.length).fill(-1);
  let start = 0;
  while (start < from.length && start < to.length && from[start] === to[start]) { found[start] = start; start += 1; }
  let fromEnd = from.length;
  let toEnd = to.length;
  while (fromEnd > start && toEnd > start && from[fromEnd - 1] === to[toEnd - 1]) { fromEnd -= 1; toEnd -= 1; found[fromEnd] = toEnd; }
  const rows = fromEnd - start;
  const columns = toEnd - start;
  // Beyond this size the middle counts as rewritten, which can only ask once too often, never lose words.
  if (rows === 0 || columns === 0 || rows * columns > 16_000_000) return found;
  const width = columns + 1;
  const longest = new Uint32Array((rows + 1) * width);
  for (let row = rows - 1; row >= 0; row -= 1) for (let column = columns - 1; column >= 0; column -= 1) {
    longest[row * width + column] = from[start + row] === to[start + column]
      ? (longest[(row + 1) * width + column + 1] ?? 0) + 1
      : Math.max(longest[(row + 1) * width + column] ?? 0, longest[row * width + column + 1] ?? 0);
  }
  for (let row = 0, column = 0; row < rows && column < columns;) {
    if (from[start + row] === to[start + column]) { found[start + row] = start + column; row += 1; column += 1; }
    else if ((longest[(row + 1) * width + column] ?? 0) >= (longest[row * width + column + 1] ?? 0)) row += 1;
    else column += 1;
  }
  return found;
}

/** What stands before and after an untouched run inside a longer one, or null when the run isn't in there whole. */
function around(tokens: string[], run: string[]): [string, string] | null {
  if (run.length === 0 || tokens.length <= run.length) return null;
  const at = tokens.findIndex((_, index) => run.every((token, offset) => tokens[index + offset] === token));
  return at < 0 ? null : [tokens.slice(0, at).join(""), tokens.slice(at + run.length).join("")];
}

/** Puts two edits of the same note together, paragraph by paragraph. A clash is a paragraph both sides changed differently. */
export function mergeNotes(base: string, mine: string, theirs: string): NotePart[] {
  if (mine === theirs || theirs === base) return [{ kind: "same", text: mine }];
  if (mine === base) return [{ kind: "same", text: theirs }];
  const [old, left, right] = [tokens(base), tokens(mine), tokens(theirs)];
  const [inLeft, inRight] = [matches(old, left), matches(old, right)];
  const parts: NotePart[] = [];
  const same = (text: string) => {
    const last = parts.at(-1);
    if (last?.kind === "same") last.text += text; else if (text) parts.push({ kind: "same", text });
  };
  const settle = (before: string[], ours: string[], others: string[]) => {
    const [was, mineNow, theirsNow] = [before.join(""), ours.join(""), others.join("")];
    if (mineNow === theirsNow || theirsNow === was) return same(mineNow);
    if (mineNow === was) return same(theirsNow);
    // One side only wrote something new beside the paragraph the other side changed.
    const [beside, besideTheirs] = [around(ours, before), around(others, before)];
    if (beside && !besideTheirs) return same(beside.join(theirsNow));
    if (besideTheirs && !beside) return same(besideTheirs.join(mineNow));
    parts.push({ kind: "clash", mine: mineNow, theirs: theirsNow });
  };
  let [atOld, atLeft, atRight] = [0, 0, 0];
  for (let index = 0; index <= old.length; index += 1) {
    const nextLeft = index === old.length ? left.length : inLeft[index] ?? -1;
    const nextRight = index === old.length ? right.length : inRight[index] ?? -1;
    if (nextLeft < 0 || nextRight < 0) continue;
    const before = old.slice(atOld, index);
    const ours = left.slice(atLeft, nextLeft);
    const others = right.slice(atRight, nextRight);
    if (before.length === ours.length && ours.length === others.length) before.forEach((_, offset) => settle(before.slice(offset, offset + 1), ours.slice(offset, offset + 1), others.slice(offset, offset + 1)));
    else settle(before, ours, others);
    if (index < old.length) same(old[index] ?? "");
    [atOld, atLeft, atRight] = [index + 1, nextLeft + 1, nextRight + 1];
  }
  return parts;
}

/** The merged note, or null while a clash is open. */
export function mergedText(parts: readonly NotePart[]): string | null {
  return parts.some((part) => part.kind === "clash") ? null : parts.map((part) => part.kind === "same" ? part.text : "").join("");
}

/** Both versions of a paragraph, one under the other. */
export function keepBoth(mine: string, theirs: string): string {
  if (!mine || !theirs) return mine || theirs;
  if (/\n\s*$/.test(mine)) return mine + theirs;
  return `${mine}${kindOf(mine) === "item" && kindOf(theirs) === "item" ? "\n" : "\n\n"}${theirs}`;
}

function plainName(text: string): string {
  return text.normalize("NFC").toLowerCase().replace(/[’‘]/g, "'").replace(/[*_=`~[\]]/g, "").replace(/\s+/g, " ").trim();
}

/** What a block is about: the words of a heading, or the bold words a paragraph starts with. */
export function noteBlockName(block: NoteBlock): string | null {
  const line = block.text.split("\n", 1)[0] ?? "";
  if (block.kind === "heading") return plainName(line.replace(/^\s*#+/, "").replace(/#+\s*$/, ""));
  if (block.kind !== "text" && block.kind !== "item") return null;
  const bold = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?(?:\*\*|__)(.+?)(?:\*\*|__)/.exec(line)?.[1];
  return bold ? plainName(bold) : null;
}

function headingLevel(block: NoteBlock): number { return block.kind === "heading" ? /#+/.exec(block.text)?.[0].length ?? 1 : 7; }

/** The blocks that tell one part of a scene: from the one named after it up to the next one with a name. */
export function noteSection(blocks: readonly NoteBlock[], part: string): { start: number; end: number } | null {
  const wanted = plainName(part).replace(/[.:!?]+$/, "");
  if (!wanted) return null;
  const names = blocks.map(noteBlockName);
  let start = names.findIndex((name) => name?.replace(/[.:!?]+$/, "") === wanted);
  if (start < 0) start = names.findIndex((name) => name?.startsWith(wanted) === true && /^\s*[(:,.–—-]/.test(name.slice(wanted.length)));
  const first = blocks[start];
  if (!first) return null;
  let end = start + 1;
  while (end < blocks.length) {
    const block = blocks[end];
    if (!block || (first.kind === "heading" ? headingLevel(block) <= headingLevel(first) : block.kind === "heading" || block.kind === "rule" || names[end] || (first.kind === "item" && block.kind !== "text"))) break;
    // A paragraph after a list is about the whole list, not about its last item.
    if (first.kind === "item" && blocks[end - 1]?.kind === "item") break;
    end += 1;
  }
  return { start, end };
}

/** A place to write about a part the note doesn't tell yet: after the part before it, in the same form as that one, or else at the end of the story. */
export function addNoteSection(note: string, part: string, earlierParts: readonly string[]): { before: string; text: string; after: string } {
  const blocks = splitNote(note);
  const newline = note.includes("\r\n") ? "\r\n" : "\n";
  let previous: { start: number; end: number } | null = null;
  for (const name of earlierParts) previous = noteSection(blocks, name) ?? previous;
  const example = previous && blocks[previous.start];
  const end = (previous ?? noteSection(blocks, "Story"))?.end ?? blocks.length;
  const name = part.replace(/[.:]+$/, "");
  const number = example?.kind === "item" ? /^\s*(\d+)([.)])/.exec(example.text) : null;
  const join = (some: NoteBlock[]) => some.map((block) => block.text + block.gap).join("");
  const head = join(blocks.slice(0, end)).trimEnd();
  const rest = join(blocks.slice(end));
  const inList = example?.kind === "item";
  const before = !head ? "" : head + newline + (inList ? "" : newline);
  const after = !rest ? newline : newline + (inList && blocks[end]?.kind === "item" ? "" : newline) + rest;
  if (example?.kind === "heading") return { before: `${before}${"#".repeat(headingLevel(example))} ${name}${newline}${newline}`, text: "", after };
  const mark = number ? `${Number(number[1]) + 1}${number[2]} ` : inList ? `${example.text.trim().charAt(0)} ` : "";
  return { before, text: `${mark}**${name}.** `, after };
}

/** What a link or a scene's reference points to, without brackets, shown name, heading, or ending. */
export function noteTarget(reference: string): string {
  const inside = reference.trim().replace(/^!?\[\[/, "").replace(/\]\]$/, "").split("|", 1)[0]?.split("#", 1)[0] ?? "";
  return inside.trim().replace(/^\/+/, "").replace(/\.md$/i, "").normalize("NFC");
}

/** Finds a note as Obsidian does: by its path, or by its name alone wherever it lies. */
export function findNote(reference: string, notes: readonly string[]): string | null {
  const wanted = noteTarget(reference).toLowerCase();
  if (!wanted) return null;
  const plain = (name: string) => name.normalize("NFC").toLowerCase();
  const exact = notes.find((name) => plain(name) === wanted);
  if (exact) return exact;
  const last = wanted.split("/").at(-1) ?? wanted;
  const same = notes.filter((name) => plain(name).endsWith(`/${wanted}`) || plain(name) === last || plain(name).endsWith(`/${last}`));
  return same.sort((left, right) => left.split("/").length - right.split("/").length || left.localeCompare(right))[0] ?? null;
}
