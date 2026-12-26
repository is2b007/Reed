import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ReedProject, exportProjectJson, initializeProjectGit, inspectProjectGit, setProjectGitRemote, takeInStoryboardDrawings } from "../src/index.js";

const picture = (seed: number) => Buffer.concat([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"), Buffer.from([seed])]);
const roots: string[] = [];
const gitAvailable = (() => {
  try { execFileSync("git", ["--version"], { stdio: "ignore" }); return true; } catch { return false; }
})();
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

async function temporary(prefix: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe.runIf(gitAvailable)("drawings from a tablet", () => {
  it("lands beside the right shot once, and never overrules a later choice", { timeout: 20_000 }, async () => {
    const root = await temporary("reed-drawings-");
    const remote = await temporary("reed-drawings-remote-");
    const tablet = await temporary("reed-drawings-tablet-");
    git(remote, "init", "--bare", "--initial-branch=main", ".");
    const project = await ReedProject.create(root, { name: "Harbour", slug: "harbour", languages: ["en"], defaultLanguage: "en" });
    try {
      const scene = (await project.createScene({ name: "Arrival", slug: "arrival" })).value;
      const first = (await project.addStoryboardItem({ sceneId: scene.id, description: "Fog" })).value;
      const second = (await project.addStoryboardItem({ sceneId: scene.id, description: "The boat" })).value;
      await exportProjectJson(project);
      await initializeProjectGit(root);
      expect(await takeInStoryboardDrawings(project)).toEqual({ added: [], unknown: 0 });
      await setProjectGitRemote(root, remote);
      expect(await takeInStoryboardDrawings(project)).toEqual({ added: [], unknown: 0 });

      git(tablet, "init", "--initial-branch=reed-drawings", ".");
      await mkdir(path.join(tablet, "drawings"));
      const send = async (files: Record<string, Buffer>) => {
        for (const [id, bytes] of Object.entries(files)) await writeFile(path.join(tablet, "drawings", `${id}.png`), bytes);
        git(tablet, "add", "-A"); git(tablet, "commit", "-m", "Draw"); git(tablet, "push", remote, "reed-drawings");
      };
      await send({ [first.id]: picture(1), "no-such-shot": picture(2) });
      const changesBefore = (await inspectProjectGit(root)).branch;
      expect(await takeInStoryboardDrawings(project)).toEqual({ added: [first.label], unknown: 1 });
      expect((await inspectProjectGit(root)).branch).toBe(changesBefore);
      const drawn = project.getStoryboardItem(first.id);
      expect(drawn.shownPicture).toBe("drawing");
      expect(await readFile(path.join(root, drawn.drawingPath ?? ""))).toEqual(picture(1));

      await project.setStoryboardPicture({ id: first.id, slot: "drawing", filePath: null });
      await send({ [second.id]: picture(3) });
      expect(await takeInStoryboardDrawings(project)).toEqual({ added: [second.label], unknown: 0 });
      expect(project.getStoryboardItem(first.id).drawingPath).toBeNull();
      expect(await takeInStoryboardDrawings(project)).toEqual({ added: [], unknown: 0 });
    } finally { project.close(); }
  });
});
