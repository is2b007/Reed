import { mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { FaceNameSchema, type FaceMark } from "@reed/schema";
import { NotFoundError } from "./errors.js";
import type { DialogueNodeRecord } from "./models.js";
import type { ReedProjectPaths } from "./paths.js";
import type { ReedProject } from "./project.js";
import { storeFacePicture } from "./storyboard.js";

/** What one face of one character looks like. The file name says whose it is, so nothing else has to be kept in step. */
export interface FacePictureRecord { characterId: string; face: string; picturePath: string; }

const FACE_FILE = /^(.+)-[0-9a-f]{10}\.(?:png|jpg)$/u;

export async function listFacePictures(paths: ReedProjectPaths): Promise<FacePictureRecord[]> {
  const folders = (await readdir(paths.faces, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const pictures: FacePictureRecord[] = [];
  for (const characterId of folders) for (const name of (await readdir(path.join(paths.faces, characterId)).catch(() => [])).sort()) {
    const face = FACE_FILE.exec(name)?.[1];
    if (face) pictures.push({ characterId, face, picturePath: path.posix.join("storyboard", "faces", characterId, name) });
  }
  return pictures;
}

/** Adds every PNG or JPEG in a folder as the face it is named after, such as worried.png. A newer picture replaces the old one. */
export async function addFacePictures(reed: ReedProject, characterId: string, folder: string): Promise<{ added: string[]; unknown: string[] }> {
  if (!reed.listCharacters().some((character) => character.id === characterId)) throw new NotFoundError("Character", characterId);
  const source = path.resolve(folder);
  const names = await readdir(source).catch(() => null);
  if (!names) throw new NotFoundError("Face folder", source);
  const before = (await listFacePictures(reed.paths)).filter((picture) => picture.characterId === characterId);
  await mkdir(path.join(reed.paths.faces, characterId), { recursive: true });
  const added: string[] = [];
  const unknown: string[] = [];
  for (const name of names.filter((entry) => /\.(?:png|jpe?g)$/iu.test(entry) && !entry.startsWith(".")).sort()) {
    const face = FaceNameSchema.safeParse(path.parse(name).name);
    if (!face.success) { unknown.push(name); continue; }
    const stored = await storeFacePicture(reed.paths, path.join(source, name), characterId, face.data);
    for (const old of before) if (old.face === face.data && old.picturePath !== stored) await rm(path.join(reed.paths.root, old.picturePath), { force: true });
    added.push(face.data);
  }
  return { added, unknown };
}

/** Marks with the names a game knows people by. People who have left the project are left out. */
export function namedFaces(marks: readonly FaceMark[] | undefined, names: ReadonlyMap<string, string>): Array<{ character: string; face: string; at: number }> {
  return (marks ?? []).flatMap(({ characterId, face, at }) => { const character = names.get(characterId); return character ? [{ character, face, at }] : []; });
}

/** "Keeper=worried; Maria=happy@1.5": who changes their face, and how many seconds into the line when it is not at its start. */
export function facesField(node: Pick<DialogueNodeRecord, "faces">, names: ReadonlyMap<string, string>): string {
  return namedFaces(node.faces, names).map(({ character, face, at }) => `${character}=${face}${at > 0 ? `@${at}` : ""}`).join("; ");
}
