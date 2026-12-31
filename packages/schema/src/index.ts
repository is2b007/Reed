import { z } from "zod";
import { GAME_LANGUAGE_CATALOG, canonicalizeLanguageCode, isLanguageCode } from "./languages.js";

export * from "./languages.js";
export * from "./notes.js";
export * from "./storyboard.js";

export const SCHEMA_VERSION = 1 as const;

export const DEFAULT_LANGUAGES = ["en", "el", "it", "de", "griko"] as const;

export const IdSchema = z.string().uuid();
export const LineIdSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{3,63}$/);
export const LanguageCodeSchema = z.preprocess(
  (value) => typeof value === "string" ? canonicalizeLanguageCode(value) : value,
  z.string().min(2).max(63)
    .refine(isLanguageCode, "Use a valid BCP 47 language tag, for example en, pt-BR, zh-Hans, or x-griko"),
);

export const NodeKindSchema = z.enum(["start", "line", "choice", "group"]);
export const TextStatusSchema = z.enum([
  "placeholder",
  "draft",
  "polished",
  "edited",
  "final",
  "rework",
]);
export const VoiceStatusSchema = z.enum([
  "none",
  "placeholder",
  "recorded",
  "processed",
  "final",
  "rework",
]);
export const VerificationStatusSchema = z.enum(["unverified", "native-verified"]);
export const SubtitleOverrideSchema = z.enum(["none", "forced"]);
export const MutationSourceSchema = z.enum(["human", "agent", "system"]);
export const VariableTypeSchema = z.enum(["boolean", "number", "text"]);
export const PullRequestProviderSchema = z.enum(["disabled", "github"]);
export const GitBranchNameSchema = z.string().trim().min(1).max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, "Branch names may contain letters, numbers, dots, underscores, hyphens, and slashes")
  .refine((value) => !value.includes("..") && !value.includes("//") && !value.includes("@{") && !value.endsWith(".") && !value.endsWith("/") && !value.endsWith(".lock"), "Invalid Git branch name");

export const CreateProjectInputSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    slug: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
    languages: z.array(LanguageCodeSchema).min(1).default([...DEFAULT_LANGUAGES]),
    defaultLanguage: LanguageCodeSchema.default("en"),
  })
  .superRefine((value, ctx) => {
    if (!value.languages.includes(value.defaultLanguage)) {
      ctx.addIssue({
        code: "custom",
        path: ["defaultLanguage"],
        message: "defaultLanguage must be included in languages",
      });
    }
    if (new Set(value.languages).size !== value.languages.length) {
      ctx.addIssue({ code: "custom", path: ["languages"], message: "languages must be unique" });
    }
  });

export const UpdateProjectInputFields = {
  name: z.string().trim().min(1).max(120).optional(),
  slug: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,62}$/).optional(),
  languages: z.array(LanguageCodeSchema).min(1).optional(),
  defaultLanguage: LanguageCodeSchema.optional(),
  pullRequestProvider: PullRequestProviderSchema.optional(),
  pullRequestBaseBranch: GitBranchNameSchema.optional(),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
} satisfies z.ZodRawShape;

export const UpdateProjectInputSchema = z.object(UpdateProjectInputFields).superRefine((value, ctx) => {
  if (value.languages && new Set(value.languages).size !== value.languages.length) {
    ctx.addIssue({ code: "custom", path: ["languages"], message: "languages must be unique" });
  }
  if (value.languages && value.defaultLanguage && !value.languages.includes(value.defaultLanguage)) {
    ctx.addIssue({ code: "custom", path: ["defaultLanguage"], message: "defaultLanguage must be included in languages" });
  }
});

export const CreateLevelInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  sortOrder: z.number().int().nonnegative().default(0),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
});

export const CreateSceneInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  slug: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,62}$/),
  levelId: IdSchema.nullable().optional(),
  partitionId: IdSchema.optional(),
  beatRef: z.string().trim().max(300).default(""),
  sortOrder: z.number().int().nonnegative().default(0),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
});

export const UpdateSceneInputSchema = z.object({
  id: IdSchema,
  name: z.string().trim().min(1).max(120).optional(),
  beatRef: z.string().trim().max(300).optional(),
  sortOrder: z.number().int().nonnegative().optional(),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
});

export const CreateConversationInputSchema = z.object({
  sceneId: IdSchema,
  title: z.string().trim().min(1).max(200),
  description: z.string().max(4_000).default(""),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
});

export const UpdateConversationInputSchema = z.object({
  id: IdSchema,
  /** Moves the conversation into another scene. Its Line IDs and numeric IDs stay as they were issued. */
  sceneId: IdSchema.optional(),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(4_000).optional(),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
});

export const AddNodeInputSchema = z.object({
  conversationId: IdSchema,
  kind: NodeKindSchema.exclude(["start"]).default("line"),
  speakerCharacterId: IdSchema.nullable().optional(),
  listenerCharacterId: IdSchema.nullable().optional(),
  spokenLanguage: LanguageCodeSchema.optional(),
  text: z.string().max(20_000).optional(),
  menuText: z.string().max(2_000).optional(),
  isTerminal: z.boolean().default(false),
  x: z.number().finite().default(0),
  y: z.number().finite().default(0),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
});

/** A line written where it is seen or heard: under a shot or play block, or at the end of a conversation. */
export const WriteLineInputSchema = z.object({
  itemId: IdSchema.optional(),
  conversationId: IdSchema.optional(),
  text: z.string().trim().min(1).max(20_000),
  /** The language the text is written in; the project's default language when left out. */
  language: LanguageCodeSchema.optional(),
  speakerCharacterId: IdSchema.nullable().optional(),
  source: MutationSourceSchema.default("human"),
});

export const LinkNodesInputSchema = z.object({
  originNodeId: IdSchema,
  destinationNodeId: IdSchema,
  priority: z.number().int().nonnegative().default(0),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
  force: z.boolean().default(false),
});

export const SetNodeTextInputSchema = z.object({
  lineId: LineIdSchema,
  language: LanguageCodeSchema,
  text: z.string().max(20_000),
  menuText: z.string().max(2_000).nullable().optional(),
  verificationStatus: VerificationStatusSchema.optional(),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
  force: z.boolean().default(false),
});

export const SetLineStatusInputSchema = z.object({
  lineId: LineIdSchema,
  status: TextStatusSchema,
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
  force: z.boolean().default(false),
});

export const SetVoiceStatusInputSchema = z.object({
  lineId: LineIdSchema,
  status: VoiceStatusSchema,
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
  force: z.boolean().default(false),
});

export const AddVoiceInputSchema = z.object({
  lineId: LineIdSchema,
  filePath: z.string().min(1).max(2_000),
  /** The language that is heard; the line's spoken language when left out. */
  language: LanguageCodeSchema.optional(),
  status: VoiceStatusSchema.exclude(["none", "final"]).default("placeholder"),
  /** Seconds into the file at which a long subtitle changes to its next piece. */
  breaks: z.array(z.number().nonnegative().max(3_600)).max(20).default([]),
  source: MutationSourceSchema.default("human"),
});

export const UpsertCharacterInputSchema = z.object({
  id: IdSchema.optional(),
  name: z.string().trim().min(1).max(120),
  displayNames: z.record(LanguageCodeSchema, z.string().max(200)).default({}),
  isPlayer: z.boolean().default(false),
  portraitPath: z.string().max(1_000).nullable().default(null),
  description: z.string().max(8_000).default(""),
  actorNotes: z.string().max(8_000).default(""),
  voiceNotes: z.string().max(8_000).default(""),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
});

export const DeclareVariableInputSchema = z.object({
  name: z.string().trim().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/),
  type: VariableTypeSchema,
  initialValue: z.union([z.boolean(), z.number(), z.string()]),
  description: z.string().max(2_000).default(""),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
});

export const CreatePartitionInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  scopeType: z.enum(["project", "level", "scene"]),
  scopeId: IdSchema.nullable().default(null),
  baseId: z.number().int().nonnegative(),
  rangeSize: z.number().int().positive().default(100_000),
  exportOrder: z.number().int().nonnegative().default(0),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
});

/** One word a game engine can look up: "worried", "surprised". */
export const FaceNameSchema = z.string().trim().toLowerCase().regex(/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,39}$/u, "A face is one word, such as worried");

/** Somebody's face changes here and stays until their next mark. */
export const FaceMarkSchema = z.object({
  characterId: IdSchema,
  face: FaceNameSchema,
  /** Seconds after the line or shot begins. */
  at: z.number().nonnegative().max(36_000).default(0),
});

const FaceMarksSchema = z.array(FaceMarkSchema).max(100)
  .refine((marks) => new Set(marks.map((mark) => `${mark.characterId} ${mark.at}`)).size === marks.length, "One person can have only one face at a time")
  .transform((marks) => [...marks].sort((left, right) => left.at - right.at));

export const UpdateNodeInputSchema = z.object({
  lineId: LineIdSchema,
  speakerCharacterId: IdSchema.nullable().optional(),
  listenerCharacterId: IdSchema.nullable().optional(),
  spokenLanguage: LanguageCodeSchema.optional(),
  sequence: z.string().max(20_000).optional(),
  conditions: z.string().max(20_000).optional(),
  userScript: z.string().max(20_000).optional(),
  subtitleOverride: SubtitleOverrideSchema.optional(),
  contextComment: z.string().max(8_000).optional(),
  voiceComment: z.string().max(8_000).optional(),
  pronunciation: z.string().max(8_000).optional(),
  contextPath: z.array(LineIdSchema).max(64).optional(),
  tags: z.array(z.string().trim().min(1).max(80)).max(100).optional(),
  faces: FaceMarksSchema.optional(),
  isTerminal: z.boolean().optional(),
  x: z.number().finite().optional(),
  y: z.number().finite().optional(),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
  force: z.boolean().default(false),
});

export const UnlinkNodesInputSchema = z.object({
  linkId: IdSchema,
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
  force: z.boolean().default(false),
});

export const DeleteNodeInputSchema = z.object({
  lineId: LineIdSchema,
  confirmation: LineIdSchema,
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
  force: z.boolean().default(false),
});

export const DeleteConversationInputSchema = z.object({
  id: IdSchema,
  /** Must be the conversation's exact title. */
  confirmation: z.string(),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
  force: z.boolean().default(false),
});

export const ImportConversationNodeSchema = z.object({
  key: z.string().trim().min(1).max(120),
  kind: NodeKindSchema.exclude(["start"]).default("line"),
  speakerCharacterId: IdSchema.nullable().optional(),
  listenerCharacterId: IdSchema.nullable().optional(),
  spokenLanguage: LanguageCodeSchema.optional(),
  texts: z.record(LanguageCodeSchema, z.string().max(20_000)).default({}),
  menuTexts: z.record(LanguageCodeSchema, z.string().max(2_000)).default({}),
  sequence: z.string().max(20_000).default(""),
  conditions: z.string().max(20_000).default(""),
  userScript: z.string().max(20_000).default(""),
  tags: z.array(z.string().trim().min(1).max(80)).default([]),
  isTerminal: z.boolean().default(false),
});

export const ImportConversationInputSchema = z.object({
  sceneId: IdSchema,
  title: z.string().trim().min(1).max(200),
  description: z.string().max(4_000).default(""),
  nodes: z.array(ImportConversationNodeSchema).min(1),
  links: z.array(z.object({
    originKey: z.string().min(1),
    destinationKey: z.string().min(1),
    priority: z.number().int().nonnegative().default(0),
  })).default([]),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("agent"),
});

export const StoryboardItemKindSchema = z.enum(["shot", "play"]);
export const StoryboardPictureSlotSchema = z.enum(["picture", "drawing"]);

const StoryboardItemFields = {
  part: z.string().trim().max(120),
  label: z.string().trim().min(1).max(24),
  title: z.string().trim().max(200),
  description: z.string().max(8_000),
  camera: z.string().trim().max(500),
  lensMm: z.number().positive().max(2_000).nullable(),
  gameView: z.boolean(),
  seconds: z.number().nonnegative().max(36_000).nullable(),
  sound: z.string().trim().max(2_000),
  startsWhen: z.string().trim().max(2_000),
  endsWhen: z.string().trim().max(2_000),
  lineIds: z.array(LineIdSchema).max(100).refine((value) => new Set(value).size === value.length, "A line can appear only once in the same shot"),
  shownPicture: StoryboardPictureSlotSchema,
  faces: FaceMarksSchema,
} satisfies z.ZodRawShape;

export const StoryboardItemContentSchema = z.object({
  kind: StoryboardItemKindSchema.default("shot"),
  part: StoryboardItemFields.part.default(""),
  label: StoryboardItemFields.label.optional(),
  title: StoryboardItemFields.title.default(""),
  description: StoryboardItemFields.description.default(""),
  camera: StoryboardItemFields.camera.default(""),
  lensMm: StoryboardItemFields.lensMm.default(null),
  gameView: StoryboardItemFields.gameView.default(false),
  seconds: StoryboardItemFields.seconds.default(null),
  sound: StoryboardItemFields.sound.default(""),
  startsWhen: StoryboardItemFields.startsWhen.default(""),
  endsWhen: StoryboardItemFields.endsWhen.default(""),
  lineIds: StoryboardItemFields.lineIds.default([]),
});

export const AddStoryboardItemInputSchema = StoryboardItemContentSchema.extend({
  sceneId: IdSchema,
  /** Without it the item joins the part of beforeId, or the last part of the scene. */
  part: StoryboardItemFields.part.optional(),
  /** Insert before this item. Without it the item joins the end of its part. */
  beforeId: IdSchema.optional(),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
});

export const UpdateStoryboardItemInputSchema = z.object(StoryboardItemFields).partial().extend({
  id: IdSchema,
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
});

export const MoveStoryboardItemInputSchema = z.object({
  id: IdSchema,
  /** The item it should stand in front of. Without it the item goes to the end of the part. */
  beforeId: IdSchema.nullable().default(null),
  /** Without it the item joins the part of beforeId, or stays in its own. */
  part: StoryboardItemFields.part.optional(),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
});

export const UpdateStoryboardPartInputSchema = z.object({
  sceneId: IdSchema,
  part: StoryboardItemFields.part,
  name: StoryboardItemFields.part.optional(),
  /** Move the part in front of this one. Null moves it to the end. */
  beforePart: StoryboardItemFields.part.nullable().optional(),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
});

export const DeleteStoryboardItemInputSchema = z.object({
  id: IdSchema,
  confirmation: z.string(),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
});

export const SetStoryboardPictureInputSchema = z.object({
  id: IdSchema,
  slot: StoryboardPictureSlotSchema.default("picture"),
  /** An image file to copy into the project. Null clears the slot. */
  filePath: z.string().min(1).max(4_000).nullable(),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("human"),
});

export const ImportStoryboardInputSchema = z.object({
  sceneId: IdSchema,
  items: z.array(StoryboardItemContentSchema.extend({
    picture: z.string().min(1).max(4_000).optional(),
    drawing: z.string().min(1).max(4_000).optional(),
  })).min(1).max(1_000),
  expectedVersion: z.number().int().positive().optional(),
  source: MutationSourceSchema.default("agent"),
});

export type CreateProjectInput = z.infer<typeof CreateProjectInputSchema>;
export type UpdateProjectInput = z.infer<typeof UpdateProjectInputSchema>;
export type CreateLevelInput = z.infer<typeof CreateLevelInputSchema>;
export type CreateSceneInput = z.infer<typeof CreateSceneInputSchema>;
export type UpdateSceneInput = z.infer<typeof UpdateSceneInputSchema>;
export type CreateConversationInput = z.infer<typeof CreateConversationInputSchema>;
export type UpdateConversationInput = z.infer<typeof UpdateConversationInputSchema>;
export type AddNodeInput = z.infer<typeof AddNodeInputSchema>;
export type LinkNodesInput = z.infer<typeof LinkNodesInputSchema>;
export type SetNodeTextInput = z.infer<typeof SetNodeTextInputSchema>;
export type SetLineStatusInput = z.infer<typeof SetLineStatusInputSchema>;
export type SetVoiceStatusInput = z.infer<typeof SetVoiceStatusInputSchema>;
export type WriteLineInput = z.input<typeof WriteLineInputSchema>;
export type AddVoiceInput = z.input<typeof AddVoiceInputSchema>;
export type UpsertCharacterInput = z.infer<typeof UpsertCharacterInputSchema>;
export type DeclareVariableInput = z.infer<typeof DeclareVariableInputSchema>;
export type CreatePartitionInput = z.infer<typeof CreatePartitionInputSchema>;
export type FaceMark = z.output<typeof FaceMarkSchema>;
export type UpdateNodeInput = z.input<typeof UpdateNodeInputSchema>;
export type UnlinkNodesInput = z.infer<typeof UnlinkNodesInputSchema>;
export type DeleteNodeInput = z.infer<typeof DeleteNodeInputSchema>;
export type DeleteConversationInput = z.input<typeof DeleteConversationInputSchema>;
export type ImportConversationInput = z.infer<typeof ImportConversationInputSchema>;
export type AddStoryboardItemInput = z.input<typeof AddStoryboardItemInputSchema>;
export type UpdateStoryboardItemInput = z.input<typeof UpdateStoryboardItemInputSchema>;
export type MoveStoryboardItemInput = z.input<typeof MoveStoryboardItemInputSchema>;
export type UpdateStoryboardPartInput = z.input<typeof UpdateStoryboardPartInputSchema>;
export type DeleteStoryboardItemInput = z.input<typeof DeleteStoryboardItemInputSchema>;
export type SetStoryboardPictureInput = z.input<typeof SetStoryboardPictureInputSchema>;
export type ImportStoryboardInput = z.input<typeof ImportStoryboardInputSchema>;
export type StoryboardItemKind = z.infer<typeof StoryboardItemKindSchema>;
export type StoryboardPictureSlot = z.infer<typeof StoryboardPictureSlotSchema>;
export type NodeKind = z.infer<typeof NodeKindSchema>;
export type TextStatus = z.infer<typeof TextStatusSchema>;
export type VoiceStatus = z.infer<typeof VoiceStatusSchema>;
export type VerificationStatus = z.infer<typeof VerificationStatusSchema>;
export type MutationSource = z.infer<typeof MutationSourceSchema>;
export type PullRequestProvider = z.infer<typeof PullRequestProviderSchema>;

export interface MutationRecord {
  sequence: number;
  aggregateType: "project" | "conversation";
  aggregateId: string;
  conversationId: string | null;
  baseVersion: number;
  newVersion: number;
  operation: string;
  source: MutationSource;
  changes: unknown;
  createdAt: string;
}

export interface ValidationIssue {
  code: string;
  severity: "error" | "warning";
  message: string;
  projectId: string;
  sceneId?: string;
  conversationId?: string;
  nodeId?: string;
  lineId?: string;
  language?: string;
}

export interface ValidationReport {
  valid: boolean;
  errors: number;
  warnings: number;
  issues: ValidationIssue[];
}

export function getSchemaDescriptor() {
  return {
    schemaVersion: SCHEMA_VERSION,
    nodeKinds: NodeKindSchema.options,
    textStatuses: TextStatusSchema.options,
    voiceStatuses: VoiceStatusSchema.options,
    verificationStatuses: VerificationStatusSchema.options,
    subtitleOverrides: SubtitleOverrideSchema.options,
    mutationSources: MutationSourceSchema.options,
    variableTypes: VariableTypeSchema.options,
    storyboardItemKinds: StoryboardItemKindSchema.options,
    storyboardPictureSlots: StoryboardPictureSlotSchema.options,
    defaultLanguages: DEFAULT_LANGUAGES,
    languageTagStandard: "IETF BCP 47",
    gameLanguageCatalog: GAME_LANGUAGE_CATALOG,
  } as const;
}
