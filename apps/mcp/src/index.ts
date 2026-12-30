#!/usr/bin/env node
import process from "node:process";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  AddNodeInputSchema,
  AddStoryboardItemInputSchema,
  AddVoiceInputSchema,
  CreateConversationInputSchema,
  CreateSceneInputSchema,
  DeclareVariableInputSchema,
  DeleteConversationInputSchema,
  DeleteNodeInputSchema,
  DeleteStoryboardItemInputSchema,
  ImportConversationInputSchema,
  ImportStoryboardInputSchema,
  LinkNodesInputSchema,
  MoveStoryboardItemInputSchema,
  SetLineStatusInputSchema,
  SetNodeTextInputSchema,
  SetStoryboardPictureInputSchema,
  UnlinkNodesInputSchema,
  UpdateConversationInputSchema,
  UpdateNodeInputSchema,
  UpdateProjectInputFields,
  UpdateSceneInputSchema,
  UpdateStoryboardItemInputSchema,
  UpdateStoryboardPartInputSchema,
  UpsertCharacterInputSchema,
  WriteLineInputSchema,
} from "@reed/schema";
import {
  ReedError,
  ReedProject,
  addVoice,
  exportGameData,
  exportPixelCrushers,
  exportStoryboard,
  exportVoicePackage,
  getSchemaDescriptor,
  listFacePictures,
  listVoices,
  storyboardPace,
  validateProject,
  writeLine,
} from "@reed/core";

function projectArgument(): string {
  const index = process.argv.indexOf("--project");
  return path.resolve(index >= 0 ? process.argv[index + 1] ?? "" : process.env.REED_PROJECT ?? process.cwd());
}

function response(value: unknown): CallToolResult {
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }] };
}

function errorResponse(error: unknown): CallToolResult {
  const value = error instanceof ReedError
    ? { code: error.code, message: error.message, details: error.details }
    : { code: "UNEXPECTED", message: error instanceof Error ? error.message : String(error), details: {} };
  return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ ok: false, error: value }, null, 2) }] };
}

const project = await ReedProject.open(projectArgument());

/** Agents may only write exports inside the open project; relative paths resolve under its exports folder. */
function projectOutputDirectory(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const target = path.resolve(project.paths.exports, value);
  const relative = path.relative(project.paths.root, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new ReedError("Agent exports must stay inside the open Reed project", "OUTPUT_OUTSIDE_PROJECT", { outputDirectory: value, root: project.paths.root });
  }
  return target;
}
const server = new McpServer({ name: "reed", version: "0.2.3" });

function register<T extends z.AnyZodObject>(name: string, description: string, schema: T, handler: (args: z.infer<T>) => unknown | Promise<unknown>): void {
  server.tool(name, description, schema.shape, async (args: z.infer<T>) => {
    try { return response({ ok: true, data: await handler(args as z.infer<T>) }); }
    catch (error) { return errorResponse(error); }
  });
}

register("list_projects", "Return the local Reed project opened by this stdio server.", z.object({}), () => [{ ...project.getProject(), root: project.paths.root }]);
register("list_scenes", "List project scenes and their frozen Line ID prefixes.", z.object({}), () => project.listScenes());
register("list_conversations", "List conversations, optionally within one scene.", z.object({ sceneId: z.string().uuid().optional() }), ({ sceneId }) => project.listConversations().filter((conversation) => !sceneId || conversation.sceneId === sceneId));
register("get_conversation", "Read a complete versioned conversation graph.", z.object({ conversationId: z.string().uuid() }), ({ conversationId }) => project.getConversation(conversationId));
register("find_lines", "Search local dialogue text and filter by character, tag, status, or language coverage.", z.object({
  query: z.string().optional(), characterId: z.string().uuid().optional(), tag: z.string().optional(), status: z.string().optional(),
  language: z.string().optional(), missingLanguage: z.string().optional(), limit: z.number().int().positive().max(500).optional(),
}), (args) => project.findLines(args));
register("get_validation_report", "Validate graph structure, localization, variables, cast, and database ID ranges.", z.object({}), () => validateProject(project));
register("get_schema", "Return Reed's schema version and allowed production vocabulary.", z.object({}), () => getSchemaDescriptor());
register("list_characters", "List the cast registry.", z.object({}), () => project.listCharacters());
register("list_variables", "List declared Pixel Crushers condition variables and their initial values.", z.object({}), () => project.listVariables());

register("update_project", "Update versioned project identity, languages, or offline pull-request handoff settings without changing permanent content IDs.", z.object(UpdateProjectInputFields), (args) => project.updateProject({ ...args, source: "agent" }));
register("create_scene", "Create a scene. Agent-created data is recorded as agent-sourced.", CreateSceneInputSchema, (args) => project.createScene({ ...args, source: "agent" }));
register("update_scene", "Update a scene name, local beat reference, or display order without changing its permanent Line ID prefix.", UpdateSceneInputSchema, (args) => project.updateScene({ ...args, source: "agent" }));
register("create_conversation", "Create a conversation with a permanent numeric ID and START node.", CreateConversationInputSchema, (args) => project.createConversation({ ...args, source: "agent" }));
register("update_conversation", "Update a conversation title or description, or move it to another scene, through its versioned local record. Line IDs stay the same.", UpdateConversationInputSchema, (args) => project.updateConversation({ ...args, source: "agent" }));
register("add_dialogue_node", "Add a Draft line, choice, or group node.", AddNodeInputSchema, (args) => project.addNode({ ...args, source: "agent" }));
register("link_nodes", "Create a graph edge, including cross-conversation edges.", LinkNodesInputSchema, (args) => project.linkNodes({ ...args, source: "agent" }));
register("unlink_nodes", "Remove a graph edge. Final content remains human-protected.", UnlinkNodesInputSchema, (args) => project.unlinkNodes({ ...args, source: "agent" }));
register("delete_conversation", "Delete a conversation and its lines only when confirmation exactly matches its title and no storyboard shows its lines.", DeleteConversationInputSchema, (args) => project.deleteConversation({ ...args, source: "agent" }));
register("delete_node", "Delete a node only when confirmation exactly matches its Line ID.", DeleteNodeInputSchema, (args) => project.deleteNode({ ...args, source: "agent" }));
register("update_node_text", "Set dialogue text and optional menu text for one language.", SetNodeTextInputSchema, (args) => project.setNodeText({ ...args, source: "agent" }));
register("set_line_text", "Set one language value by permanent Line ID.", SetNodeTextInputSchema, (args) => project.setNodeText({ ...args, source: "agent" }));
register("set_node_menu_text", "Set only the menu label while preserving dialogue text.", z.object({
  lineId: z.string(), language: z.string(), menuText: z.string(), expectedVersion: z.number().int().positive().optional(), force: z.boolean().default(false),
}), ({ lineId, language, menuText, expectedVersion, force }) => {
  const node = project.getNodeByLineId(lineId);
  const text = node.texts.find((value) => value.language === language)?.text ?? "";
  return project.setNodeText({ lineId, language, text, menuText, expectedVersion, force, source: "agent" });
});
register("update_node", "Update conditions, sequence, script, speaker, context, tags, faces, terminal state, or layout.", UpdateNodeInputSchema, (args) => project.updateNode({ ...args, source: "agent" }));
register("set_node_conditions", "Set a node's Pixel Crushers Lua condition.", z.object({ lineId: z.string(), conditions: z.string(), expectedVersion: z.number().int().positive().optional(), force: z.boolean().default(false) }), (args) => project.updateNode({ ...args, source: "agent" }));
register("set_node_sequence", "Set a node's Pixel Crushers sequence commands.", z.object({ lineId: z.string(), sequence: z.string(), expectedVersion: z.number().int().positive().optional(), force: z.boolean().default(false) }), (args) => project.updateNode({ ...args, source: "agent" }));
register("add_tags", "Replace a node's searchable production tags.", z.object({ lineId: z.string(), tags: z.array(z.string()), expectedVersion: z.number().int().positive().optional(), force: z.boolean().default(false) }), (args) => project.updateNode({ ...args, source: "agent" }));
register("set_line_status", "Set an agent-authored line up to Polished. Edited and Final are human-only.", SetLineStatusInputSchema, (args) => project.setLineStatus({ ...args, source: "agent" }));
register("upsert_character", "Create or update a cast entry with a persistent actor ID.", UpsertCharacterInputSchema, (args) => project.upsertCharacter({ ...args, source: "agent" }));
register("declare_variable", "Create or update a typed condition variable with a persistent numeric ID.", DeclareVariableInputSchema, (args) => project.declareVariable({ ...args, source: "agent" }));
register("import_conversation_json", "Bulk-create and deterministically auto-layout a complete conversation graph.", ImportConversationInputSchema, (args) => project.importConversation({ ...args, source: "agent" }));
register("list_voices", "List the recorded voices in the project: Line ID, language heard, length in seconds, and subtitle breaks.", z.object({}), () => listVoices(project.paths));
register("add_voice", "Copy a local WAV into the project as the voice of a line. A newer take replaces the old one; final voices are refused.", AddVoiceInputSchema, (args) => addVoice(project, { ...args, source: "agent" }));
register("list_faces", "List which faces each character has a picture for. Faces are set with update_node (on a line) and update_storyboard_item (on a shot, for moments without words); each holds until that person's next one.", z.object({}), () => listFacePictures(project.paths));
register("get_storyboard", "Read one scene's storyboard in order, with its pace: seconds watched, seconds played, and the longest run of shots without play.", z.object({ sceneId: z.string().uuid() }), ({ sceneId }) => {
  const items = project.listStoryboard(sceneId);
  return { pace: storyboardPace(items), items };
});
register("add_storyboard_item", "Add a shot (watched) or a play block (played, seconds are an estimate) to a scene's storyboard. Omit the label to continue the part's numbering.", AddStoryboardItemInputSchema, (args) => project.addStoryboardItem({ ...args, source: "agent" }));
register("update_storyboard_item", "Update what a shot or play block shows, its camera, length, sound, spoken Line IDs, faces, or which image is shown.", UpdateStoryboardItemInputSchema, (args) => project.updateStoryboardItem({ ...args, source: "agent" }));
register("move_storyboard_item", "Move a shot or play block before another one, or to the end of a part.", MoveStoryboardItemInputSchema, (args) => project.moveStoryboardItem({ ...args, source: "agent" }));
register("update_storyboard_part", "Rename a part of a scene's storyboard or move it as a whole.", UpdateStoryboardPartInputSchema, (args) => project.updateStoryboardPart({ ...args, source: "agent" }));
register("delete_storyboard_item", "Delete a shot or play block only when confirmation exactly matches its label.", DeleteStoryboardItemInputSchema, (args) => project.deleteStoryboardItem({ ...args, source: "agent" }));
register("write_line", "Write a line under a shot or play block, or at the end of a conversation. Reed links it in after the line before it, so prefer this over add_node for linear dialogue.", WriteLineInputSchema, (args) => writeLine(project, { ...args, source: "agent" }));
register("set_storyboard_picture", "Copy a local PNG or JPEG into the project as a shot's picture or drawing. Null clears the slot.", SetStoryboardPictureInputSchema, (args) => project.setStoryboardPicture({ ...args, source: "agent" }));
register("import_storyboard_json", "Add a whole list of shots and play blocks to a scene, all or nothing.", ImportStoryboardInputSchema, (args) => project.importStoryboard({ ...args, source: "agent" }));
register("export_storyboard", "Export ordered cuts, lengths, and Line IDs as JSON for a game engine.", z.object({
  outputDirectory: z.string().optional().describe("Inside the project; relative paths resolve under exports/"),
}), (args) => exportStoryboard(project, { outputDirectory: projectOutputDirectory(args.outputDirectory) }));
register("export_pixelcrushers", "Validate and export local Pixel Crushers DialogueDatabase JSON.", z.object({
  mode: z.enum(["single", "partitioned"]).default("single"), outputDirectory: z.string().optional().describe("Inside the project; relative paths resolve under exports/"), allowInvalid: z.boolean().default(false),
}), (args) => exportPixelCrushers(project, { ...args, outputDirectory: projectOutputDirectory(args.outputDirectory) }));
register("export_game_data", "Export local engine and localization interchange files using permanent Reed Line IDs.", z.object({
  format: z.enum(["json", "csv", "unity-localization", "godot", "unreal-string-table", "yarn-spinner", "gettext", "xliff-2.0"]),
  outputDirectory: z.string().optional(),
  languages: z.array(z.string()).optional(),
}), (args) => exportGameData(project, { ...args, outputDirectory: projectOutputDirectory(args.outputDirectory) }));
register("export_voice", "Export local voice-actor PDF and studio CSV/XLSX files.", z.object({
  outputDirectory: z.string().optional(), language: z.string().optional(), characterIds: z.array(z.string().uuid()).optional(), voiceStatuses: z.array(z.string()).optional(), lineStatuses: z.array(z.string()).optional(),
}), (args) => exportVoicePackage(project, { ...args, outputDirectory: projectOutputDirectory(args.outputDirectory) }));

server.registerResource("project-schema", "reed://schema", { title: "Reed schema", mimeType: "application/json" }, async (uri) => ({
  contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(getSchemaDescriptor(), null, 2) }],
}));

const shutdown = async () => {
  project.close();
  await server.close();
};
process.once("SIGINT", () => { void shutdown(); });
process.once("SIGTERM", () => { void shutdown(); });

await server.connect(new StdioServerTransport());
