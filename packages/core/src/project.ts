import { copyFile, mkdir, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import {
  AddNodeInputSchema,
  AddStoryboardItemInputSchema,
  CreateConversationInputSchema,
  CreateLevelInputSchema,
  CreatePartitionInputSchema,
  CreateProjectInputSchema,
  CreateSceneInputSchema,
  DeclareVariableInputSchema,
  DeleteConversationInputSchema,
  DeleteNodeInputSchema,
  DeleteStoryboardItemInputSchema,
  ImportConversationInputSchema,
  ImportStoryboardInputSchema,
  LinkNodesInputSchema,
  MoveStoryboardItemInputSchema,
  SCHEMA_VERSION,
  SetLineStatusInputSchema,
  SetStoryboardPictureInputSchema,
  SetVoiceStatusInputSchema,
  SetNodeTextInputSchema,
  UnlinkNodesInputSchema,
  UpdateConversationInputSchema,
  UpdateNodeInputSchema,
  UpdateProjectInputSchema,
  UpdateSceneInputSchema,
  UpdateStoryboardItemInputSchema,
  UpdateStoryboardPartInputSchema,
  UpsertCharacterInputSchema,
  type AddNodeInput,
  type AddStoryboardItemInput,
  type CreateConversationInput,
  type CreateLevelInput,
  type CreatePartitionInput,
  type CreateProjectInput,
  type CreateSceneInput,
  type DeclareVariableInput,
  type DeleteConversationInput,
  type DeleteNodeInput,
  type DeleteStoryboardItemInput,
  type FaceMark,
  type ImportConversationInput,
  type ImportStoryboardInput,
  type LinkNodesInput,
  type MoveStoryboardItemInput,
  type MutationRecord,
  type MutationSource,
  type SetLineStatusInput,
  type SetVoiceStatusInput,
  type SetNodeTextInput,
  type SetStoryboardPictureInput,
  type StoryboardItemKind,
  type UpsertCharacterInput,
  type UnlinkNodesInput,
  type UpdateConversationInput,
  type UpdateNodeInput,
  type UpdateProjectInput,
  type UpdateSceneInput,
  type UpdateStoryboardItemInput,
  type UpdateStoryboardPartInput,
} from "@reed/schema";
import { ConflictError, ConcurrencyError, GuardrailError, NotFoundError } from "./errors.js";
import { runMigrations } from "./migrations.js";
import type {
  BackupRecord,
  CharacterRecord,
  ConversationGraph,
  ConversationRecord,
  DatabasePartitionRecord,
  DialogueLinkRecord,
  DialogueNodeRecord,
  LevelRecord,
  MutationResult,
  NodeTextRecord,
  ProjectRecord,
  ReviewSnapshotRecord,
  SceneRecord,
  SearchResult,
  StoryboardItemRecord,
  VariableRecord,
} from "./models.js";
import { resolveProjectPaths, type ReedProjectPaths } from "./paths.js";
import { groupStoryboardParts, nextStoryboardLabel, storeStoryboardPicture } from "./storyboard.js";

const ROLLING_BACKUP_INTERVAL_MS = 5 * 60 * 1_000;
const ROLLING_BACKUP_LIMIT = 30;
const DEFAULT_PARTITION_SIZE = 1_000_000;

type Row = Record<string, unknown>;

function now(): string {
  return new Date().toISOString();
}

function parseJson<T>(value: unknown): T {
  return JSON.parse(String(value)) as T;
}

function boolean(value: unknown): boolean {
  return Number(value) === 1;
}

function slugPrefix(slug: string): string {
  return slug.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}

function safeFilePart(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "snapshot";
}

function literalFtsQuery(value: string): string | null {
  const tokens = value.trim().split(/\s+/u).filter((token) => /[\p{L}\p{N}]/u.test(token));
  return tokens.length ? tokens.map((token) => `"${token.replace(/"/g, '""')}"`).join(" AND ") : null;
}

function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;
}

function settingValue<T>(settings: Map<string, unknown>, key: string, fallback: T): T {
  const raw = settings.get(key);
  if (raw === undefined) return fallback;
  try { return JSON.parse(String(raw)) as T; } catch { return fallback; }
}

function mapProject(row: Row, settings = new Map<string, unknown>()): ProjectRecord {
  const provider = settingValue<unknown>(settings, "pull_request_provider", "disabled");
  const baseBranch = settingValue<unknown>(settings, "pull_request_base_branch", "main");
  return {
    id: String(row.id),
    name: String(row.name),
    slug: String(row.slug),
    schemaVersion: Number(row.schema_version),
    languages: parseJson<string[]>(row.languages_json),
    defaultLanguage: String(row.default_language),
    pullRequestProvider: provider === "github" ? "github" : "disabled",
    pullRequestBaseBranch: typeof baseBranch === "string" ? baseBranch : "main",
    version: Number(row.version),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapLevel(row: Row): LevelRecord {
  return {
    id: String(row.id), projectId: String(row.project_id), name: String(row.name),
    sortOrder: Number(row.sort_order), createdAt: String(row.created_at), updatedAt: String(row.updated_at),
  };
}

function mapScene(row: Row): SceneRecord {
  return {
    id: String(row.id), projectId: String(row.project_id), levelId: row.level_id ? String(row.level_id) : null,
    partitionId: String(row.partition_id), name: String(row.name), slug: String(row.slug),
    lineIdPrefix: String(row.line_id_prefix), beatRef: String(row.beat_ref), sortOrder: Number(row.sort_order),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
  };
}

function mapConversation(row: Row): ConversationRecord {
  return {
    id: String(row.id), projectId: String(row.project_id), sceneId: String(row.scene_id),
    partitionId: String(row.partition_id), title: String(row.title), description: String(row.description),
    numericId: Number(row.numeric_id), version: Number(row.version),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
  };
}

function mapNodeText(row: Row): NodeTextRecord {
  return {
    language: String(row.language_code), text: String(row.dialogue_text),
    menuText: row.menu_text === null ? null : String(row.menu_text),
    verificationStatus: String(row.verification_status) as NodeTextRecord["verificationStatus"],
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
  };
}

function mapFaces(row: Row): { faces?: FaceMark[] } {
  const faces = parseJson<FaceMark[]>(row.faces_json);
  return faces.length > 0 ? { faces } : {};
}

function mapNode(row: Row, texts: NodeTextRecord[]): DialogueNodeRecord {
  return {
    id: String(row.id), conversationId: String(row.conversation_id), lineId: String(row.line_id),
    entryNumericId: Number(row.entry_numeric_id), kind: String(row.kind) as DialogueNodeRecord["kind"],
    speakerCharacterId: row.speaker_character_id ? String(row.speaker_character_id) : null,
    listenerCharacterId: row.listener_character_id ? String(row.listener_character_id) : null,
    spokenLanguage: String(row.spoken_language), sequence: String(row.sequence), conditions: String(row.conditions),
    userScript: String(row.user_script), subtitleOverride: String(row.subtitle_override) as DialogueNodeRecord["subtitleOverride"],
    contextComment: String(row.context_comment), voiceComment: String(row.voice_comment), pronunciation: String(row.pronunciation),
    contextPath: parseJson<string[]>(row.context_path_json),
    lineStatus: String(row.line_status) as DialogueNodeRecord["lineStatus"],
    voiceStatus: String(row.voice_status) as DialogueNodeRecord["voiceStatus"],
    tags: parseJson<string[]>(row.tags_json), ...mapFaces(row), isTerminal: boolean(row.is_terminal),
    x: Number(row.x), y: Number(row.y), createdAt: String(row.created_at), updatedAt: String(row.updated_at), texts,
  };
}

function mapLink(row: Row): DialogueLinkRecord {
  return {
    id: String(row.id), originConversationId: String(row.origin_conversation_id),
    originNodeId: String(row.origin_node_id), destinationConversationId: String(row.destination_conversation_id),
    destinationNodeId: String(row.destination_node_id), priority: Number(row.priority),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
  };
}

function mapStoryboardItem(row: Row): StoryboardItemRecord {
  return {
    id: String(row.id), projectId: String(row.project_id), sceneId: String(row.scene_id),
    kind: String(row.kind) as StoryboardItemRecord["kind"], position: Number(row.position), part: String(row.part),
    label: String(row.label), title: String(row.title), description: String(row.description), camera: String(row.camera),
    lensMm: row.lens_mm === null ? null : Number(row.lens_mm), gameView: boolean(row.game_view),
    seconds: row.seconds === null ? null : Number(row.seconds), sound: String(row.sound),
    startsWhen: String(row.starts_when), endsWhen: String(row.ends_when), lineIds: parseJson<string[]>(row.line_ids_json), ...mapFaces(row),
    picturePath: row.picture_path === null ? null : String(row.picture_path),
    drawingPath: row.drawing_path === null ? null : String(row.drawing_path),
    shownPicture: String(row.shown_picture) as StoryboardItemRecord["shownPicture"],
    createdAt: String(row.created_at), updatedAt: String(row.updated_at),
  };
}

/** Columns an update may write, by field name. */
const storyboardColumns = {
  part: "part", label: "label", title: "title", description: "description", camera: "camera", lensMm: "lens_mm", gameView: "game_view",
  seconds: "seconds", sound: "sound", startsWhen: "starts_when", endsWhen: "ends_when", lineIds: "line_ids_json", faces: "faces_json", shownPicture: "shown_picture",
} as const;

export class ReedProject {
  readonly paths: ReedProjectPaths;

  private constructor(readonly db: Database.Database, projectRoot: string) {
    this.paths = resolveProjectPaths(projectRoot);
  }

  static async create(projectRoot: string, rawInput: CreateProjectInput): Promise<ReedProject> {
    const input = CreateProjectInputSchema.parse(rawInput);
    const paths = resolveProjectPaths(projectRoot);
    if (existsSync(paths.database)) throw new ConflictError("A Reed project already exists in this folder", { projectRoot: paths.root });
    await Promise.all([mkdir(paths.reedDir, { recursive: true }), mkdir(paths.backups, { recursive: true }), mkdir(paths.exports, { recursive: true })]);
    const db = new Database(paths.database, { timeout: 5_000 });
    try {
      ReedProject.configure(db);
      runMigrations(db);
      const timestamp = now();
      const projectId = randomUUID();
      const partitionId = randomUUID();
      db.transaction(() => {
        db.prepare(`INSERT INTO projects
          (id, name, slug, schema_version, languages_json, default_language, version, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`).run(
          projectId, input.name, input.slug, SCHEMA_VERSION, JSON.stringify(input.languages), input.defaultLanguage, timestamp, timestamp,
        );
        db.prepare(`INSERT INTO database_partitions
          (id, project_id, name, scope_type, scope_id, base_id, range_size, export_order, created_at, updated_at)
          VALUES (?, ?, 'Main', 'project', ?, 0, ?, 0, ?, ?)`).run(
          partitionId, projectId, projectId, DEFAULT_PARTITION_SIZE, timestamp, timestamp,
        );
      }).immediate();
      return new ReedProject(db, paths.root);
    } catch (error) {
      db.close();
      throw error;
    }
  }

  static async open(projectRoot: string): Promise<ReedProject> {
    const paths = resolveProjectPaths(projectRoot);
    if (!existsSync(paths.database)) throw new NotFoundError("Reed project", paths.root);
    await Promise.all([mkdir(paths.backups, { recursive: true }), mkdir(paths.exports, { recursive: true })]);
    const db = new Database(paths.database, { timeout: 5_000 });
    ReedProject.configure(db);
    runMigrations(db);
    return new ReedProject(db, paths.root);
  }

  private static configure(db: Database.Database): void {
    db.pragma("foreign_keys = ON");
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = FULL");
    db.pragma("wal_autocheckpoint = 1000");
  }

  close(): void {
    if (this.db.open) this.db.close();
  }

  getProject(): ProjectRecord {
    const row = this.db.prepare("SELECT * FROM projects LIMIT 1").get() as Row | undefined;
    if (!row) throw new NotFoundError("Project", this.paths.root);
    const settings = new Map((this.db.prepare("SELECT key, value_json FROM project_settings WHERE project_id = ?").all(String(row.id)) as Row[])
      .map((setting) => [String(setting.key), setting.value_json]));
    return mapProject(row, settings);
  }

  async updateProject(rawInput: UpdateProjectInput): Promise<MutationResult<ProjectRecord>> {
    const input = UpdateProjectInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const project = this.getProject();
    this.assertVersion("project", project.id, input.expectedVersion, project.version);
    const next = {
      name: input.name ?? project.name,
      slug: input.slug ?? project.slug,
      languages: input.languages ?? project.languages,
      defaultLanguage: input.defaultLanguage ?? project.defaultLanguage,
      pullRequestProvider: input.pullRequestProvider ?? project.pullRequestProvider,
      pullRequestBaseBranch: input.pullRequestBaseBranch ?? project.pullRequestBaseBranch,
    };
    if (!next.languages.includes(next.defaultLanguage)) {
      throw new ConflictError("Default language must be enabled for this project", { defaultLanguage: next.defaultLanguage, languages: next.languages });
    }
    const result = this.db.transaction(() => {
      this.db.prepare("UPDATE projects SET name = ?, slug = ?, languages_json = ?, default_language = ? WHERE id = ?")
        .run(next.name, next.slug, JSON.stringify(next.languages), next.defaultLanguage, project.id);
      const saveSetting = this.db.prepare(`INSERT INTO project_settings(project_id, key, value_json, updated_at)
        VALUES (?, ?, ?, ?) ON CONFLICT(project_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`);
      const timestamp = now();
      const addLanguageRows = this.db.prepare(`INSERT OR IGNORE INTO node_texts
        (node_id, language_code, dialogue_text, menu_text, verification_status, created_at, updated_at)
        SELECT node.id, ?, '', NULL, 'unverified', ?, ?
        FROM dialogue_nodes node JOIN conversations conversation ON conversation.id = node.conversation_id
        WHERE conversation.project_id = ?`);
      for (const language of next.languages) addLanguageRows.run(language, timestamp, timestamp, project.id);
      saveSetting.run(project.id, "pull_request_provider", JSON.stringify(next.pullRequestProvider), timestamp);
      saveSetting.run(project.id, "pull_request_base_branch", JSON.stringify(next.pullRequestBaseBranch), timestamp);
      return this.commitProjectMutation(project, "project.update", input.source, next, input.expectedVersion);
    }).immediate();
    return { value: this.getProject(), ...result };
  }

  listLevels(): LevelRecord[] {
    return (this.db.prepare("SELECT * FROM levels ORDER BY sort_order, name, id").all() as Row[]).map(mapLevel);
  }

  listScenes(): SceneRecord[] {
    return (this.db.prepare("SELECT * FROM scenes ORDER BY sort_order, name, id").all() as Row[]).map(mapScene);
  }

  listCharacters(): CharacterRecord[] {
    return (this.db.prepare("SELECT * FROM characters ORDER BY name, id").all() as Row[]).map((row) => ({
      id: String(row.id), projectId: String(row.project_id), numericId: Number(row.numeric_id), name: String(row.name),
      displayNames: parseJson<Record<string, string>>(row.display_names_json), isPlayer: boolean(row.is_player),
      portraitPath: row.portrait_path === null ? null : String(row.portrait_path), description: String(row.description),
      actorNotes: String(row.actor_notes), voiceNotes: String(row.voice_notes),
      createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    }));
  }

  listVariables(): VariableRecord[] {
    return (this.db.prepare("SELECT * FROM variables ORDER BY name, id").all() as Row[]).map((row) => ({
      id: String(row.id), projectId: String(row.project_id), numericId: Number(row.numeric_id), name: String(row.name),
      type: String(row.type) as VariableRecord["type"], initialValue: parseJson<boolean | number | string>(row.initial_value_json),
      description: String(row.description), createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    }));
  }

  listConversations(): ConversationRecord[] {
    return (this.db.prepare("SELECT * FROM conversations ORDER BY numeric_id, title, id").all() as Row[]).map(mapConversation);
  }

  listPartitions(): DatabasePartitionRecord[] {
    return (this.db.prepare("SELECT * FROM database_partitions ORDER BY export_order, base_id, id").all() as Row[]).map((row) => ({
      id: String(row.id), projectId: String(row.project_id), name: String(row.name),
      scopeType: String(row.scope_type) as DatabasePartitionRecord["scopeType"], scopeId: row.scope_id ? String(row.scope_id) : null,
      baseId: Number(row.base_id), rangeSize: Number(row.range_size), exportOrder: Number(row.export_order),
      createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    }));
  }

  listReviewSnapshots(): ReviewSnapshotRecord[] {
    return (this.db.prepare("SELECT * FROM review_snapshots ORDER BY mutation_sequence DESC, created_at DESC").all() as Row[]).map((row) => ({
      id: String(row.id), projectId: String(row.project_id), backupId: String(row.backup_id), label: String(row.label),
      mutationSequence: Number(row.mutation_sequence), createdAt: String(row.created_at),
    }));
  }

  getReviewDiff(): MutationRecord[] {
    const latest = this.db.prepare("SELECT mutation_sequence FROM review_snapshots ORDER BY mutation_sequence DESC LIMIT 1").get() as Row | undefined;
    return this.getChanges(Number(latest?.mutation_sequence ?? 0));
  }

  getConversation(id: string): ConversationGraph {
    const row = this.db.prepare("SELECT * FROM conversations WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Conversation", id);
    const conversation = mapConversation(row);
    const textRows = this.db.prepare(`SELECT nt.* FROM node_texts nt
      JOIN dialogue_nodes dn ON dn.id = nt.node_id WHERE dn.conversation_id = ?
      ORDER BY nt.node_id, nt.language_code`).all(id) as Array<Row & { node_id: string }>;
    const texts = new Map<string, NodeTextRecord[]>();
    for (const textRow of textRows) {
      const nodeId = String(textRow.node_id);
      const values = texts.get(nodeId) ?? [];
      values.push(mapNodeText(textRow));
      texts.set(nodeId, values);
    }
    const nodes = (this.db.prepare("SELECT * FROM dialogue_nodes WHERE conversation_id = ? ORDER BY entry_numeric_id, id").all(id) as Row[])
      .map((node) => mapNode(node, texts.get(String(node.id)) ?? []));
    const links = (this.db.prepare("SELECT * FROM dialogue_links WHERE origin_conversation_id = ? ORDER BY priority, id").all(id) as Row[]).map(mapLink);
    return { ...conversation, nodes, links };
  }

  getChanges(afterSequence = 0): MutationRecord[] {
    return (this.db.prepare("SELECT * FROM mutation_log WHERE sequence > ? ORDER BY sequence").all(afterSequence) as Row[]).map((row) => this.mapMutation(row));
  }

  find(query: string, limit = 50): SearchResult[] {
    return this.findLines({ query, limit });
  }

  findLines(filters: { query?: string; characterId?: string; tag?: string; status?: string; language?: string; missingLanguage?: string; limit?: number }): SearchResult[] {
    const clauses: string[] = [];
    const values: unknown[] = [];
    if (filters.query?.trim()) {
      const query = filters.query.trim();
      const searchClauses: string[] = [];
      const ftsQuery = literalFtsQuery(query);
      if (ftsQuery) { searchClauses.push("ls.rowid IN (SELECT rowid FROM line_search WHERE line_search MATCH ?)"); values.push(ftsQuery); }
      const pattern = likePattern(query);
      searchClauses.push("ls.line_id LIKE ? ESCAPE '\\'"); values.push(pattern);
      searchClauses.push("EXISTS (SELECT 1 FROM json_each(dn.tags_json) WHERE CAST(value AS TEXT) LIKE ? ESCAPE '\\')"); values.push(pattern);
      clauses.push(`(${searchClauses.join(" OR ")})`);
    }
    if (filters.characterId) { clauses.push("dn.speaker_character_id = ?"); values.push(filters.characterId); }
    if (filters.tag) { clauses.push("EXISTS (SELECT 1 FROM json_each(dn.tags_json) WHERE value = ?)"); values.push(filters.tag); }
    if (filters.status) { clauses.push("(dn.line_status = ? OR dn.voice_status = ?)"); values.push(filters.status, filters.status); }
    if (filters.language) { clauses.push("ls.language_code = ?"); values.push(filters.language); }
    if (filters.missingLanguage) {
      clauses.push("NOT EXISTS (SELECT 1 FROM node_texts missing WHERE missing.node_id = dn.id AND missing.language_code = ? AND TRIM(missing.dialogue_text) != '')");
      values.push(filters.missingLanguage);
    }
    values.push(filters.limit ?? 100);
    const rows = this.db.prepare(`SELECT ls.line_id, ls.language_code, ls.dialogue_text, ls.menu_text,
      c.id AS conversation_id, c.title AS conversation_title, s.id AS scene_id, s.name AS scene_name,
      dn.speaker_character_id, dn.line_status, dn.voice_status, dn.tags_json
      FROM line_search ls JOIN dialogue_nodes dn ON dn.line_id = ls.line_id
      JOIN conversations c ON c.id = dn.conversation_id JOIN scenes s ON s.id = c.scene_id
      ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
      ORDER BY ls.line_id, ls.language_code LIMIT ?`).all(...values) as Row[];
    return rows.map((row) => ({
      lineId: String(row.line_id), language: String(row.language_code), text: String(row.dialogue_text),
      menuText: row.menu_text === null ? null : String(row.menu_text), conversationId: String(row.conversation_id),
      conversationTitle: String(row.conversation_title), sceneId: String(row.scene_id), sceneName: String(row.scene_name),
      speakerCharacterId: row.speaker_character_id ? String(row.speaker_character_id) : null,
      lineStatus: String(row.line_status) as SearchResult["lineStatus"], voiceStatus: String(row.voice_status) as SearchResult["voiceStatus"],
      tags: parseJson<string[]>(row.tags_json),
    }));
  }

  async createLevel(rawInput: CreateLevelInput): Promise<MutationResult<LevelRecord>> {
    const input = CreateLevelInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const project = this.getProject();
    this.assertVersion("project", project.id, input.expectedVersion, project.version);
    const id = randomUUID();
    const timestamp = now();
    const result = this.db.transaction(() => {
      this.db.prepare("INSERT INTO levels(id, project_id, name, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(id, project.id, input.name, input.sortOrder, timestamp, timestamp);
      return this.commitProjectMutation(project, "level.create", input.source, { id, name: input.name }, input.expectedVersion);
    }).immediate();
    return { value: mapLevel(this.db.prepare("SELECT * FROM levels WHERE id = ?").get(id) as Row), ...result };
  }

  async createPartition(rawInput: CreatePartitionInput): Promise<MutationResult<DatabasePartitionRecord>> {
    const input = CreatePartitionInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const project = this.getProject();
    this.assertVersion("project", project.id, input.expectedVersion, project.version);
    if (input.scopeType !== "project" && !input.scopeId) throw new ConflictError("Level and scene partitions require a scope ID");
    const end = input.baseId + input.rangeSize - 1;
    const overlap = this.db.prepare(`SELECT id, name, base_id, range_size FROM database_partitions
      WHERE project_id = ? AND NOT ((base_id + range_size - 1) < ? OR base_id > ?) LIMIT 1`)
      .get(project.id, input.baseId, end) as Row | undefined;
    if (overlap) throw new ConflictError("Database ID range overlaps an existing partition", { existing: overlap.name, baseId: overlap.base_id, rangeSize: overlap.range_size });
    const id = randomUUID();
    const timestamp = now();
    const result = this.db.transaction(() => {
      this.db.prepare(`INSERT INTO database_partitions
        (id, project_id, name, scope_type, scope_id, base_id, range_size, export_order, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        id, project.id, input.name, input.scopeType, input.scopeId, input.baseId, input.rangeSize, input.exportOrder, timestamp, timestamp,
      );
      return this.commitProjectMutation(project, "partition.create", input.source, { id, ...input }, input.expectedVersion);
    }).immediate();
    const value = this.listPartitions().find((partition) => partition.id === id);
    if (!value) throw new NotFoundError("Database partition", id);
    return { value, ...result };
  }

  async createScene(rawInput: CreateSceneInput): Promise<MutationResult<SceneRecord>> {
    const input = CreateSceneInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const project = this.getProject();
    this.assertVersion("project", project.id, input.expectedVersion, project.version);
    if (input.levelId && !this.db.prepare("SELECT 1 FROM levels WHERE id = ? AND project_id = ?").get(input.levelId, project.id)) {
      throw new NotFoundError("Level", input.levelId);
    }
    const partition = input.partitionId
      ? this.db.prepare("SELECT id FROM database_partitions WHERE id = ? AND project_id = ?").get(input.partitionId, project.id) as Row | undefined
      : this.db.prepare("SELECT id FROM database_partitions WHERE project_id = ? ORDER BY export_order, base_id LIMIT 1").get(project.id) as Row | undefined;
    if (!partition) throw new NotFoundError("Database partition", input.partitionId ?? "default");
    const prefix = slugPrefix(input.slug);
    const id = randomUUID();
    const timestamp = now();
    const result = this.db.transaction(() => {
      this.db.prepare(`INSERT INTO scenes
        (id, project_id, level_id, partition_id, name, slug, line_id_prefix, beat_ref, sort_order, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        id, project.id, input.levelId ?? null, partition.id, input.name, input.slug, prefix, input.beatRef, input.sortOrder, timestamp, timestamp,
      );
      return this.commitProjectMutation(project, "scene.create", input.source, { id, name: input.name, lineIdPrefix: prefix }, input.expectedVersion);
    }).immediate();
    return { value: mapScene(this.db.prepare("SELECT * FROM scenes WHERE id = ?").get(id) as Row), ...result };
  }

  async updateScene(rawInput: UpdateSceneInput): Promise<MutationResult<SceneRecord>> {
    const input = UpdateSceneInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const project = this.getProject();
    this.assertVersion("project", project.id, input.expectedVersion, project.version);
    const existing = this.db.prepare("SELECT * FROM scenes WHERE id = ? AND project_id = ?").get(input.id, project.id) as Row | undefined;
    if (!existing) throw new NotFoundError("Scene", input.id);
    const updates: Array<[string, unknown]> = [];
    if (input.name !== undefined) updates.push(["name", input.name]);
    if (input.beatRef !== undefined) updates.push(["beat_ref", input.beatRef]);
    if (input.sortOrder !== undefined) updates.push(["sort_order", input.sortOrder]);
    if (updates.length === 0) throw new ConflictError("Update scene requires at least one editable field", { id: input.id });
    const timestamp = now();
    const result = this.db.transaction(() => {
      this.db.prepare(`UPDATE scenes SET ${updates.map(([column]) => `${column} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
        .run(...updates.map(([, value]) => value), timestamp, input.id);
      return this.commitProjectMutation(project, "scene.update", input.source, {
        id: input.id,
        before: { name: existing.name, beatRef: existing.beat_ref, sortOrder: existing.sort_order },
        after: { name: input.name ?? existing.name, beatRef: input.beatRef ?? existing.beat_ref, sortOrder: input.sortOrder ?? existing.sort_order },
      }, input.expectedVersion);
    }).immediate();
    return { value: mapScene(this.db.prepare("SELECT * FROM scenes WHERE id = ?").get(input.id) as Row), ...result };
  }

  async createConversation(rawInput: CreateConversationInput): Promise<MutationResult<ConversationGraph>> {
    const input = CreateConversationInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const project = this.getProject();
    this.assertVersion("project", project.id, input.expectedVersion, project.version);
    const scene = this.db.prepare("SELECT * FROM scenes WHERE id = ? AND project_id = ?").get(input.sceneId, project.id) as Row | undefined;
    if (!scene) throw new NotFoundError("Scene", input.sceneId);
    const partition = this.db.prepare("SELECT base_id, range_size FROM database_partitions WHERE id = ?").get(scene.partition_id) as Row;
    const max = this.db.prepare("SELECT MAX(numeric_id) AS value FROM conversations WHERE partition_id = ?").get(scene.partition_id) as Row;
    // A deleted conversation keeps its number: numeric IDs are never issued twice.
    const deleted = (this.db.prepare("SELECT changes_json FROM mutation_log WHERE project_id = ? AND operation = 'conversation.delete'").all(project.id) as Row[])
      .map((row) => parseJson<{ partitionId: string; numericId: number }>(row.changes_json))
      .filter((change) => change.partitionId === scene.partition_id).map((change) => change.numericId);
    const numericId = Math.max(Number(partition.base_id), Number(max.value ?? partition.base_id), ...deleted) + 1;
    if (numericId >= Number(partition.base_id) + Number(partition.range_size)) throw new ConflictError("The database partition ID range is exhausted");
    const id = randomUUID();
    const startId = randomUUID();
    const startLineId = this.allocateLineId(String(scene.line_id_prefix));
    const timestamp = now();
    const result = this.db.transaction(() => {
      this.db.prepare(`INSERT INTO conversations
        (id, project_id, scene_id, partition_id, title, description, numeric_id, version, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`).run(
        id, project.id, input.sceneId, scene.partition_id, input.title, input.description, numericId, timestamp, timestamp,
      );
      this.db.prepare(`INSERT INTO dialogue_nodes
        (id, conversation_id, line_id, entry_numeric_id, kind, spoken_language, line_status, created_at, updated_at)
        VALUES (?, ?, ?, 0, 'start', ?, 'final', ?, ?)`).run(startId, id, startLineId, project.defaultLanguage, timestamp, timestamp);
      return this.commitProjectMutation(project, "conversation.create", input.source, { id, sceneId: input.sceneId, numericId, startNodeId: startId }, input.expectedVersion);
    }).immediate();
    return { value: this.getConversation(id), ...result };
  }

  async updateConversation(rawInput: UpdateConversationInput): Promise<MutationResult<ConversationGraph>> {
    const input = UpdateConversationInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const conversation = this.requireConversation(input.id);
    this.assertVersion("conversation", conversation.id, input.expectedVersion, conversation.version);
    const updates: Array<[string, unknown]> = [];
    if (input.title !== undefined) updates.push(["title", input.title]);
    if (input.description !== undefined) updates.push(["description", input.description]);
    if (input.sceneId !== undefined) updates.push(["scene_id", this.requireScene(input.sceneId).id]);
    if (updates.length === 0) throw new ConflictError("Update conversation requires at least one editable field", { id: input.id });
    const timestamp = now();
    const result = this.db.transaction(() => {
      this.db.prepare(`UPDATE conversations SET ${updates.map(([column]) => `${column} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
        .run(...updates.map(([, value]) => value), timestamp, input.id);
      return this.commitConversationMutation(conversation, "conversation.update", input.source, {
        id: input.id,
        before: { title: conversation.title, description: conversation.description, sceneId: conversation.sceneId },
        after: { title: input.title ?? conversation.title, description: input.description ?? conversation.description, sceneId: input.sceneId ?? conversation.sceneId },
      }, input.expectedVersion);
    }).immediate();
    return { value: this.getConversation(input.id), ...result };
  }

  /** Deletes a conversation with all its lines. Lines a storyboard still shows have to be taken out there first; voice files stay on disk. */
  async deleteConversation(rawInput: DeleteConversationInput): Promise<MutationResult<{ deletedId: string }>> {
    const input = DeleteConversationInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const project = this.getProject();
    const conversation = this.requireConversation(input.id);
    this.assertVersion("conversation", conversation.id, input.expectedVersion, conversation.version);
    if (input.confirmation !== conversation.title) throw new GuardrailError("Delete confirmation must exactly match the conversation title", { id: input.id, title: conversation.title });
    const result = this.db.transaction(() => {
      const graph = this.getConversation(input.id);
      const lines = graph.nodes.filter((node) => node.kind !== "start");
      const final = lines.filter((node) => node.lineStatus === "final").map((node) => node.lineId);
      if (final.length > 0 && input.source === "agent") throw new GuardrailError("Agents cannot delete final lines", { lineIds: final });
      if (final.length > 0 && !input.force) throw new GuardrailError("Deleting final lines requires force", { lineIds: final });
      const own = new Set(lines.map((node) => node.lineId));
      const shown = this.listStoryboard().filter((item) => item.lineIds.some((lineId) => own.has(lineId))).map((item) => item.label);
      if (shown.length > 0) throw new ConflictError("A storyboard still shows lines of this conversation", { id: input.id, labels: shown });
      const forget = this.db.prepare("DELETE FROM line_search WHERE line_id = ?");
      for (const node of graph.nodes) forget.run(node.lineId);
      this.db.prepare("DELETE FROM conversations WHERE id = ?").run(input.id);
      // The whole conversation goes into history, words included.
      return this.commitProjectMutation(project, "conversation.delete", input.source, { id: input.id, partitionId: conversation.partitionId, numericId: conversation.numericId, deleted: graph });
    }).immediate();
    return { value: { deletedId: input.id }, ...result };
  }

  async addNode(rawInput: AddNodeInput): Promise<MutationResult<DialogueNodeRecord>> {
    const input = AddNodeInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const conversation = this.requireConversation(input.conversationId);
    this.assertVersion("conversation", conversation.id, input.expectedVersion, conversation.version);
    this.assertCharacter(input.speakerCharacterId);
    this.assertCharacter(input.listenerCharacterId);
    const project = this.getProject();
    const scene = this.db.prepare("SELECT line_id_prefix FROM scenes WHERE id = ?").get(conversation.sceneId) as Row;
    const id = randomUUID();
    const lineId = this.allocateLineId(String(scene.line_id_prefix));
    const timestamp = now();
    const spokenLanguage = input.spokenLanguage ?? project.defaultLanguage;
    const result = this.db.transaction(() => {
      const issuedMaximum = this.getIssuedEntryNumericId(conversation.id);
      const entryNumericId = issuedMaximum + 1;
      this.db.prepare(`INSERT INTO dialogue_nodes
        (id, conversation_id, line_id, entry_numeric_id, kind, speaker_character_id, listener_character_id,
         spoken_language, is_terminal, x, y, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        id, conversation.id, lineId, entryNumericId, input.kind, input.speakerCharacterId ?? null,
        input.listenerCharacterId ?? null, spokenLanguage, input.isTerminal ? 1 : 0, input.x, input.y, timestamp, timestamp,
      );
      if (input.text !== undefined || input.menuText !== undefined) {
        this.db.prepare(`INSERT INTO node_texts
          (node_id, language_code, dialogue_text, menu_text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
          .run(id, spokenLanguage, input.text ?? "", input.menuText ?? null, timestamp, timestamp);
        this.refreshSearch(lineId, spokenLanguage, input.text ?? "", input.menuText ?? null);
      }
      return this.commitConversationMutation(conversation, "node.create", input.source, { id, lineId, entryNumericId, kind: input.kind }, input.expectedVersion);
    }).immediate();
    return { value: this.getNodeByLineId(lineId), ...result };
  }

  getIssuedEntryNumericId(conversationId: string): number {
    this.requireConversation(conversationId);
    const liveMaximum = Number((this.db.prepare(
      "SELECT COALESCE(MAX(entry_numeric_id), 0) AS value FROM dialogue_nodes WHERE conversation_id = ?",
    ).get(conversationId) as Row).value);
    return (this.db.prepare(`SELECT changes_json FROM mutation_log
      WHERE aggregate_type = 'conversation' AND aggregate_id = ? AND operation IN ('node.create', 'node.delete')`).all(conversationId) as Row[])
      .reduce((maximum, row) => {
        const issued = Number(parseJson<{ entryNumericId?: number }>(row.changes_json).entryNumericId ?? 0);
        return Math.max(maximum, issued);
      }, liveMaximum);
  }

  async linkNodes(rawInput: LinkNodesInput): Promise<MutationResult<DialogueLinkRecord>> {
    const input = LinkNodesInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const origin = this.requireNode(input.originNodeId);
    const destination = this.requireNode(input.destinationNodeId);
    const conversation = this.requireConversation(String(origin.conversation_id));
    this.assertVersion("conversation", conversation.id, input.expectedVersion, conversation.version);
    const touchesFinal = (origin.kind !== "start" && origin.line_status === "final")
      || (destination.kind !== "start" && destination.line_status === "final");
    if (touchesFinal && !input.force) {
      throw new GuardrailError("Linking final content requires force", { originNodeId: input.originNodeId, destinationNodeId: input.destinationNodeId });
    }
    if (input.source === "agent" && touchesFinal) {
      throw new GuardrailError("Agents cannot reconnect final content");
    }
    const id = randomUUID();
    const timestamp = now();
    const result = this.db.transaction(() => {
      this.db.prepare(`INSERT INTO dialogue_links
        (id, origin_conversation_id, origin_node_id, destination_conversation_id, destination_node_id, priority, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
        id, origin.conversation_id, input.originNodeId, destination.conversation_id, input.destinationNodeId, input.priority, timestamp, timestamp,
      );
      return this.commitConversationMutation(conversation, "link.create", input.source, {
        id, originNodeId: input.originNodeId, destinationNodeId: input.destinationNodeId,
      }, input.expectedVersion);
    }).immediate();
    return { value: mapLink(this.db.prepare("SELECT * FROM dialogue_links WHERE id = ?").get(id) as Row), ...result };
  }

  async unlinkNodes(rawInput: UnlinkNodesInput): Promise<MutationResult<{ deletedLinkId: string }>> {
    const input = UnlinkNodesInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const link = this.db.prepare("SELECT * FROM dialogue_links WHERE id = ?").get(input.linkId) as Row | undefined;
    if (!link) throw new NotFoundError("Dialogue link", input.linkId);
    const origin = this.requireNode(String(link.origin_node_id));
    const destination = this.requireNode(String(link.destination_node_id));
    const conversation = this.requireConversation(String(link.origin_conversation_id));
    this.assertVersion("conversation", conversation.id, input.expectedVersion, conversation.version);
    const touchesFinal = (origin.kind !== "start" && origin.line_status === "final")
      || (destination.kind !== "start" && destination.line_status === "final");
    if (touchesFinal && !input.force) throw new GuardrailError("Unlinking final content requires force", { linkId: input.linkId });
    if (touchesFinal && input.source === "agent") throw new GuardrailError("Agents cannot unlink final content");
    const result = this.db.transaction(() => {
      this.db.prepare("DELETE FROM dialogue_links WHERE id = ?").run(input.linkId);
      return this.commitConversationMutation(conversation, "link.delete", input.source, { linkId: input.linkId, originNodeId: link.origin_node_id, destinationNodeId: link.destination_node_id }, input.expectedVersion);
    }).immediate();
    return { value: { deletedLinkId: input.linkId }, ...result };
  }

  async updateNode(rawInput: UpdateNodeInput): Promise<MutationResult<DialogueNodeRecord>> {
    const input = UpdateNodeInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const node = this.requireNodeByLineId(input.lineId);
    const conversation = this.requireConversation(String(node.conversation_id));
    this.assertVersion("conversation", conversation.id, input.expectedVersion, conversation.version);
    if (node.line_status === "final" && !input.force) throw new GuardrailError("Editing final node metadata requires force", { lineId: input.lineId });
    if (node.line_status === "final" && input.source === "agent") throw new GuardrailError("Agents cannot edit final node metadata", { lineId: input.lineId });
    this.assertCharacter(input.speakerCharacterId);
    this.assertCharacter(input.listenerCharacterId);
    for (const mark of input.faces ?? []) this.assertCharacter(mark.characterId);
    if (input.spokenLanguage && !this.getProject().languages.includes(input.spokenLanguage)) {
      throw new ConflictError("Language is not enabled for this project", { language: input.spokenLanguage });
    }
    const columns: Record<string, unknown> = {
      speaker_character_id: input.speakerCharacterId,
      listener_character_id: input.listenerCharacterId,
      spoken_language: input.spokenLanguage,
      sequence: input.sequence,
      conditions: input.conditions,
      user_script: input.userScript,
      subtitle_override: input.subtitleOverride,
      context_comment: input.contextComment,
      voice_comment: input.voiceComment,
      pronunciation: input.pronunciation,
      context_path_json: input.contextPath ? JSON.stringify(input.contextPath) : undefined,
      tags_json: input.tags ? JSON.stringify([...new Set(input.tags)].sort()) : undefined,
      faces_json: input.faces ? JSON.stringify(input.faces) : undefined,
      is_terminal: input.isTerminal === undefined ? undefined : input.isTerminal ? 1 : 0,
      x: input.x,
      y: input.y,
    };
    const updates = Object.entries(columns).filter((entry) => entry[1] !== undefined);
    if (updates.length === 0) return { value: this.getNodeByLineId(input.lineId), version: conversation.version, changeSequence: this.getChanges().at(-1)?.sequence ?? 0 };
    const timestamp = now();
    const result = this.db.transaction(() => {
      const assignments = updates.map(([column]) => `${column} = ?`).join(", ");
      this.db.prepare(`UPDATE dialogue_nodes SET ${assignments}, updated_at = ? WHERE id = ?`)
        .run(...updates.map((entry) => entry[1]), timestamp, node.id);
      return this.commitConversationMutation(conversation, "node.update", input.source, { lineId: input.lineId, fields: Object.fromEntries(updates) }, input.expectedVersion);
    }).immediate();
    return { value: this.getNodeByLineId(input.lineId), ...result };
  }

  async deleteNode(rawInput: DeleteNodeInput): Promise<MutationResult<{ deletedLineId: string }>> {
    const input = DeleteNodeInputSchema.parse(rawInput);
    if (input.confirmation !== input.lineId) throw new GuardrailError("Delete confirmation must exactly match the Line ID", { lineId: input.lineId });
    await this.ensureRollingBackup();
    const node = this.requireNodeByLineId(input.lineId);
    if (node.kind === "start") throw new GuardrailError("The conversation start node cannot be deleted");
    const conversation = this.requireConversation(String(node.conversation_id));
    this.assertVersion("conversation", conversation.id, input.expectedVersion, conversation.version);
    if (node.line_status === "final" && !input.force) throw new GuardrailError("Deleting a final line requires force", { lineId: input.lineId });
    if (node.line_status === "final" && input.source === "agent") throw new GuardrailError("Agents cannot delete final lines");
    const result = this.db.transaction(() => {
      this.db.prepare("DELETE FROM line_search WHERE line_id = ?").run(input.lineId);
      this.db.prepare("DELETE FROM dialogue_nodes WHERE id = ?").run(node.id);
      return this.commitConversationMutation(conversation, "node.delete", input.source, { lineId: input.lineId, entryNumericId: node.entry_numeric_id }, input.expectedVersion);
    }).immediate();
    return { value: { deletedLineId: input.lineId }, ...result };
  }

  async importConversation(rawInput: ImportConversationInput): Promise<ConversationGraph> {
    const input = ImportConversationInputSchema.parse(rawInput);
    const keys = new Set<string>();
    for (const node of input.nodes) {
      if (keys.has(node.key)) throw new ConflictError("Import node keys must be unique", { key: node.key });
      keys.add(node.key);
    }
    for (const link of input.links) {
      if (!keys.has(link.originKey) || !keys.has(link.destinationKey)) throw new ConflictError("Every imported link must reference an imported node", { link });
    }
    const created = await this.createConversation({ sceneId: input.sceneId, title: input.title, description: input.description, expectedVersion: input.expectedVersion, source: input.source });
    const graphNodes = new Map<string, DialogueNodeRecord>();
    const indegree = new Map(input.nodes.map((node) => [node.key, 0]));
    for (const link of input.links) indegree.set(link.destinationKey, (indegree.get(link.destinationKey) ?? 0) + 1);
    const depths = new Map<string, number>();
    const queue = input.nodes.filter((node) => (indegree.get(node.key) ?? 0) === 0).map((node) => node.key);
    for (const key of queue) depths.set(key, 0);
    while (queue.length > 0) {
      const origin = queue.shift();
      if (!origin) continue;
      for (const link of input.links.filter((candidate) => candidate.originKey === origin)) {
        depths.set(link.destinationKey, Math.max(depths.get(link.destinationKey) ?? 0, (depths.get(origin) ?? 0) + 1));
        indegree.set(link.destinationKey, (indegree.get(link.destinationKey) ?? 1) - 1);
        if (indegree.get(link.destinationKey) === 0) queue.push(link.destinationKey);
      }
    }
    const rowsByDepth = new Map<number, number>();
    for (const definition of input.nodes) {
      const depth = depths.get(definition.key) ?? 0;
      const row = rowsByDepth.get(depth) ?? 0;
      rowsByDepth.set(depth, row + 1);
      const firstText = Object.entries(definition.texts)[0];
      const added = await this.addNode({
        conversationId: created.value.id, kind: definition.kind, speakerCharacterId: definition.speakerCharacterId,
        listenerCharacterId: definition.listenerCharacterId, spokenLanguage: definition.spokenLanguage ?? firstText?.[0],
        text: firstText?.[1], menuText: firstText ? definition.menuTexts[firstText[0]] : undefined,
        isTerminal: definition.isTerminal, x: depth * 320, y: row * 180, source: input.source,
      });
      graphNodes.set(definition.key, added.value);
      await this.updateNode({
        lineId: added.value.lineId, sequence: definition.sequence, conditions: definition.conditions,
        userScript: definition.userScript, tags: definition.tags, source: input.source, force: false,
      });
      for (const [language, value] of Object.entries(definition.texts)) {
        if (language === firstText?.[0]) continue;
        await this.setNodeText({ lineId: added.value.lineId, language, text: value, menuText: definition.menuTexts[language], source: input.source, force: false });
      }
    }
    const start = created.value.nodes.find((node) => node.kind === "start");
    const roots = input.nodes.filter((node) => !input.links.some((link) => link.destinationKey === node.key));
    if (start && roots[0]) await this.linkNodes({ originNodeId: start.id, destinationNodeId: graphNodes.get(roots[0].key)?.id ?? "", priority: 0, source: input.source, force: false });
    for (const definition of input.links) {
      const origin = graphNodes.get(definition.originKey);
      const destination = graphNodes.get(definition.destinationKey);
      if (origin && destination) await this.linkNodes({ originNodeId: origin.id, destinationNodeId: destination.id, priority: definition.priority, source: input.source, force: false });
    }
    return this.getConversation(created.value.id);
  }

  async setNodeText(rawInput: SetNodeTextInput): Promise<MutationResult<DialogueNodeRecord>> {
    const input = SetNodeTextInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const node = this.requireNodeByLineId(input.lineId);
    const conversation = this.requireConversation(String(node.conversation_id));
    this.assertVersion("conversation", conversation.id, input.expectedVersion, conversation.version);
    const project = this.getProject();
    if (!project.languages.includes(input.language)) throw new ConflictError("Language is not enabled for this project", { language: input.language });
    if (node.line_status === "final" && !input.force) throw new GuardrailError("Editing final text requires force", { lineId: input.lineId });
    if (node.line_status === "final" && input.source === "agent") throw new GuardrailError("Agents cannot edit final text", { lineId: input.lineId });
    const existing = this.db.prepare("SELECT * FROM node_texts WHERE node_id = ? AND language_code = ?").get(node.id, input.language) as Row | undefined;
    const timestamp = now();
    const menuText = input.menuText === undefined ? (existing?.menu_text ?? null) : input.menuText;
    const verification = input.verificationStatus ?? existing?.verification_status ?? "unverified";
    const voiceNeedsRework = String(existing?.dialogue_text ?? "") !== input.text && (["recorded", "processed", "final"].includes(String(node.voice_status))
      || node.voice_status === "placeholder" && input.language === node.spoken_language);
    const lineNeedsRework = node.line_status === "final" && String(existing?.dialogue_text ?? "") !== input.text;
    const result = this.db.transaction(() => {
      this.db.prepare(`INSERT INTO node_texts
        (node_id, language_code, dialogue_text, menu_text, verification_status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(node_id, language_code) DO UPDATE SET
          dialogue_text = excluded.dialogue_text, menu_text = excluded.menu_text,
          verification_status = excluded.verification_status, updated_at = excluded.updated_at`).run(
        node.id, input.language, input.text, menuText, verification, existing?.created_at ?? timestamp, timestamp,
      );
      this.db.prepare(`UPDATE dialogue_nodes SET voice_status = CASE WHEN ? THEN 'rework' ELSE voice_status END,
        line_status = CASE WHEN ? THEN 'rework' ELSE line_status END, updated_at = ? WHERE id = ?`)
        .run(voiceNeedsRework ? 1 : 0, lineNeedsRework ? 1 : 0, timestamp, node.id);
      this.refreshSearch(input.lineId, input.language, input.text, menuText === null ? null : String(menuText));
      return this.commitConversationMutation(conversation, "text.set", input.source, {
        lineId: input.lineId, language: input.language, before: existing ? { text: existing.dialogue_text, menuText: existing.menu_text } : null,
        after: { text: input.text, menuText }, voiceNeedsRework, lineNeedsRework,
      }, input.expectedVersion);
    }).immediate();
    return { value: this.getNodeByLineId(input.lineId), ...result };
  }

  async setLineStatus(rawInput: SetLineStatusInput): Promise<MutationResult<DialogueNodeRecord>> {
    const input = SetLineStatusInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const node = this.requireNodeByLineId(input.lineId);
    const conversation = this.requireConversation(String(node.conversation_id));
    this.assertVersion("conversation", conversation.id, input.expectedVersion, conversation.version);
    if (input.source === "agent" && ["edited", "final"].includes(input.status)) {
      throw new GuardrailError("Agents cannot set a line above polished", { requestedStatus: input.status });
    }
    if (input.status === "final" && !input.force) throw new GuardrailError("Setting final status requires force", { lineId: input.lineId });
    const voiceNeedsRework = node.line_status === "final"
      && ["draft", "placeholder", "rework"].includes(input.status)
      && ["recorded", "processed", "final"].includes(String(node.voice_status));
    const timestamp = now();
    const result = this.db.transaction(() => {
      this.db.prepare("UPDATE dialogue_nodes SET line_status = ?, voice_status = CASE WHEN ? THEN 'rework' ELSE voice_status END, updated_at = ? WHERE id = ?")
        .run(input.status, voiceNeedsRework ? 1 : 0, timestamp, node.id);
      return this.commitConversationMutation(conversation, "line.status", input.source, { lineId: input.lineId, before: node.line_status, after: input.status, voiceNeedsRework }, input.expectedVersion);
    }).immediate();
    return { value: this.getNodeByLineId(input.lineId), ...result };
  }

  async setVoiceStatus(rawInput: SetVoiceStatusInput): Promise<MutationResult<DialogueNodeRecord>> {
    const input = SetVoiceStatusInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const node = this.requireNodeByLineId(input.lineId);
    const conversation = this.requireConversation(String(node.conversation_id));
    this.assertVersion("conversation", conversation.id, input.expectedVersion, conversation.version);
    if (input.source === "agent" && input.status === "final") throw new GuardrailError("Agents cannot finalize recorded voice");
    if (input.status === "final" && !input.force) throw new GuardrailError("Setting final voice status requires force", { lineId: input.lineId });
    const timestamp = now();
    const result = this.db.transaction(() => {
      this.db.prepare("UPDATE dialogue_nodes SET voice_status = ?, updated_at = ? WHERE id = ?").run(input.status, timestamp, node.id);
      return this.commitConversationMutation(conversation, "voice.status", input.source, { lineId: input.lineId, before: node.voice_status, after: input.status }, input.expectedVersion);
    }).immediate();
    return { value: this.getNodeByLineId(input.lineId), ...result };
  }

  async upsertCharacter(rawInput: UpsertCharacterInput): Promise<MutationResult<CharacterRecord>> {
    const input = UpsertCharacterInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const project = this.getProject();
    this.assertVersion("project", project.id, input.expectedVersion, project.version);
    const id = input.id ?? randomUUID();
    const existing = this.db.prepare("SELECT * FROM characters WHERE id = ?").get(id) as Row | undefined;
    const nextNumeric = existing?.numeric_id ?? (this.db.prepare("SELECT COALESCE(MAX(numeric_id), 0) + 1 AS value FROM characters WHERE project_id = ?").get(project.id) as Row).value;
    const timestamp = now();
    const result = this.db.transaction(() => {
      this.db.prepare(`INSERT INTO characters
        (id, project_id, numeric_id, name, display_names_json, is_player, portrait_path, description, actor_notes, voice_notes, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, display_names_json = excluded.display_names_json,
          is_player = excluded.is_player, portrait_path = excluded.portrait_path, description = excluded.description,
          actor_notes = excluded.actor_notes, voice_notes = excluded.voice_notes, updated_at = excluded.updated_at`).run(
        id, project.id, nextNumeric, input.name, JSON.stringify(input.displayNames), input.isPlayer ? 1 : 0, input.portraitPath,
        input.description, input.actorNotes, input.voiceNotes, existing?.created_at ?? timestamp, timestamp,
      );
      return this.commitProjectMutation(project, existing ? "character.update" : "character.create", input.source, { id, name: input.name }, input.expectedVersion);
    }).immediate();
    const value = this.listCharacters().find((character) => character.id === id);
    if (!value) throw new NotFoundError("Character", id);
    return { value, ...result };
  }

  async declareVariable(rawInput: DeclareVariableInput): Promise<MutationResult<VariableRecord>> {
    const input = DeclareVariableInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const project = this.getProject();
    this.assertVersion("project", project.id, input.expectedVersion, project.version);
    const correctType = (input.type === "boolean" && typeof input.initialValue === "boolean")
      || (input.type === "number" && typeof input.initialValue === "number")
      || (input.type === "text" && typeof input.initialValue === "string");
    if (!correctType) throw new ConflictError("Variable initial value does not match its declared type", { name: input.name, type: input.type });
    const existing = this.db.prepare("SELECT id, created_at FROM variables WHERE project_id = ? AND name = ?").get(project.id, input.name) as Row | undefined;
    const id = existing ? String(existing.id) : randomUUID();
    const numericId = existing
      ? Number((this.db.prepare("SELECT numeric_id FROM variables WHERE id = ?").get(id) as Row).numeric_id)
      : Number((this.db.prepare("SELECT COALESCE(MAX(numeric_id), 0) + 1 AS value FROM variables WHERE project_id = ?").get(project.id) as Row).value);
    const timestamp = now();
    const result = this.db.transaction(() => {
      this.db.prepare(`INSERT INTO variables
        (id, project_id, numeric_id, name, type, initial_value_json, description, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id, name) DO UPDATE SET type = excluded.type, initial_value_json = excluded.initial_value_json,
          description = excluded.description, updated_at = excluded.updated_at`).run(
        id, project.id, numericId, input.name, input.type, JSON.stringify(input.initialValue), input.description, existing?.created_at ?? timestamp, timestamp,
      );
      return this.commitProjectMutation(project, existing ? "variable.update" : "variable.create", input.source, { id, name: input.name, type: input.type }, input.expectedVersion);
    }).immediate();
    const value = this.listVariables().find((variable) => variable.id === id);
    if (!value) throw new NotFoundError("Variable", id);
    return { value, ...result };
  }

  /** Storyboard items in reading order: scene by scene, part by part. */
  listStoryboard(sceneId?: string): StoryboardItemRecord[] {
    return (this.db.prepare(`SELECT item.* FROM storyboard_items item JOIN scenes scene ON scene.id = item.scene_id
      ${sceneId ? "WHERE item.scene_id = ?" : ""}
      ORDER BY scene.sort_order, scene.name, scene.id, item.position, item.id`).all(...(sceneId ? [sceneId] : [])) as Row[]).map(mapStoryboardItem);
  }

  getStoryboardItem(id: string): StoryboardItemRecord {
    const row = this.db.prepare("SELECT * FROM storyboard_items WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Storyboard item", id);
    return mapStoryboardItem(row);
  }

  async addStoryboardItem(rawInput: AddStoryboardItemInput): Promise<MutationResult<StoryboardItemRecord>> {
    const input = AddStoryboardItemInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const project = this.getProject();
    this.assertVersion("project", project.id, input.expectedVersion, project.version);
    this.requireScene(input.sceneId);
    this.assertLines(input.lineIds);
    const id = randomUUID();
    const result = this.db.transaction(() => {
      const items = this.listStoryboard(input.sceneId);
      const before = input.beforeId ? items.find((item) => item.id === input.beforeId) : undefined;
      if (input.beforeId && !before) throw new NotFoundError("Storyboard item", input.beforeId);
      const part = input.part ?? before?.part ?? items.at(-1)?.part ?? "";
      const label = input.label ?? nextStoryboardLabel(items, input.kind, part);
      this.assertStoryboardLabel(input.sceneId, label);
      this.insertStoryboardItem(project.id, input.sceneId, id, items.length, { ...input, part, label });
      const order = items.map((item) => ({ id: item.id, part: item.part }));
      order.splice(before ? items.indexOf(before) : order.length, 0, { id, part });
      this.saveStoryboardOrder(order);
      return this.commitProjectMutation(project, "storyboard.add", input.source, { id, sceneId: input.sceneId, kind: input.kind, label, part }, input.expectedVersion);
    }).immediate();
    return { value: this.getStoryboardItem(id), ...result };
  }

  async updateStoryboardItem(rawInput: UpdateStoryboardItemInput): Promise<MutationResult<StoryboardItemRecord>> {
    const input = UpdateStoryboardItemInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const project = this.getProject();
    this.assertVersion("project", project.id, input.expectedVersion, project.version);
    const result = this.db.transaction(() => {
      const existing = this.getStoryboardItem(input.id);
      const fields = (Object.keys(storyboardColumns) as Array<keyof typeof storyboardColumns>).filter((field) => input[field] !== undefined);
      if (fields.length === 0) throw new ConflictError("Update storyboard item requires at least one editable field", { id: input.id });
      if (input.label !== undefined && input.label !== existing.label) this.assertStoryboardLabel(existing.sceneId, input.label);
      // A line that has since left the script may stay where it is; only new references must exist.
      if (input.lineIds) this.assertLines(input.lineIds.filter((lineId) => !existing.lineIds.includes(lineId)));
      for (const mark of input.faces ?? []) this.assertCharacter(mark.characterId);
      const values = fields.map((field) => field === "lineIds" || field === "faces" ? JSON.stringify(input[field]) : field === "gameView" ? Number(input.gameView) : input[field]);
      this.db.prepare(`UPDATE storyboard_items SET ${fields.map((field) => `${storyboardColumns[field]} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
        .run(...values, now(), input.id);
      if (input.part !== undefined && input.part !== existing.part) {
        const others = this.listStoryboard(existing.sceneId).filter((item) => item.id !== existing.id);
        this.saveStoryboardOrder([...others, { id: existing.id, part: input.part }]);
      }
      return this.commitProjectMutation(project, "storyboard.update", input.source, {
        id: existing.id, label: existing.label,
        before: Object.fromEntries(fields.map((field) => [field, existing[field]])),
        after: Object.fromEntries(fields.map((field) => [field, input[field]])),
      }, input.expectedVersion);
    }).immediate();
    return { value: this.getStoryboardItem(input.id), ...result };
  }

  async moveStoryboardItem(rawInput: MoveStoryboardItemInput): Promise<MutationResult<StoryboardItemRecord>> {
    const input = MoveStoryboardItemInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const project = this.getProject();
    this.assertVersion("project", project.id, input.expectedVersion, project.version);
    if (input.beforeId === input.id) throw new ConflictError("A storyboard item cannot stand in front of itself", { id: input.id });
    const result = this.db.transaction(() => {
      const existing = this.getStoryboardItem(input.id);
      const order = this.listStoryboard(existing.sceneId).filter((item) => item.id !== existing.id);
      const target = input.beforeId ? order.findIndex((item) => item.id === input.beforeId) : order.length;
      if (target < 0) throw new NotFoundError("Storyboard item in this scene", String(input.beforeId));
      const part = input.part ?? order[target]?.part ?? existing.part;
      const next: Array<{ id: string; part: string }> = [...order];
      next.splice(target, 0, { id: existing.id, part });
      this.saveStoryboardOrder(next);
      const moved = this.getStoryboardItem(existing.id);
      return this.commitProjectMutation(project, "storyboard.move", input.source, {
        id: existing.id, label: existing.label,
        before: { part: existing.part, position: existing.position }, after: { part: moved.part, position: moved.position },
      }, input.expectedVersion);
    }).immediate();
    return { value: this.getStoryboardItem(input.id), ...result };
  }

  /** Renames a part of one scene's storyboard, or moves the whole part in front of another. */
  async updateStoryboardPart(rawInput: UpdateStoryboardPartInput): Promise<MutationResult<StoryboardItemRecord[]>> {
    const input = UpdateStoryboardPartInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const project = this.getProject();
    this.assertVersion("project", project.id, input.expectedVersion, project.version);
    if (input.name === undefined && input.beforePart === undefined) throw new ConflictError("Update storyboard part requires a new name or a new place", { part: input.part });
    const result = this.db.transaction(() => {
      const items = this.listStoryboard(input.sceneId);
      const moving = items.filter((item) => item.part === input.part);
      if (moving.length === 0) throw new NotFoundError("Storyboard part", input.part);
      const name = input.name ?? input.part;
      if (name !== input.part && items.some((item) => item.part === name)) throw new ConflictError(`This scene already has a part called ${name}`, { part: name });
      let order: Array<{ id: string; part: string }> = items.map((item) => ({ id: item.id, part: item.part === input.part ? name : item.part }));
      if (input.beforePart !== undefined) {
        const rest = order.filter((item) => item.part !== name);
        const target = input.beforePart === null ? rest.length : rest.findIndex((item) => item.part === input.beforePart);
        if (target < 0) throw new NotFoundError("Storyboard part", String(input.beforePart));
        order = [...rest.slice(0, target), ...order.filter((item) => item.part === name), ...rest.slice(target)];
      }
      this.saveStoryboardOrder(order);
      return this.commitProjectMutation(project, "storyboard.part", input.source, { sceneId: input.sceneId, before: { part: input.part }, after: { part: name, beforePart: input.beforePart } }, input.expectedVersion);
    }).immediate();
    return { value: this.listStoryboard(input.sceneId), ...result };
  }

  async deleteStoryboardItem(rawInput: DeleteStoryboardItemInput): Promise<MutationResult<{ deletedId: string }>> {
    const input = DeleteStoryboardItemInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const project = this.getProject();
    this.assertVersion("project", project.id, input.expectedVersion, project.version);
    const existing = this.getStoryboardItem(input.id);
    if (input.confirmation !== existing.label) throw new GuardrailError("Deletion confirmation must exactly match the storyboard label", { id: input.id, label: existing.label });
    const result = this.db.transaction(() => {
      this.db.prepare("DELETE FROM storyboard_items WHERE id = ?").run(input.id);
      this.saveStoryboardOrder(this.listStoryboard(existing.sceneId));
      // The whole record goes into history. Its pictures stay in the storyboard folder, so a restored backup finds them.
      return this.commitProjectMutation(project, "storyboard.delete", input.source, { deleted: existing }, input.expectedVersion);
    }).immediate();
    return { value: { deletedId: input.id }, ...result };
  }

  /** Copies an image into the project and shows it in one slot of a storyboard item. The original file is left alone. */
  async setStoryboardPicture(rawInput: SetStoryboardPictureInput): Promise<MutationResult<StoryboardItemRecord>> {
    const input = SetStoryboardPictureInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const project = this.getProject();
    this.assertVersion("project", project.id, input.expectedVersion, project.version);
    const existing = this.getStoryboardItem(input.id);
    const stored = input.filePath === null ? null
      : await storeStoryboardPicture(this.paths, input.filePath, { sceneSlug: this.requireScene(existing.sceneId).slug, label: existing.label, slot: input.slot });
    const result = this.db.transaction(() => {
      const current = this.getStoryboardItem(input.id);
      const before = input.slot === "picture" ? current.picturePath : current.drawingPath;
      const other = input.slot === "picture" ? current.drawingPath : current.picturePath;
      // A new image is the one to look at. Clearing a slot falls back to the other one.
      const shown = stored ? input.slot : other ? (input.slot === "picture" ? "drawing" : "picture") : "picture";
      this.db.prepare(`UPDATE storyboard_items SET ${input.slot === "picture" ? "picture_path" : "drawing_path"} = ?, shown_picture = ?, updated_at = ? WHERE id = ?`)
        .run(stored, shown, now(), input.id);
      return this.commitProjectMutation(project, "storyboard.picture", input.source, { id: current.id, label: current.label, slot: input.slot, before, after: stored }, input.expectedVersion);
    }).immediate();
    return { value: this.getStoryboardItem(input.id), ...result };
  }

  /** Adds a whole list of shots and play blocks to the end of a scene's storyboard, all or nothing. */
  async importStoryboard(rawInput: ImportStoryboardInput): Promise<MutationResult<StoryboardItemRecord[]>> {
    const input = ImportStoryboardInputSchema.parse(rawInput);
    await this.ensureRollingBackup();
    const project = this.getProject();
    this.assertVersion("project", project.id, input.expectedVersion, project.version);
    const scene = this.requireScene(input.sceneId);
    this.assertLines(input.items.flatMap((item) => item.lineIds));
    const pictures: Array<{ picture: string | null; drawing: string | null }> = [];
    for (const [index, item] of input.items.entries()) {
      const target = { sceneSlug: scene.slug, label: item.label ?? String(index + 1) };
      pictures.push({
        picture: item.picture ? await storeStoryboardPicture(this.paths, item.picture, { ...target, slot: "picture" }) : null,
        drawing: item.drawing ? await storeStoryboardPicture(this.paths, item.drawing, { ...target, slot: "drawing" }) : null,
      });
    }
    const result = this.db.transaction(() => {
      const ids: string[] = [];
      for (const [index, item] of input.items.entries()) {
        const items = this.listStoryboard(scene.id);
        const label = item.label ?? nextStoryboardLabel(items, item.kind, item.part);
        this.assertStoryboardLabel(scene.id, label);
        const id = randomUUID();
        const { picture = null, drawing = null } = pictures[index] ?? {};
        this.insertStoryboardItem(project.id, scene.id, id, items.length, { ...item, label });
        this.db.prepare("UPDATE storyboard_items SET picture_path = ?, drawing_path = ?, shown_picture = ? WHERE id = ?").run(picture, drawing, drawing ? "drawing" : "picture", id);
        ids.push(id);
      }
      this.saveStoryboardOrder(this.listStoryboard(scene.id));
      return this.commitProjectMutation(project, "storyboard.import", input.source, { sceneId: scene.id, ids }, input.expectedVersion);
    }).immediate();
    return { value: this.listStoryboard(scene.id), ...result };
  }

  private insertStoryboardItem(projectId: string, sceneId: string, id: string, position: number, item: {
    kind: StoryboardItemKind; part: string; label: string; title: string; description: string; camera: string; lensMm: number | null; gameView: boolean;
    seconds: number | null; sound: string; startsWhen: string; endsWhen: string; lineIds: string[];
  }): void {
    const timestamp = now();
    this.db.prepare(`INSERT INTO storyboard_items
      (id, project_id, scene_id, kind, position, part, label, title, description, camera, lens_mm, game_view, seconds, sound, starts_when, ends_when, line_ids_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, projectId, sceneId, item.kind, position, item.part, item.label, item.title, item.description, item.camera, item.lensMm, Number(item.gameView),
      item.seconds, item.sound, item.startsWhen, item.endsWhen, JSON.stringify(item.lineIds), timestamp, timestamp,
    );
  }

  /** Items of one part always stay together, in the order the parts first appear. */
  private saveStoryboardOrder(order: ReadonlyArray<{ id: string; part: string }>): void {
    const save = this.db.prepare("UPDATE storyboard_items SET position = ?, part = ? WHERE id = ?");
    groupStoryboardParts(order).forEach((item, position) => save.run(position, item.part, item.id));
  }

  private assertStoryboardLabel(sceneId: string, label: string): void {
    if (this.db.prepare("SELECT 1 FROM storyboard_items WHERE scene_id = ? AND label = ?").get(sceneId, label)) {
      throw new ConflictError(`This scene already has a storyboard item called ${label}`, { sceneId, label });
    }
  }

  private assertLines(lineIds: readonly string[]): void {
    for (const lineId of new Set(lineIds)) this.requireNodeByLineId(lineId);
  }

  private requireScene(id: string): SceneRecord {
    const row = this.db.prepare("SELECT * FROM scenes WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Scene", id);
    return mapScene(row);
  }

  async createBackup(kind: "rolling" | "named", label: string | null = null): Promise<BackupRecord> {
    const project = this.getProject();
    await mkdir(this.paths.backups, { recursive: true });
    const timestamp = now();
    const stamp = timestamp.replace(/[:.]/g, "-");
    const id = randomUUID();
    const filename = `${stamp}-${id.slice(0, 8)}-${kind}${label ? `-${safeFilePart(label)}` : ""}.sqlite`;
    const filePath = path.join(this.paths.backups, filename);
    await this.db.backup(filePath);
    const record: BackupRecord = { id, projectId: project.id, kind, label, filePath, createdAt: timestamp };
    this.db.prepare("INSERT INTO backup_records(id, project_id, kind, label, file_path, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(record.id, record.projectId, record.kind, record.label, record.filePath, record.createdAt);
    if (kind === "rolling") await this.pruneRollingBackups();
    return record;
  }

  listBackups(): BackupRecord[] {
    return (this.db.prepare("SELECT * FROM backup_records ORDER BY created_at DESC, id DESC").all() as Row[]).map((row) => ({
      id: String(row.id), projectId: String(row.project_id), kind: String(row.kind) as BackupRecord["kind"],
      label: row.label === null ? null : String(row.label), filePath: this.resolveBackupPath(String(row.file_path)), createdAt: String(row.created_at),
    }));
  }

  /** Backup paths are stored absolute; fall back to the backups folder when the project has been moved or cloned. */
  private resolveBackupPath(stored: string): string {
    if (existsSync(stored)) return stored;
    return path.join(this.paths.backups, path.basename(stored));
  }

  async approveReview(label: string): Promise<ReviewSnapshotRecord> {
    const cleanLabel = label.trim();
    if (!cleanLabel) throw new ConflictError("Review snapshot label is required");
    const backup = await this.createBackup("named", cleanLabel);
    const project = this.getProject();
    const last = this.db.prepare("SELECT COALESCE(MAX(sequence), 0) AS value FROM mutation_log WHERE project_id = ?").get(project.id) as Row;
    const record: ReviewSnapshotRecord = {
      id: randomUUID(), projectId: project.id, backupId: backup.id, label: cleanLabel,
      mutationSequence: Number(last.value), createdAt: now(),
    };
    this.db.prepare(`INSERT INTO review_snapshots
      (id, project_id, backup_id, label, mutation_sequence, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(record.id, record.projectId, record.backupId, record.label, record.mutationSequence, record.createdAt);
    return record;
  }

  async restoreBackup(backupId: string, confirmation: string): Promise<{ restoredBackupId: string; database: string; safetyBackupId: string }> {
    if (confirmation !== backupId) throw new GuardrailError("Restore confirmation must exactly match the backup ID", { backupId });
    const row = this.db.prepare("SELECT file_path FROM backup_records WHERE id = ?").get(backupId) as Row | undefined;
    if (!row) throw new NotFoundError("Backup", backupId);
    const source = this.resolveBackupPath(String(row.file_path));
    const temporary = `${this.paths.database}.${randomUUID().slice(0, 8)}.restore`;
    await copyFile(source, temporary);
    try {
      const check = new Database(temporary);
      try {
        if (check.pragma("integrity_check", { simple: true }) !== "ok") throw new ConflictError("Selected backup failed SQLite integrity checking", { backupId });
        // Bring an older snapshot up to the current schema so connections that stay open keep working.
        runMigrations(check);
        // Keep the current state restorable, and carry every known backup into the restored database so
        // later pruning never mistakes newer backups for orphans.
        const safety = await this.createBackup("named", "Before restore");
        const records = this.db.prepare("SELECT id, project_id, kind, label, file_path, created_at FROM backup_records").all() as Row[];
        const insert = check.prepare(`INSERT OR IGNORE INTO backup_records(id, project_id, kind, label, file_path, created_at)
          VALUES (@id, @project_id, @kind, @label, @file_path, @created_at)`);
        check.transaction(() => { for (const record of records) insert.run(record); })();
        // The SQLite backup API writes into the live database under proper locks, so other open
        // connections (desktop, MCP, CLI) see the restored content instead of a deleted WAL.
        await check.backup(this.paths.database);
        this.close();
        return { restoredBackupId: backupId, database: this.paths.database, safetyBackupId: safety.id };
      } finally {
        check.close();
      }
    } finally {
      await Promise.all([temporary, `${temporary}-wal`, `${temporary}-shm`].map((file) => unlink(file).catch(() => undefined)));
    }
  }

  checkpoint(): void {
    this.db.pragma("wal_checkpoint(PASSIVE)");
  }

  private async ensureRollingBackup(): Promise<void> {
    const last = this.db.prepare("SELECT created_at FROM backup_records WHERE kind = 'rolling' ORDER BY created_at DESC LIMIT 1").get() as Row | undefined;
    if (!last || Date.now() - Date.parse(String(last.created_at)) >= ROLLING_BACKUP_INTERVAL_MS) await this.createBackup("rolling");
  }

  private async pruneRollingBackups(): Promise<void> {
    const stale = this.db.prepare("SELECT id, file_path FROM backup_records WHERE kind = 'rolling' ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?")
      .all(ROLLING_BACKUP_LIMIT) as Row[];
    for (const row of stale) {
      await unlink(this.resolveBackupPath(String(row.file_path))).catch(() => undefined);
      this.db.prepare("DELETE FROM backup_records WHERE id = ?").run(row.id);
    }
  }

  private allocateLineId(prefix: string): string {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const lineId = `${prefix}-${randomUUID().replaceAll("-", "").slice(0, 10)}`;
      if (!this.db.prepare("SELECT 1 FROM dialogue_nodes WHERE line_id = ?").get(lineId)) return lineId;
    }
    throw new ConflictError("Could not allocate a unique Line ID");
  }

  private assertCharacter(id: string | null | undefined): void {
    if (id && !this.db.prepare("SELECT 1 FROM characters WHERE id = ?").get(id)) throw new NotFoundError("Character", id);
  }

  private requireConversation(id: string): ConversationRecord {
    const row = this.db.prepare("SELECT * FROM conversations WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Conversation", id);
    return mapConversation(row);
  }

  private requireNode(id: string): Row {
    const row = this.db.prepare("SELECT * FROM dialogue_nodes WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new NotFoundError("Dialogue node", id);
    return row;
  }

  private requireNodeByLineId(lineId: string): Row {
    const row = this.db.prepare("SELECT * FROM dialogue_nodes WHERE line_id = ?").get(lineId) as Row | undefined;
    if (!row) throw new NotFoundError("Line", lineId);
    return row;
  }

  getNodeByLineId(lineId: string): DialogueNodeRecord {
    const row = this.requireNodeByLineId(lineId);
    const texts = (this.db.prepare("SELECT * FROM node_texts WHERE node_id = ? ORDER BY language_code").all(row.id) as Row[]).map(mapNodeText);
    return mapNode(row, texts);
  }

  private assertVersion(aggregateType: "project" | "conversation", aggregateId: string, expected: number | undefined, current: number): void {
    if (expected === undefined || expected === current) return;
    const changes = (this.db.prepare(`SELECT * FROM mutation_log
      WHERE aggregate_type = ? AND aggregate_id = ? AND new_version > ? ORDER BY sequence`).all(aggregateType, aggregateId, expected) as Row[])
      .map((row) => this.mapMutation(row));
    throw new ConcurrencyError(aggregateId, expected, current, changes);
  }

  private commitProjectMutation(project: ProjectRecord, operation: string, source: MutationSource, changes: unknown, expectedVersion?: number): { version: number; changeSequence: number } {
    const current = this.getProject();
    this.assertVersion("project", current.id, expectedVersion, current.version);
    const version = current.version + 1;
    const timestamp = now();
    this.db.prepare("UPDATE projects SET version = ?, updated_at = ? WHERE id = ?").run(version, timestamp, current.id);
    const result = this.db.prepare(`INSERT INTO mutation_log
      (project_id, aggregate_type, aggregate_id, conversation_id, base_version, new_version, operation, source, changes_json, created_at)
      VALUES (?, 'project', ?, NULL, ?, ?, ?, ?, ?, ?)`).run(
      current.id, current.id, current.version, version, operation, source, JSON.stringify(changes), timestamp,
    );
    return { version, changeSequence: Number(result.lastInsertRowid) };
  }

  private commitConversationMutation(conversation: ConversationRecord, operation: string, source: MutationSource, changes: unknown, expectedVersion?: number): { version: number; changeSequence: number } {
    const current = this.requireConversation(conversation.id);
    this.assertVersion("conversation", current.id, expectedVersion, current.version);
    const version = current.version + 1;
    const timestamp = now();
    this.db.prepare("UPDATE conversations SET version = ?, updated_at = ? WHERE id = ?").run(version, timestamp, current.id);
    const result = this.db.prepare(`INSERT INTO mutation_log
      (project_id, aggregate_type, aggregate_id, conversation_id, base_version, new_version, operation, source, changes_json, created_at)
      VALUES (?, 'conversation', ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      current.projectId, current.id, current.id, current.version, version, operation, source, JSON.stringify(changes), timestamp,
    );
    return { version, changeSequence: Number(result.lastInsertRowid) };
  }

  private mapMutation(row: Row): MutationRecord {
    return {
      sequence: Number(row.sequence), aggregateType: String(row.aggregate_type) as MutationRecord["aggregateType"],
      aggregateId: String(row.aggregate_id), conversationId: row.conversation_id ? String(row.conversation_id) : null,
      baseVersion: Number(row.base_version), newVersion: Number(row.new_version), operation: String(row.operation),
      source: String(row.source) as MutationSource, changes: parseJson<unknown>(row.changes_json), createdAt: String(row.created_at),
    };
  }

  private refreshSearch(lineId: string, language: string, text: string, menuText: string | null): void {
    this.db.prepare("DELETE FROM line_search WHERE line_id = ? AND language_code = ?").run(lineId, language);
    this.db.prepare("INSERT INTO line_search(line_id, language_code, dialogue_text, menu_text) VALUES (?, ?, ?, ?)")
      .run(lineId, language, text, menuText);
  }
}
