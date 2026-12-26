import { copyFile, mkdir, open, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { AddVoiceInputSchema, LanguageCodeSchema, LineIdSchema, type AddVoiceInput } from "@reed/schema";
import { atomicWriteFile } from "./atomic-write.js";
import { ConflictError, NotFoundError } from "./errors.js";
import type { DialogueNodeRecord, MutationResult } from "./models.js";
import type { ReedProjectPaths } from "./paths.js";
import type { ReedProject } from "./project.js";

/** One recording: voices/<language>/<Line ID>.wav. The name is the link; nothing else has to be kept in step. */
export interface VoiceRecord {
  lineId: string;
  language: string;
  seconds: number;
  breaks: number[];
  modifiedAt: string;
}

export interface CopyVoicesResult { directory: string; copied: string[]; unchanged: number; missing: string[]; }

const BREAKS_FILE = "subtitle-breaks.json";
const MAX_VOICE_BYTES = 100 * 1_024 * 1_024;

function voicePath(paths: ReedProjectPaths, lineId: string, language: string): string {
  return path.join(paths.voices, LanguageCodeSchema.parse(language), `${LineIdSchema.parse(lineId)}.wav`);
}

/** Reads the length out of a WAV file's header without loading the sound. */
export async function wavSeconds(filePath: string): Promise<number | null> {
  const file = await open(filePath, "r");
  try {
    const { size } = await file.stat();
    const head = Buffer.alloc(12);
    await file.read(head, 0, 12, 0);
    if (head.toString("latin1", 0, 4) !== "RIFF" || head.toString("latin1", 8, 12) !== "WAVE") return null;
    let byteRate = 0;
    for (let offset = 12; offset + 8 <= size;) {
      const chunk = Buffer.alloc(20);
      const { bytesRead } = await file.read(chunk, 0, 20, offset);
      if (bytesRead < 8) return null;
      const name = chunk.toString("latin1", 0, 4);
      const length = chunk.readUInt32LE(4);
      if (name === "fmt ") byteRate = chunk.readUInt32LE(16);
      // Some recorders leave the length open; then the sound runs to the end of the file.
      if (name === "data") return byteRate > 0 ? Math.min(length, size - offset - 8) / byteRate : null;
      offset += 8 + length + length % 2;
    }
    return null;
  } finally { await file.close(); }
}

async function readBreaks(folder: string): Promise<Record<string, number[]>> {
  const text = await readFile(path.join(folder, BREAKS_FILE), "utf8").catch(() => null);
  if (text === null) return {};
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new ConflictError(`${BREAKS_FILE} is not valid JSON`, { folder }); }
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).flatMap(([lineId, breaks]) =>
    Array.isArray(breaks) && breaks.every((second) => typeof second === "number") ? [[lineId, breaks as number[]]] : []));
}

export async function listVoices(paths: ReedProjectPaths): Promise<VoiceRecord[]> {
  const languages = (await readdir(paths.voices, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const voices: VoiceRecord[] = [];
  for (const language of languages) {
    const folder = path.join(paths.voices, language);
    const breaks = await readBreaks(folder).catch((): Record<string, number[]> => ({}));
    for (const name of (await readdir(folder)).filter((entry) => entry.endsWith(".wav") && !entry.startsWith(".")).sort()) {
      const filePath = path.join(folder, name);
      const lineId = name.slice(0, -4);
      // A file may be replaced while the folder is read.
      const [seconds, info] = await Promise.all([wavSeconds(filePath).catch(() => null), stat(filePath).catch(() => null)]);
      if (seconds !== null && info) voices.push({ lineId, language, seconds, breaks: breaks[lineId] ?? [], modifiedAt: info.mtime.toISOString() });
    }
  }
  return voices;
}

export async function readVoice(paths: ReedProjectPaths, lineId: string, language: string): Promise<Buffer> {
  const bytes = await readFile(voicePath(paths, lineId, language)).catch(() => null);
  if (!bytes) throw new NotFoundError("Voice", `${language}/${lineId}`);
  return bytes;
}

/** Copies a WAV file into the project as a line's voice. A newer take replaces the old one under the same name. */
export async function addVoice(reed: ReedProject, rawInput: AddVoiceInput): Promise<MutationResult<DialogueNodeRecord>> {
  const input = AddVoiceInputSchema.parse(rawInput);
  const node = reed.getNodeByLineId(input.lineId);
  const language = input.language ?? node.spokenLanguage;
  if (!reed.getProject().languages.includes(language)) throw new ConflictError("Language is not enabled for this project", { language });
  if (node.voiceStatus === "final") throw new ConflictError("This line's voice is final. Set it to rework before replacing it.", { lineId: input.lineId });
  const source = path.resolve(input.filePath);
  const info = await stat(source).catch(() => null);
  if (!info?.isFile()) throw new NotFoundError("Voice file", source);
  if (info.size > MAX_VOICE_BYTES) throw new ConflictError("Voice files can be at most 100 MB", { filePath: source, bytes: info.size });
  const seconds = await wavSeconds(source);
  if (seconds === null) throw new ConflictError("Voices must be WAV files", { filePath: source });
  if (input.breaks.some((second, index) => second >= seconds || second <= (input.breaks[index - 1] ?? 0))) throw new ConflictError("Subtitle breaks must rise and lie inside the voice", { lineId: input.lineId, breaks: input.breaks, seconds });

  const destination = voicePath(reed.paths, input.lineId, language);
  const folder = path.dirname(destination);
  await mkdir(folder, { recursive: true });
  const breaks = await readBreaks(folder);
  if (source !== destination) {
    const temporary = path.join(folder, `.${input.lineId}-${process.pid}.tmp`);
    try { await copyFile(source, temporary); await rename(temporary, destination); }
    finally { await rm(temporary, { force: true }); }
  }
  const { [input.lineId]: before, ...others } = breaks;
  const next = input.breaks.length > 0 ? { ...others, [input.lineId]: input.breaks } : others;
  if (before || input.breaks.length > 0) await atomicWriteFile(path.join(folder, BREAKS_FILE), `${JSON.stringify(Object.fromEntries(Object.entries(next).sort(([left], [right]) => left.localeCompare(right))), null, 2)}\n`);
  return reed.setVoiceStatus({ lineId: input.lineId, status: input.status, source: input.source, force: false });
}

/** Adds every file in a folder that is named after a Line ID, with the folder's subtitle-breaks.json when there is one. */
export async function addVoices(reed: ReedProject, folder: string, options: Pick<AddVoiceInput, "language" | "status" | "source"> = {}): Promise<{ added: string[]; unknown: string[] }> {
  const source = path.resolve(folder);
  const names = await readdir(source).catch(() => null);
  if (!names) throw new NotFoundError("Voice folder", source);
  const known = new Set(spokenLines(reed).map((node) => node.lineId));
  const breaks = await readBreaks(source);
  const added: string[] = [];
  const unknown: string[] = [];
  for (const name of names.filter((entry) => entry.toLowerCase().endsWith(".wav") && !entry.startsWith(".")).sort()) {
    const lineId = name.slice(0, -4);
    if (!known.has(lineId)) { unknown.push(name); continue; }
    await addVoice(reed, { ...options, lineId, filePath: path.join(source, name), breaks: breaks[lineId] ?? [] });
    added.push(lineId);
  }
  return { added, unknown };
}

function spokenLines(reed: ReedProject): DialogueNodeRecord[] {
  return reed.listConversations().flatMap((conversation) => reed.getConversation(conversation.id).nodes).filter((node) => node.kind === "line" || node.kind === "choice");
}

/** Puts the voices of every line where the game reads them: <directory>/<language>/<Line ID>.wav. Other files there are left alone. */
export async function copyVoices(reed: ReedProject, directory: string): Promise<CopyVoicesResult> {
  const target = path.resolve(directory);
  const voices = await listVoices(reed.paths);
  const lines = new Set(spokenLines(reed).map((node) => node.lineId));
  const copied: string[] = [];
  let unchanged = 0;
  for (const voice of voices.filter((candidate) => lines.has(candidate.lineId))) {
    const source = voicePath(reed.paths, voice.lineId, voice.language);
    const destination = path.join(target, voice.language, `${voice.lineId}.wav`);
    const bytes = await readFile(source);
    if (await readFile(destination).then((existing) => existing.equals(bytes), () => false)) { unchanged += 1; continue; }
    await atomicWriteFile(destination, bytes);
    copied.push(`${voice.language}/${voice.lineId}`);
  }
  for (const language of new Set(voices.map((voice) => voice.language))) {
    const breaks = await readFile(path.join(reed.paths.voices, language, BREAKS_FILE), "utf8").catch(() => null);
    if (breaks !== null) await atomicWriteFile(path.join(target, language, BREAKS_FILE), breaks);
  }
  const recorded = new Set(voices.map((voice) => voice.lineId));
  return { directory: target, copied, unchanged, missing: [...lines].filter((lineId) => !recorded.has(lineId)).sort() };
}
