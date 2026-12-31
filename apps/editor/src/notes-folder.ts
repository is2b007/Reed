import { existsSync } from "node:fs";
import path from "node:path";

export function parseNotesFolders(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => path.isAbsolute(entry[0]) && typeof entry[1] === "string" && path.isAbsolute(entry[1])));
}

/** Obsidian keeps its settings in a hidden folder at the top of a vault; the notes folder may lie further down. */
export function inObsidianVault(folder: string): boolean {
  for (let at = path.resolve(folder); ; at = path.dirname(at)) {
    if (existsSync(path.join(at, ".obsidian"))) return true;
    if (at === path.dirname(at)) return false;
  }
}
