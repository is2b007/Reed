import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ReedProject, addFacePictures, createProjectSnapshot, exportPixelCrushers, listFacePictures, readStoryboardPicture } from "../src/index.js";

const openProjects: ReedProject[] = [];
afterEach(() => { while (openProjects.length > 0) openProjects.pop()?.close(); });

const png = (fill: number) => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, fill]);

async function createStory() {
  const root = await mkdtemp(path.join(os.tmpdir(), "reed-faces-"));
  const project = await ReedProject.create(root, { name: "Harbour", slug: "harbour", languages: ["en"], defaultLanguage: "en" });
  openProjects.push(project);
  const cast = async (name: string) => (await project.upsertCharacter({ name } as Parameters<ReedProject["upsertCharacter"]>[0])).value.id;
  const keeper = await cast("Keeper");
  const maria = await cast("Maria");
  const scene = (await project.createScene({ name: "Arrival", slug: "arrival" })).value;
  const conversation = (await project.createConversation({ sceneId: scene.id, title: "First meeting" })).value;
  const line = (await project.addNode({ conversationId: conversation.id, text: "The lamp is out.", speakerCharacterId: keeper } as Parameters<ReedProject["addNode"]>[0])).value;
  const shot = (await project.addStoryboardItem({ sceneId: scene.id, kind: "shot", seconds: 6, lineIds: [line.lineId] })).value;
  return { root, project, keeper, maria, line, shot };
}

describe("faces", () => {
  it("exports the faces of a line and of a moment without words", async () => {
    const { root, project, keeper, maria, line, shot } = await createStory();
    await project.updateNode({ lineId: line.lineId, faces: [{ characterId: maria, face: "Afraid", at: 1.5 }, { characterId: keeper, face: "worried" }] });
    await project.updateStoryboardItem({ id: shot.id, faces: [{ characterId: maria, face: "sad", at: 5 }] });
    expect(project.getNodeByLineId(line.lineId).faces).toEqual([{ characterId: keeper, face: "worried", at: 0 }, { characterId: maria, face: "afraid", at: 1.5 }]);

    const { outputs, storyboardPath } = await exportPixelCrushers(project, { outputDirectory: path.join(root, "out"), allowInvalid: true });
    const database = JSON.parse(await readFile(outputs[0]?.filePath ?? "", "utf8")) as { conversations: Array<{ dialogueEntries: Array<{ fields: Array<{ title: string; value: string }> }> }> };
    const values = database.conversations[0]?.dialogueEntries.map((entry) => entry.fields.find((field) => field.title === "Faces")?.value);
    expect(values).toEqual([undefined, "Keeper=worried; Maria=afraid@1.5"]);
    const storyboard = JSON.parse(await readFile(storyboardPath ?? "", "utf8")) as { scenes: Array<{ items: Array<{ faces: unknown; lines: Array<{ faces: unknown }> }> }> };
    const exported = storyboard.scenes[0]?.items[0];
    expect(exported?.faces).toEqual([{ character: "Maria", face: "sad", at: 5 }]);
    expect(exported?.lines[0]?.faces).toEqual([{ character: "Keeper", face: "worried", at: 0 }, { character: "Maria", face: "afraid", at: 1.5 }]);
  });

  it("leaves no trace in a project without faces, so older versions still open it", async () => {
    const { project, keeper, line, shot } = await createStory();
    await project.updateNode({ lineId: line.lineId, faces: [{ characterId: keeper, face: "worried" }] });
    await project.updateNode({ lineId: line.lineId, faces: [] });
    await project.updateStoryboardItem({ id: shot.id, faces: [] });
    expect(JSON.stringify(createProjectSnapshot(project))).not.toContain('"faces"');
  });

  it("refuses two faces at once for one person, and people who are not in the cast", async () => {
    const { project, keeper, line, shot } = await createStory();
    await expect(project.updateNode({ lineId: line.lineId, faces: [{ characterId: keeper, face: "sad" }, { characterId: keeper, face: "happy" }] })).rejects.toThrow("only one face");
    await expect(project.updateStoryboardItem({ id: shot.id, faces: [{ characterId: "8d7cbb8e-6a5e-4d0c-9a55-0a4c5c0d7a11", face: "sad" }] })).rejects.toThrow();
  });

  it("keeps one picture for each face, and a newer one replaces it", async () => {
    const { root, project, keeper } = await createStory();
    const folder = path.join(root, "takes");
    await mkdir(folder);
    await writeFile(path.join(folder, "Worried.png"), png(1));
    await writeFile(path.join(folder, "two words.png"), png(1));
    expect(await addFacePictures(project, keeper, folder)).toEqual({ added: ["worried"], unknown: ["two words.png"] });
    await writeFile(path.join(folder, "Worried.png"), png(2));
    await addFacePictures(project, keeper, folder);
    const pictures = await listFacePictures(project.paths);
    expect(pictures).toEqual([expect.objectContaining({ characterId: keeper, face: "worried" })]);
    expect((await readStoryboardPicture(project.paths, pictures[0]?.picturePath ?? "")).bytes).toEqual(png(2));
  });
});
