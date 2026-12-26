import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ReedProject, addVoice, addVoices, copyVoices, listVoices, readVoice, wavSeconds } from "../src/index.js";

const openProjects: ReedProject[] = [];
afterEach(() => { while (openProjects.length > 0) openProjects.pop()?.close(); });

/** Silence, 8 kHz mono 16 bit, with an extra chunk before the sound as many recorders write it. */
function wav(seconds: number, fill = 0): Buffer {
  const sound = Buffer.alloc(seconds * 16_000, fill);
  const head = Buffer.alloc(36);
  head.write("RIFF"); head.writeUInt32LE(4 + 24 + 12 + 8 + sound.length, 4); head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(8_000, 24); head.writeUInt32LE(16_000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  const note = Buffer.from("LIST\u0003\u0000\u0000\u0000abc\u0000", "latin1");
  const data = Buffer.alloc(8); data.write("data"); data.writeUInt32LE(sound.length, 4);
  return Buffer.concat([head, note, data, sound]);
}

async function createStory() {
  const root = await mkdtemp(path.join(os.tmpdir(), "reed-voices-"));
  const project = await ReedProject.create(root, { name: "Harbour", slug: "harbour", languages: ["en", "el"], defaultLanguage: "en" });
  openProjects.push(project);
  const scene = (await project.createScene({ name: "Arrival", slug: "arrival" })).value;
  const conversation = (await project.createConversation({ sceneId: scene.id, title: "First meeting" })).value;
  const add = async (text: string) => (await project.addNode({ conversationId: conversation.id, text, spokenLanguage: "el" } as Parameters<ReedProject["addNode"]>[0])).value;
  const takes = path.join(root, "takes");
  await mkdir(takes);
  return { root, project, takes, first: await add("Το καράβι άργησε. | Πάλι."), second: await add("Ναι.") };
}

describe("voices", () => {
  it("keeps a voice under its Line ID in the language that is heard, and a new take replaces it", async () => {
    const { project, takes, first } = await createStory();
    const take = path.join(takes, "take 3.wav");
    await writeFile(take, wav(3));
    const added = await addVoice(project, { lineId: first.lineId, filePath: take, breaks: [2.25] });
    expect(added.value.voiceStatus).toBe("placeholder");
    expect(await listVoices(project.paths)).toEqual([expect.objectContaining({ lineId: first.lineId, language: "el", seconds: 3, breaks: [2.25] })]);

    await writeFile(take, wav(5, 1));
    await addVoice(project, { lineId: first.lineId, filePath: take, status: "recorded" });
    expect(await listVoices(project.paths)).toEqual([expect.objectContaining({ seconds: 5, breaks: [] })]);
    expect(await readVoice(project.paths, first.lineId, "el")).toEqual(wav(5, 1));
    expect(await readFile(take)).toEqual(wav(5, 1));
  });

  it("refuses what is not a voice", async () => {
    const { project, takes, first } = await createStory();
    const file = path.join(takes, "song.wav");
    await writeFile(file, "ID3 not a wav file at all");
    expect(await wavSeconds(file)).toBeNull();
    await expect(addVoice(project, { lineId: first.lineId, filePath: file })).rejects.toThrow("must be WAV");
    await writeFile(file, wav(2));
    await expect(addVoice(project, { lineId: first.lineId, filePath: file, breaks: [2.5] })).rejects.toThrow("inside the voice");
    await expect(addVoice(project, { lineId: first.lineId, filePath: file, language: "de" })).rejects.toThrow("not enabled");
    await expect(readVoice(project.paths, "../../secret", "el")).rejects.toThrow();
    expect(await listVoices(project.paths)).toEqual([]);
  });

  it("asks for a new placeholder only when the words that are heard change", async () => {
    const { project, takes, second } = await createStory();
    await writeFile(path.join(takes, "a.wav"), wav(1));
    await addVoice(project, { lineId: second.lineId, filePath: path.join(takes, "a.wav") });
    expect((await project.setNodeText({ lineId: second.lineId, language: "en", text: "Yes.", source: "human", force: false })).value.voiceStatus).toBe("placeholder");
    expect((await project.setNodeText({ lineId: second.lineId, language: "el", text: "Όχι.", source: "human", force: false })).value.voiceStatus).toBe("rework");
  });

  it("takes in a folder and hands the voices on to the game", async () => {
    const { root, project, takes, first, second } = await createStory();
    await writeFile(path.join(takes, `${first.lineId}.wav`), wav(4));
    await writeFile(path.join(takes, "old-idea-1234.wav"), wav(1));
    await writeFile(path.join(takes, "subtitle-breaks.json"), JSON.stringify({ [first.lineId]: [2] }));
    expect(await addVoices(project, takes)).toEqual({ added: [first.lineId], unknown: ["old-idea-1234.wav"] });

    const game = path.join(root, "game");
    expect(await copyVoices(project, game)).toMatchObject({ copied: [`el/${first.lineId}`], unchanged: 0, missing: [second.lineId] });
    expect(await readFile(path.join(game, "el", `${first.lineId}.wav`))).toEqual(wav(4));
    expect(JSON.parse(await readFile(path.join(game, "el", "subtitle-breaks.json"), "utf8"))).toEqual({ [first.lineId]: [2] });
    expect(await copyVoices(project, game)).toMatchObject({ copied: [], unchanged: 1 });
  });
});
