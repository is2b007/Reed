import type { MutationRecord, ProjectSnapshot } from "@reed/core";
import { formatStoryboardSeconds } from "@reed/schema";
import { plainText, shortTitle } from "./storyboard-logic.js";

export interface ReviewEntry { key: string; what: string; before: string; after: string; byAgent: boolean; }
export interface ReviewGroup { key: string; title: string; entries: ReviewEntry[]; }

type Fields = Record<string, unknown>;

const words = (value: string) => value.replaceAll(/([a-z])([A-Z])/gu, "$1 $2").replaceAll(/[._-]/gu, " ").toLowerCase();
const sentence = (value: string) => value && value[0]!.toUpperCase() + value.slice(1);
const fieldNames: Record<string, string> = {
  lensMm: "lens", gameView: "game camera", startsWhen: "starts when", endsWhen: "ends when", lineIds: "lines", beatRef: "note", sortOrder: "place in the story", position: "place", beforePart: "comes before",
  speaker_character_id: "speaker", listener_character_id: "listener", user_script: "script", context_comment: "what is happening", voice_comment: "how to say it", context_path_json: "lines the actor reads first", tags_json: "tags", faces_json: "faces", is_terminal: "may end here", subtitle_override: "subtitle", spoken_language: "spoken in",
};
const fieldName = (field: string) => fieldNames[field] ?? words(field);

function shown(field: string, value: unknown): string {
  if (value === null || value === undefined || value === "" || value === "[]") return "";
  if (field === "seconds" && typeof value === "number") return value < 60 ? `${value} s` : formatStoryboardSeconds(value);
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (Array.isArray(value)) return field === "lineIds" ? `${value.length} ${value.length === 1 ? "line" : "lines"}` : value.join(", ");
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function languageName(code: string): string {
  try { return new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? code; } catch { return code; }
}

/** The changes since the last approval as a person would tell them: one entry per thing that differs, from how it was to how it is, grouped by conversation. */
export function reviewGroups(changes: readonly MutationRecord[], snapshot: Pick<ProjectSnapshot, "conversations" | "characters" | "scenes">): ReviewGroup[] {
  const titles = snapshot.conversations.map((conversation) => conversation.title);
  const conversations = new Map(snapshot.conversations.map((conversation) => [conversation.id, conversation]));
  const characters = new Map(snapshot.characters.map((character) => [character.id, character.name]));
  const nodes = new Map(snapshot.conversations.flatMap((conversation) => conversation.nodes.map((node) => [node.lineId, node] as const)));
  const created = new Set(changes.filter((change) => change.operation === "node.create").map((change) => String((change.changes as Fields).lineId)));
  const groups = new Map<string, { title: string; entries: Map<string, ReviewEntry> }>();

  const line = (lineId: string) => {
    const node = nodes.get(lineId);
    if (!node) return lineId;
    return (node.speakerCharacterId && characters.get(node.speakerCharacterId)) || (node.kind === "choice" ? "Choice" : "No speaker");
  };
  const quoted = (lineId: string) => {
    const text = plainText(nodes.get(lineId)?.texts.find((entry) => entry.text)?.text ?? "");
    return text ? `${line(lineId)}, “${text.length > 40 ? `${text.slice(0, 38).trimEnd()}…` : text}”` : line(lineId);
  };

  const faces = (value: unknown) => ((typeof value === "string" ? JSON.parse(value) : value ?? []) as Array<{ characterId: string; face: string; at: number }>).map((mark) => `${characters.get(mark.characterId) ?? "somebody"} ${mark.face}${mark.at > 0 ? ` from ${mark.at} s` : ""}`).join(", ");

  const lineOnly = new Set(["text.set", "line.status", "voice.status", "node.update"]);
  for (const change of changes) {
    const data = (change.changes ?? {}) as Fields;
    const before = (data.before ?? {}) as Fields;
    const after = (data.after ?? {}) as Fields;
    const about = String(data.lineId ?? "");
    // A new line is one entry with its words as they are now, and a line that came and went is none.
    if (created.has(about) && (lineOnly.has(change.operation) || !nodes.has(about))) continue;
    const board = change.operation.startsWith("storyboard.");
    const groupKey = change.conversationId ?? (board ? "storyboard" : "project");
    const conversation = change.conversationId ? conversations.get(change.conversationId) : undefined;
    const title = change.conversationId ? conversation ? shortTitle(conversation.title, titles) : "A deleted conversation" : board ? "Storyboard" : "Story";
    const group = groups.get(groupKey) ?? { title, entries: new Map<string, ReviewEntry>() };
    groups.set(groupKey, group);
    const add = (key: string, what: string, was: string, is: string) => {
      const earlier = group.entries.get(key);
      group.entries.set(key, { key, what, before: earlier?.before ?? was, after: is, byAgent: change.source === "agent" });
    };
    const fields = (key: string, name: string) => { for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) add(`${key}:${field}`, `${name}: ${fieldName(field)}`, field === "faces" ? faces(before[field]) : shown(field, before[field]), field === "faces" ? faces(after[field]) : shown(field, after[field])); };
    const lineId = String(data.lineId ?? "");
    const label = String(data.label ?? "");

    switch (change.operation) {
      case "text.set": {
        const language = String(data.language);
        add(`text:${lineId}:${language}`, `${line(lineId)}, ${languageName(language)}`, plainText(String(before.text ?? "")), plainText(String(after.text ?? "")));
        if (before.menuText || after.menuText) add(`menu:${lineId}:${language}`, `${line(lineId)}, ${languageName(language)} menu label`, String(before.menuText ?? ""), String(after.menuText ?? ""));
        break;
      }
      case "line.status": case "voice.status": {
        const voice = change.operation === "voice.status";
        add(`${change.operation}:${lineId}`, `${quoted(lineId)}: ${voice ? "voice" : "text"}`, data.before === "none" ? "no voice" : String(data.before ?? ""), data.after === "none" ? "no voice" : String(data.after ?? ""));
        break;
      }
      case "node.create": add(`node:${lineId}`, data.kind === "group" ? "New junction" : `${line(lineId)}, new ${data.kind === "choice" ? "choice" : "line"}`, "", nodes.get(lineId)?.texts.map((entry) => plainText(entry.text)).filter(Boolean).join("\n") || "added"); break;
      case "node.delete": add(`node:${lineId}`, "Line deleted", lineId, ""); break;
      case "node.update": {
        const changed = Object.entries((data.fields ?? {}) as Fields).filter(([field, value]) => !["position_x", "position_y", "canvas_x", "canvas_y", "x", "y"].includes(field));
        for (const [field, value] of changed) add(`node:${lineId}:${field}`, `${quoted(lineId)}: ${fieldName(field)}`, "", field.endsWith("character_id") ? characters.get(String(value)) ?? "nobody" : field === "faces_json" ? faces(value) || "no change of face" : shown(field, value) || "emptied");
        break;
      }
      case "link.create": case "link.delete": {
        if (created.has(nodes.size > 0 ? [...nodes.values()].find((node) => node.id === data.destinationNodeId)?.lineId ?? "" : "")) break;
        const earlier = Number.parseInt(group.entries.get("links")?.after ?? "0", 10);
        add("links", "Connections between lines", "", `${earlier + 1} changed`);
        break;
      }
      case "storyboard.add": add(`item:${String(data.id)}`, `${data.kind === "play" ? "New play block" : "New shot"} ${label}`, "", "added"); break;
      case "storyboard.delete": add(`item:${String((data.deleted as Fields | undefined)?.id)}`, `${String((data.deleted as Fields | undefined)?.label ?? "Shot")} deleted`, String((data.deleted as Fields | undefined)?.description || "removed"), ""); break;
      case "storyboard.picture": add(`picture:${String(data.id)}:${String(data.slot)}`, `${label}: ${String(data.slot)}`, data.before ? "earlier picture" : "", data.after ? "new picture" : "removed"); break;
      case "storyboard.import": add(`import:${change.sequence}`, "Storyboard brought in", "", shown("lineIds", data.ids).replace("line", "shot")); break;
      case "storyboard.part": fields(`part:${String(before.part)}`, `Part “${String(before.part || "Shots")}”`); break;
      case "storyboard.update": case "storyboard.move": fields(`item:${String(data.id)}`, label); break;
      default: {
        const [kind = "", action = ""] = change.operation.split(".");
        const what = kind === "scene" ? "beat" : kind;
        const name = String(data.name ?? after.name ?? after.title ?? snapshot.scenes.find((scene) => scene.id === data.id)?.name ?? conversations.get(String(data.id))?.title ?? "");
        if (data.before !== undefined) fields(`${kind}:${String(data.id)}`, sentence(what));
        else add(`${kind}:${String(data.id ?? change.sequence)}`, action === "create" ? `New ${what}` : `${sentence(what)} changed`, "", name || "changed");
      }
    }
  }
  return [...groups].map(([key, group]) => ({ key, title: group.title, entries: [...group.entries.values()].filter((entry) => entry.before !== entry.after) })).filter((group) => group.entries.length > 0);
}
