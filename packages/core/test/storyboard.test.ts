import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it } from "vitest";
import {
  ReedProject, buildStoryboardExport, createProjectSnapshot, exportPixelCrushers, exportStoryboardSheets, readStoryboardPicture, storyboardPace, validateProject,
} from "../src/index.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const openProjects: ReedProject[] = [];

async function createStory() {
  const root = await mkdtemp(path.join(os.tmpdir(), "reed-storyboard-"));
  const project = await ReedProject.create(root, { name: "Harbour", slug: "harbour", languages: ["en", "el"], defaultLanguage: "en" });
  openProjects.push(project);
  const scene = (await project.createScene({ name: "Arrival", slug: "arrival" })).value;
  const conversation = (await project.createConversation({ sceneId: scene.id, title: "First meeting" })).value;
  const line = (await project.addNode({ conversationId: conversation.id, text: "The ferry is late.", isTerminal: true } as Parameters<ReedProject["addNode"]>[0])).value;
  return { root, project, scene, line };
}

const labels = (project: ReedProject, sceneId: string) => project.listStoryboard(sceneId).map((item) => `${item.part}:${item.label}`);

afterEach(() => { while (openProjects.length > 0) openProjects.pop()?.close(); });

describe("storyboards", () => {
  it("numbers shots by part, counts play blocks on their own, and logs every change", async () => {
    const { project, scene, line } = await createStory();
    const version = project.getProject().version;
    const first = await project.addStoryboardItem({ sceneId: scene.id, part: "The pier", description: "Fog over the water", seconds: 8, lineIds: [line.lineId], expectedVersion: version });
    await project.addStoryboardItem({ sceneId: scene.id, part: "The pier", seconds: 4 });
    await project.addStoryboardItem({ sceneId: scene.id, kind: "play", title: "Carry the crates", seconds: 90 });
    await project.addStoryboardItem({ sceneId: scene.id, part: "The boat", seconds: 5 });
    await project.addStoryboardItem({ sceneId: scene.id, part: "The pier", seconds: 3 });

    expect(labels(project, scene.id)).toEqual(["The pier:A1", "The pier:A2", "The pier:P1", "The pier:A3", "The boat:B1"]);
    expect(project.listStoryboard(scene.id).map((item) => item.position)).toEqual([0, 1, 2, 3, 4]);
    expect(first.version).toBe(version + 1);
    expect(project.getChanges().at(-1)).toMatchObject({ operation: "storyboard.add", aggregateType: "project" });
    await expect(project.addStoryboardItem({ sceneId: scene.id, expectedVersion: version })).rejects.toMatchObject({ code: "STALE_VERSION" });
    await expect(project.addStoryboardItem({ sceneId: scene.id, label: "A1" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(project.addStoryboardItem({ sceneId: scene.id, lineIds: ["arrival-missing"] })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("moves shots and whole parts while keeping every part together", async () => {
    const { project, scene } = await createStory();
    await project.importStoryboard({ sceneId: scene.id, items: [
      { part: "One", label: "A1" }, { part: "One", label: "A2" }, { part: "Two", label: "B1" }, { part: "Two", label: "B2" },
    ] });
    const id = (label: string) => project.listStoryboard(scene.id).find((item) => item.label === label)?.id ?? "";

    await project.moveStoryboardItem({ id: id("A2"), beforeId: id("A1") });
    expect(labels(project, scene.id)).toEqual(["One:A2", "One:A1", "Two:B1", "Two:B2"]);
    await project.moveStoryboardItem({ id: id("A2"), beforeId: id("B2") });
    expect(labels(project, scene.id)).toEqual(["One:A1", "Two:B1", "Two:A2", "Two:B2"]);
    await project.updateStoryboardItem({ id: id("A2"), part: "One" });
    expect(labels(project, scene.id)).toEqual(["One:A1", "One:A2", "Two:B1", "Two:B2"]);
    await project.moveStoryboardItem({ id: id("B1"), part: "Two" });
    expect(labels(project, scene.id)).toEqual(["One:A1", "One:A2", "Two:B2", "Two:B1"]);

    await project.updateStoryboardPart({ sceneId: scene.id, part: "Two", name: "Δύο", beforePart: "One" });
    expect(labels(project, scene.id)).toEqual(["Δύο:B2", "Δύο:B1", "One:A1", "One:A2"]);
    await expect(project.updateStoryboardPart({ sceneId: scene.id, part: "Δύο", name: "One" })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("copies pictures into the project, shows the newest, and keeps replaced files", async () => {
    const { root, project, scene } = await createStory();
    const item = (await project.addStoryboardItem({ sceneId: scene.id })).value;
    const source = path.join(root, "sketch.png");
    await writeFile(source, png);
    const framed = (await project.setStoryboardPicture({ id: item.id, filePath: source })).value;
    expect(framed.picturePath).toMatch(/^storyboard\/arrival\/a1-picture-[0-9a-f]{10}\.png$/);
    expect((await readStoryboardPicture(project.paths, framed.picturePath ?? "")).bytes.equals(png)).toBe(true);

    const drawn = (await project.setStoryboardPicture({ id: item.id, slot: "drawing", filePath: source })).value;
    expect(drawn.shownPicture).toBe("drawing");
    const cleared = (await project.setStoryboardPicture({ id: item.id, slot: "drawing", filePath: null })).value;
    expect(cleared).toMatchObject({ shownPicture: "picture", drawingPath: null, picturePath: framed.picturePath });
    expect(await readdir(path.join(root, "storyboard", "arrival"))).toHaveLength(2);

    await writeFile(path.join(root, "notes.png"), "not an image");
    await expect(project.setStoryboardPicture({ id: item.id, filePath: path.join(root, "notes.png") })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(readStoryboardPicture(project.paths, "storyboard/../sketch.png")).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("imports all or nothing and deletes only with the matching label", async () => {
    const { project, scene } = await createStory();
    await expect(project.importStoryboard({ sceneId: scene.id, items: [{ label: "A1" }, { label: "A1" }] })).rejects.toMatchObject({ code: "CONFLICT" });
    expect(project.listStoryboard()).toEqual([]);
    const item = (await project.addStoryboardItem({ sceneId: scene.id })).value;
    await expect(project.deleteStoryboardItem({ id: item.id, confirmation: "A2" })).rejects.toMatchObject({ code: "GUARDRAIL" });
    await project.deleteStoryboardItem({ id: item.id, confirmation: "A1" });
    expect(project.listStoryboard()).toEqual([]);
    expect(project.getChanges().at(-1)?.changes).toMatchObject({ deleted: { label: "A1" } });
  });

  it("adds up what is watched and played, and finds the longest wait for play", () => {
    const shot = (id: string, part: string, seconds: number | null) => ({ id, kind: "shot" as const, part, title: "", seconds });
    const play = (id: string, seconds: number) => ({ id, kind: "play" as const, part: "One", title: id, seconds });
    const pace = storyboardPace([shot("a", "One", 10), shot("b", "One", 5), play("p", 60), shot("c", "Two", 8), shot("d", "Three", 12), shot("e", "Three", null)]);
    expect(pace).toMatchObject({ watchSeconds: 35, playSeconds: 60, longestWatch: { seconds: 20, firstSegment: 2, lastSegment: 3 } });
    expect(pace.segments.map((segment) => [segment.kind, segment.title, segment.seconds])).toEqual([["shot", "One", 15], ["play", "p", 60], ["shot", "Two", 8], ["shot", "Three", 12]]);
    expect(storyboardPace([]).longestWatch).toBeNull();
  });

  it("travels with exports and warns about lines that left the script", async () => {
    const { root, project, scene, line } = await createStory();
    // Reed versions from before storyboards refuse unknown fields, so an empty storyboard must leave no trace.
    expect(createProjectSnapshot(project)).not.toHaveProperty("storyboard");
    const source = path.join(root, "sketch.png");
    await writeFile(source, png);
    await project.importStoryboard({ sceneId: scene.id, items: [
      { label: "A1", description: "Ομίχλη πάνω στο νερό", lensMm: 50, seconds: 8, lineIds: [line.lineId], picture: source },
      { kind: "play", title: "Carry the crates", seconds: 90 },
      { gameView: true }, { description: "The boat turns.\nThen it stops.\nThen it leaves.\nThen nothing." },
    ] });
    expect(createProjectSnapshot(project).storyboard).toHaveLength(4);
    expect(buildStoryboardExport(project).scenes[0]).toMatchObject({ watchSeconds: 8, playSeconds: 90, items: [{ label: "A1", lensMm: 50, lines: [{ lineId: line.lineId, file: `${line.lineId}.wav` }] }, { kind: "play", secondsAreEstimate: true }, { gameView: true }, {}] });

    const sheets = await exportStoryboardSheets(project, { sceneId: scene.id });
    expect(sheets).toMatchObject({ pages: 2, items: 4 });
    expect((await PDFDocument.load(await readFile(sheets.pdfPath))).getPageCount()).toBe(2);
    const exported = await exportPixelCrushers(project, { allowInvalid: true });
    expect(JSON.parse(await readFile(exported.storyboardPath ?? "", "utf8"))).toEqual(buildStoryboardExport(project));

    await project.deleteNode({ lineId: line.lineId, confirmation: line.lineId } as Parameters<ReedProject["deleteNode"]>[0]);
    expect(validateProject(project).issues).toContainEqual(expect.objectContaining({ code: "STORYBOARD_LINE_MISSING", severity: "warning", lineId: line.lineId }));
    const shot = project.listStoryboard(scene.id)[0];
    await project.updateStoryboardItem({ id: shot?.id ?? "", camera: "Still", lineIds: [line.lineId] });
    expect(buildStoryboardExport(project).scenes[0]?.items[0]?.lines).toEqual([]);
  });
});
