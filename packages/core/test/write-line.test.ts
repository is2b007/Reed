import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ReedProject, validateProject, writeLine } from "../src/index.js";

const openProjects: ReedProject[] = [];
afterEach(() => { while (openProjects.length > 0) openProjects.pop()?.close(); });

async function createStory() {
  const root = await mkdtemp(path.join(os.tmpdir(), "reed-write-"));
  const project = await ReedProject.create(root, { name: "Harbour", slug: "harbour", languages: ["en", "el"], defaultLanguage: "en" });
  openProjects.push(project);
  const scene = (await project.createScene({ name: "Arrival", slug: "arrival" })).value;
  const keeper = (await project.upsertCharacter({ name: "Keeper", displayNames: {}, spokenLanguages: ["el"] } as unknown as Parameters<ReedProject["upsertCharacter"]>[0])).value;
  const shot = async (part: string, kind: "shot" | "play" = "shot") => (await project.addStoryboardItem({ sceneId: scene.id, part, kind, title: kind === "play" ? "Carry the crates" : undefined })).value;
  return { project, scene, keeper, shot };
}

/** The texts of a conversation in the order they are linked. */
function told(project: ReedProject, conversationId: string): string[] {
  const graph = project.getConversation(conversationId);
  const texts: string[] = [];
  let node = graph.nodes.find((candidate) => candidate.kind === "start");
  while (node) {
    const link = graph.links.find((candidate) => candidate.originNodeId === node?.id);
    node = graph.nodes.find((candidate) => candidate.id === link?.destinationNodeId);
    if (node) texts.push(node.texts.find((entry) => entry.language === "en")?.text ?? "");
  }
  return texts;
}

describe("writing a line where it is heard", () => {
  it("starts a conversation for a part and keeps later lines in the order of the shots", async () => {
    const { project, keeper, shot } = await createStory();
    const first = await shot("The pier");
    const second = await shot("The pier");
    const one = await writeLine(project, { itemId: first.id, text: "One.", speakerCharacterId: keeper.id });
    const three = await writeLine(project, { itemId: second.id, text: "Three." });
    const two = await writeLine(project, { itemId: first.id, text: "Two.", speakerCharacterId: null });
    expect(two.conversationId).toBe(one.conversationId);
    expect(told(project, one.conversationId)).toEqual(["One.", "Two.", "Three."]);
    expect(project.getConversation(one.conversationId).title).toBe("The pier");
    expect(project.getStoryboardItem(first.id).lineIds).toEqual([one.value.lineId, two.value.lineId]);
    expect(project.getStoryboardItem(second.id).lineIds).toEqual([three.value.lineId]);
    expect(three.value).toMatchObject({ speakerCharacterId: keeper.id, isTerminal: true });
    expect(two.value).toMatchObject({ speakerCharacterId: null, listenerCharacterId: keeper.id, isTerminal: false });
    expect(validateProject(project).errors).toBe(0);
  });

  it("writes talks that no shot shows, in the language the story is heard in", async () => {
    const { project, scene, keeper, shot } = await createStory();
    const talk = (await project.createConversation({ sceneId: scene.id, title: "Any time on the pier" })).value;
    await project.addNode({ conversationId: (await project.createConversation({ sceneId: scene.id, title: "Other" })).value.id, speakerCharacterId: keeper.id, spokenLanguage: "el", text: "Ναι.", isTerminal: true } as Parameters<ReedProject["addNode"]>[0]);
    const line = await writeLine(project, { conversationId: talk.id, text: "Late again.", speakerCharacterId: keeper.id });
    expect(line.value).toMatchObject({ conversationId: talk.id, spokenLanguage: "el" });
    expect(line.value.texts.find((entry) => entry.language === "en")?.text).toBe("Late again.");
    const block = await shot("The pier", "play");
    expect((await writeLine(project, { itemId: block.id, text: "Mind the step." })).conversationId).not.toBe(talk.id);
  });

  it("changes nothing when the place is not clear", async () => {
    const { project, scene, shot } = await createStory();
    const item = await shot("The pier");
    const line = await writeLine(project, { itemId: item.id, text: "Tea or coffee?" });
    const graph = () => project.getConversation(line.conversationId);
    for (const text of ["Tea.", "Coffee."]) {
      const answer = (await project.addNode({ conversationId: line.conversationId, kind: "choice", text, isTerminal: true } as Parameters<ReedProject["addNode"]>[0])).value;
      await project.linkNodes({ originNodeId: line.value.id, destinationNodeId: answer.id, priority: 0, source: "human", force: false });
    }
    const nodes = graph().nodes.length;
    await expect(writeLine(project, { itemId: item.id, text: "Well?" })).rejects.toThrow("Write the line in Graph");
    await expect(writeLine(project, { conversationId: line.conversationId, text: "Well?" })).rejects.toThrow("branches");
    expect(graph().nodes).toHaveLength(nodes);
    expect(project.listConversations().filter((conversation) => conversation.sceneId === scene.id)).toHaveLength(1);
  });
});
