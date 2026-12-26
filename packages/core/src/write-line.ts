import { WriteLineInputSchema, type WriteLineInput } from "@reed/schema";
import { ConflictError, NotFoundError } from "./errors.js";
import type { ConversationGraph, DialogueNodeRecord } from "./models.js";
import type { ReedProject } from "./project.js";

const spoken = (node: DialogueNodeRecord) => node.kind === "line" || node.kind === "choice";

/** The line a new one follows, going back from the item through its part, and whether that line is on the item itself. */
function lineBefore(reed: ReedProject, itemId: string, conversationId: string | undefined): DialogueNodeRecord | null {
  const item = reed.getStoryboardItem(itemId);
  const items = reed.listStoryboard(item.sceneId).filter((candidate) => candidate.part === item.part);
  const nodes = new Map(reed.listConversations().filter((conversation) => conversation.sceneId === item.sceneId && (conversationId === undefined || conversation.id === conversationId))
    .flatMap((conversation) => reed.getConversation(conversation.id).nodes).filter(spoken).map((node) => [node.lineId, node]));
  for (const candidate of items.slice(0, items.findIndex((entry) => entry.id === item.id) + 1).reverse()) {
    // Shots do not continue the talks of a play block, nor the other way round.
    if (candidate.id !== item.id && candidate.kind !== item.kind) return null;
    const last = candidate.lineIds.flatMap((lineId) => nodes.get(lineId) ?? []).at(-1);
    if (last) return last;
    if (item.kind === "play") return null;
  }
  return null;
}

function endOf(graph: ConversationGraph): DialogueNodeRecord {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  let current = graph.nodes.find((node) => node.kind === "start");
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const links = graph.links.filter((link) => link.originNodeId === current?.id);
    if (links.length === 0) return current;
    if (links.length > 1) throw new ConflictError("This conversation branches, so it has no single end. Write the line in Graph.", { conversationId: graph.id });
    current = byId.get(links[0]?.destinationNodeId ?? "");
  }
  throw new ConflictError("This conversation runs in a circle or into another one. Write the line in Graph.", { conversationId: graph.id });
}

/**
 * Writes a line where it is seen or heard and links it into its conversation after the line before it.
 * A shot without any line before it starts a new conversation.
 */
export async function writeLine(reed: ReedProject, rawInput: WriteLineInput): Promise<{ value: DialogueNodeRecord; conversationId: string }> {
  const input = WriteLineInputSchema.parse(rawInput);
  const { source } = input;
  if (input.itemId === undefined && input.conversationId === undefined) throw new ConflictError("Name the shot, play block, or conversation the line belongs to");
  const project = reed.getProject();
  const language = input.language ?? project.defaultLanguage;
  if (!project.languages.includes(language)) throw new ConflictError("Language is not enabled for this project", { language });
  const item = input.itemId === undefined ? null : reed.getStoryboardItem(input.itemId);
  const before = item ? lineBefore(reed, item.id, input.conversationId) : null;
  const existing = input.conversationId ?? before?.conversationId;
  const graph = existing ? reed.getConversation(existing) : null;
  const previous = before ?? (graph ? endOf(graph) : null);
  const following = graph && previous ? graph.links.filter((link) => link.originNodeId === previous.id) : [];
  if (following.length > 1) throw new ConflictError("Several answers follow the line before this one. Write the line in Graph.", { lineId: previous?.lineId });
  const next = graph?.nodes.find((node) => node.id === following[0]?.destinationNodeId);
  // Checked first, so a refusal leaves nothing half written.
  for (const node of [previous, next]) if (node && node.kind !== "start" && node.lineStatus === "final") throw new ConflictError("The line next to this one is final. Set it to rework first.", { lineId: node.lineId });

  let conversation = graph;
  if (!conversation) {
    const scene = reed.listScenes().find((candidate) => candidate.id === item?.sceneId);
    if (!item || !scene) throw new NotFoundError("Scene", item?.sceneId ?? "");
    conversation = (await reed.createConversation({ sceneId: scene.id, title: (item.kind === "play" ? item.title : item.part) || item.part || scene.name, description: "", source })).value;
  }
  const origin = previous ?? endOf(conversation);
  const speakerCharacterId = input.speakerCharacterId === undefined ? origin.speakerCharacterId : input.speakerCharacterId;
  const others = reed.listConversations().flatMap((candidate) => reed.getConversation(candidate.id).nodes).filter(spoken);
  const spokenLanguage = (spoken(origin) ? origin : others.find((node) => node.speakerCharacterId === speakerCharacterId) ?? others[0])?.spokenLanguage ?? project.defaultLanguage;
  const added = (await reed.addNode({
    conversationId: conversation.id, kind: "line", speakerCharacterId, spokenLanguage,
    listenerCharacterId: origin.speakerCharacterId !== speakerCharacterId ? origin.speakerCharacterId : origin.listenerCharacterId,
    text: language === spokenLanguage ? input.text : "",
    isTerminal: !next, x: origin.x + (next ? 160 : 320), y: origin.y + (next ? 170 : 0), source,
  })).value;
  if (language !== spokenLanguage) await reed.setNodeText({ lineId: added.lineId, language, text: input.text, source, force: false });
  if (following[0]) await reed.unlinkNodes({ linkId: following[0].id, source, force: false });
  await reed.linkNodes({ originNodeId: origin.id, destinationNodeId: added.id, priority: 0, source, force: false });
  if (following[0]) await reed.linkNodes({ originNodeId: added.id, destinationNodeId: following[0].destinationNodeId, priority: 0, source, force: false });
  if (!next && origin.isTerminal && origin.kind !== "start") await reed.updateNode({ lineId: origin.lineId, isTerminal: false, source, force: false });
  if (item) {
    const position = previous ? item.lineIds.indexOf(previous.lineId) : -1;
    const lineIds = [...item.lineIds];
    lineIds.splice(position < 0 ? lineIds.length : position + 1, 0, added.lineId);
    await reed.updateStoryboardItem({ id: item.id, lineIds, source });
  }
  return { value: reed.getNodeByLineId(added.lineId), conversationId: conversation.id };
}
