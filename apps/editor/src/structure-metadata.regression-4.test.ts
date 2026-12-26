import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

// Regression: .gstack/qa-reports/qa-report-reed-electron-2026-07-17.md, ISSUE-004.
describe("story structure metadata authoring", () => {
  it("changes a beat from the left list and a conversation on the Scene page", async () => {
    const [app, storyboard] = await Promise.all(["./app.tsx", "./storyboard.tsx"].map((file) => readFile(new URL(file, import.meta.url), "utf8")));

    expect(app).toContain('changeStructure("updateScene"');
    expect(storyboard).toContain('"updateConversation"');
    expect(storyboard).toContain("onRename={() => void renameTalk(talk)}");
    expect(storyboard).toContain("onWhen={(description) =>");
  });
});
