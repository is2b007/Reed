import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb } from "pdf-lib";
import { formatStoryboardSeconds, storyboardPace, type StoryboardItemKind, type StoryboardPictureSlot } from "@reed/schema";
import { atomicWriteFile } from "./atomic-write.js";
import { ConflictError, NotFoundError } from "./errors.js";
import { namedFaces } from "./faces.js";
import type { SceneRecord, StoryboardItemRecord } from "./models.js";
import type { ReedProjectPaths } from "./paths.js";
import { drawRichLine, loadPdfFonts, wrapRichText } from "./pdf-text.js";
import type { ReedProject } from "./project.js";

const MAX_PICTURE_BYTES = 40 * 1_024 * 1_024;

function pictureType(bytes: Uint8Array): { extension: "png" | "jpg"; mime: "image/png" | "image/jpeg" } | null {
  if ([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((value, index) => bytes[index] === value)) return { extension: "png", mime: "image/png" };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { extension: "jpg", mime: "image/jpeg" };
  return null;
}

function filePart(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "item";
}

export function groupStoryboardParts<T extends { part: string }>(items: readonly T[]): T[] {
  const parts = new Map<string, T[]>();
  for (const item of items) {
    const group = parts.get(item.part);
    if (group) group.push(item);
    else parts.set(item.part, [item]);
  }
  return [...parts.values()].flat();
}

/** Continues the numbering of a part (B4, B5). A new part takes the next free letter; play blocks count P1, P2. */
export function nextStoryboardLabel(items: ReadonlyArray<Pick<StoryboardItemRecord, "kind" | "label" | "part">>, kind: StoryboardItemKind, part: string): string {
  const numbered = items.flatMap((item) => {
    const match = /^(.*?)(\d+)$/u.exec(item.label);
    return match ? [{ ...item, prefix: match[1] ?? "", number: Number(match[2]) }] : [];
  });
  const used = new Set(numbered.map((item) => item.prefix));
  const prefix = kind === "play" ? "P"
    : numbered.filter((item) => item.kind === "shot" && item.part === part).at(-1)?.prefix
      ?? [..."ABCDEFGHIJKLMNOQRSTUVWXYZ"].find((letter) => !used.has(letter)) ?? "S";
  const highest = Math.max(0, ...numbered.filter((item) => item.prefix === prefix).map((item) => item.number));
  return `${prefix}${highest + 1}`;
}

/** Copies an image into <project>/storyboard/<scene>/ and returns its path relative to the project. Files are named by content and never overwritten. */
export async function storeStoryboardPicture(paths: ReedProjectPaths, filePath: string, target: { sceneSlug: string; label: string; slot: StoryboardPictureSlot }): Promise<string> {
  return storePicture(paths, filePath, filePart(target.sceneSlug), `${filePart(target.label)}-${target.slot}`);
}

export async function storeFacePicture(paths: ReedProjectPaths, filePath: string, characterId: string, face: string): Promise<string> {
  return storePicture(paths, filePath, path.posix.join("faces", characterId), face);
}

async function storePicture(paths: ReedProjectPaths, filePath: string, folder: string, name: string): Promise<string> {
  const source = path.resolve(filePath);
  const info = await stat(source).catch(() => null);
  if (!info?.isFile()) throw new NotFoundError("Image file", source);
  if (info.size > MAX_PICTURE_BYTES) throw new ConflictError("Storyboard images can be at most 40 MB", { filePath: source, bytes: info.size });
  const bytes = await readFile(source);
  const type = pictureType(bytes);
  if (!type) throw new ConflictError("Storyboard images must be PNG or JPEG files", { filePath: source });
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 10);
  const relative = path.posix.join("storyboard", folder, `${name}-${hash}.${type.extension}`);
  const destination = path.join(paths.root, relative);
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, bytes, { flag: "wx" }).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
  return relative;
}

/** Reads a picture stored by Reed. Paths that leave the storyboard folder are refused, also when they come from an edited project file. */
export async function readStoryboardPicture(paths: ReedProjectPaths, relativePath: string): Promise<{ bytes: Buffer; mime: "image/png" | "image/jpeg" }> {
  const target = path.resolve(paths.root, relativePath);
  const inside = path.relative(paths.storyboard, target);
  if (!inside || inside.startsWith("..") || path.isAbsolute(inside)) throw new ConflictError("Storyboard pictures must stay inside the project's storyboard folder", { relativePath });
  const bytes = await readFile(target).catch(() => null);
  if (!bytes) throw new NotFoundError("Storyboard picture", relativePath);
  const type = pictureType(bytes);
  if (!type) throw new ConflictError("Storyboard images must be PNG or JPEG files", { relativePath });
  return { bytes, mime: type.mime };
}

export function shownStoryboardPicture(item: Pick<StoryboardItemRecord, "shownPicture" | "picturePath" | "drawingPath">): string | null {
  return item.shownPicture === "drawing" ? item.drawingPath ?? item.picturePath : item.picturePath ?? item.drawingPath;
}

/** The storyboard as a game engine needs it: ordered cuts, their lengths, and the Line IDs spoken in each. */
export function buildStoryboardExport(reed: ReedProject) {
  const project = reed.getProject();
  const speakers = new Map(reed.listCharacters().map((character) => [character.id, character.name]));
  const lines = new Map(reed.listConversations().flatMap((conversation) => reed.getConversation(conversation.id).nodes).map((node) => [node.lineId, node]));
  const items = reed.listStoryboard();
  return {
    generatedBy: "Reed",
    schemaVersion: project.schemaVersion,
    project: { id: project.id, name: project.name, slug: project.slug },
    scenes: reed.listScenes().flatMap((scene) => {
      const own = items.filter((item) => item.sceneId === scene.id);
      if (own.length === 0) return [];
      const pace = storyboardPace(own);
      return [{
        id: scene.id, slug: scene.slug, name: scene.name, beatRef: scene.beatRef,
        watchSeconds: pace.watchSeconds, playSeconds: pace.playSeconds, longestWatchSeconds: pace.longestWatch?.seconds ?? 0,
        items: own.map((item) => ({
          id: item.id, kind: item.kind, label: item.label, part: item.part, title: item.title, description: item.description,
          camera: item.camera, lensMm: item.lensMm, gameView: item.gameView,
          seconds: item.seconds, secondsAreEstimate: item.kind === "play",
          sound: item.sound, startsWhen: item.startsWhen, endsWhen: item.endsWhen,
          lines: item.lineIds.flatMap((lineId) => {
            const node = lines.get(lineId);
            return node ? [{ lineId, file: `${lineId}.wav`, speaker: node.speakerCharacterId ? speakers.get(node.speakerCharacterId) ?? "" : "", faces: namedFaces(node.faces, speakers) }] : [];
          }),
          faces: namedFaces(item.faces, speakers),
          picture: item.picturePath, drawing: item.drawingPath,
        })),
      }];
    }),
  };
}

export async function exportStoryboard(reed: ReedProject, options: { outputDirectory?: string } = {}): Promise<{ jsonPath: string; scenes: number; items: number }> {
  const outputDirectory = path.resolve(options.outputDirectory ?? path.join(reed.paths.exports, "storyboard"));
  const value = buildStoryboardExport(reed);
  const jsonPath = path.join(outputDirectory, "reed-storyboard.json");
  await atomicWriteFile(jsonPath, `${JSON.stringify(value, null, 2)}\n`);
  return { jsonPath, scenes: value.scenes.length, items: value.scenes.reduce((total, scene) => total + scene.items.length, 0) };
}

/** A4 pages with the picture on the left, an empty box of the same size to draw in, and the shot's words below. */
export async function exportStoryboardSheets(reed: ReedProject, options: { sceneId: string; language?: string; outputDirectory?: string }): Promise<{ pdfPath: string; pages: number; items: number }> {
  const scene: SceneRecord | undefined = reed.listScenes().find((candidate) => candidate.id === options.sceneId);
  if (!scene) throw new NotFoundError("Scene", options.sceneId);
  const items = reed.listStoryboard(scene.id);
  if (items.length === 0) throw new ConflictError("This scene has no storyboard to print", { sceneId: scene.id });
  const project = reed.getProject();
  const language = options.language ?? project.defaultLanguage;
  const speakers = new Map(reed.listCharacters().map((character) => [character.id, character.name]));
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(`${project.name} - ${scene.name} - storyboard`);
  pdf.setAuthor("Reed");
  const fonts = await loadPdfFonts(pdf);
  const ink = rgb(0.09, 0.12, 0.1);
  const muted = rgb(0.38, 0.42, 0.39);
  const line = rgb(0.6, 0.64, 0.61);
  const boxWidth = 252;
  const boxHeight = 189;
  const rowHeight = 252;
  let page = pdf.addPage([595, 842]);
  let row = 0;
  for (const item of items) {
    if (row === 3) { page = pdf.addPage([595, 842]); row = 0; }
    if (row === 0) drawRichLine(page, `${project.name} · ${scene.name}`, 40, 814, 9, muted, fonts);
    const top = 800 - row * rowHeight;
    const bottom = top - boxHeight;
    for (const x of [40, 303]) page.drawRectangle({ x, y: bottom, width: boxWidth, height: boxHeight, borderColor: line, borderWidth: 0.75 });
    const shown = shownStoryboardPicture(item);
    const picture = shown ? await readStoryboardPicture(reed.paths, shown).catch(() => null) : null;
    if (picture) {
      const image = picture.mime === "image/png" ? await pdf.embedPng(picture.bytes) : await pdf.embedJpg(picture.bytes);
      const fit = image.scaleToFit(boxWidth, boxHeight);
      page.drawImage(image, { x: 40 + (boxWidth - fit.width) / 2, y: bottom + (boxHeight - fit.height) / 2, width: fit.width, height: fit.height });
    } else if (item.kind === "play") {
      drawRichLine(page, "PLAY", 52, top - 24, 8, muted, fonts, true);
      wrapRichText(item.title || item.label, fonts, 15, boxWidth - 24, true).slice(0, 2).forEach((text, index) => drawRichLine(page, text, 52, top - 48 - index * 19, 15, ink, fonts, true));
    }
    const length = item.seconds === null ? "" : item.kind === "play" ? `about ${formatStoryboardSeconds(item.seconds)}` : `${item.seconds} s`;
    const lens = item.kind === "play" ? "" : item.gameView ? "game camera" : item.lensMm ? `${item.lensMm} mm` : "";
    drawRichLine(page, [item.label, item.part, lens, length].filter(Boolean).join("  ·  "), 40, bottom - 13, 8.5, ink, fonts, true);
    const words = [
      ...wrapRichText(item.description, fonts, 8, 515).filter(Boolean).map((text) => ({ text, color: ink })),
      ...item.lineIds.flatMap((lineId) => {
        let node;
        try { node = reed.getNodeByLineId(lineId); } catch { return []; }
        const text = node.texts.find((entry) => entry.language === language)?.text ?? "";
        const speaker = node.speakerCharacterId ? speakers.get(node.speakerCharacterId) : undefined;
        return wrapRichText(`${speaker ? `${speaker}: ` : ""}${text}`, fonts, 8, 515).map((value) => ({ text: value, color: muted }));
      }),
    ];
    words.slice(0, 3).forEach((entry, index) => {
      const cut = index === 2 && words.length > 3 ? `${entry.text} …` : entry.text;
      drawRichLine(page, cut, 40, bottom - 25 - index * 10.5, 8, entry.color, fonts);
    });
    row += 1;
  }
  const outputDirectory = path.resolve(options.outputDirectory ?? path.join(reed.paths.exports, "storyboard"));
  const pdfPath = path.join(outputDirectory, `${filePart(scene.slug)}-sheets.pdf`);
  await mkdir(outputDirectory, { recursive: true });
  await writeFile(pdfPath, await pdf.save());
  return { pdfPath, pages: pdf.getPageCount(), items: items.length };
}
