import React, { useCallback, useEffect, useRef, useState } from "react";
import type { DialogueNodeRecord, StoryboardItemRecord, VoiceRecord } from "@reed/core";
import { formatStoryboardSeconds } from "@reed/schema";
import { picturePath, shownSlot, subtitlePieces } from "./storyboard-logic.js";

/** A line as the storyboard shows it: its words in the language on screen, and what is heard. */
export interface ScriptLine { node: DialogueNodeRecord; speaker: string; text: string; spokenText: string; conversation: string; voice: VoiceRecord | null; }

export function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error); }

export function lengthLabel(item: StoryboardItemRecord): string {
  if (item.seconds === null) return item.kind === "play" ? "no length yet" : "same moment";
  return item.kind === "play" ? `~${formatStoryboardSeconds(item.seconds)}` : `${item.seconds} s`;
}

export function cameraLabel(item: StoryboardItemRecord, none = "No camera yet"): string {
  const lens = item.gameView ? "Game camera" : item.lensMm ? `${item.lensMm} mm` : "";
  return [lens, item.camera].filter(Boolean).join(" · ") || none;
}

// Pictures are named by their content, so a path always means the same image.
const pictureCache = new Map<string, Promise<string>>();
export function loadPicture(root: string, path: string): Promise<string> {
  const key = `${root}\u001f${path}`;
  const cached = pictureCache.get(key);
  if (cached) return cached;
  const loading = window.reed.getStoryboardPicture(path);
  loading.catch(() => pictureCache.delete(key));
  pictureCache.set(key, loading);
  if (pictureCache.size > 200) pictureCache.delete(pictureCache.keys().next().value ?? "");
  return loading;
}

export function Picture({ root, path, alt, children }: { root: string; path: string | null; alt: string; children?: React.ReactNode }) {
  const [loaded, setLoaded] = useState<{ path: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!path) return;
    let current = true;
    loadPicture(root, path).then((url) => { if (current) setLoaded({ path, url }); }, () => { if (current) setLoaded({ path, url: null }); });
    return () => { current = false; };
  }, [path, root]);
  if (!path) return <>{children}</>;
  if (loaded?.path !== path) return <span className="storyboard-loading">Loading picture…</span>;
  return loaded.url ? <img src={loaded.url} alt={alt} draggable={false} /> : <span className="storyboard-loading">The picture file is missing from the storyboard folder</span>;
}

export function shownPicture(item: StoryboardItemRecord): string | null {
  const slot = shownSlot(item);
  return slot && picturePath(item, slot);
}

/** Text that saves itself after a pause or when the field is left, and takes over outside changes while it is not being edited. */
export function DraftField({ label, value, rows, type = "text", quiet = false, placeholder, onSave }: { label: string; value: string; rows?: number; type?: "text" | "number"; quiet?: boolean; placeholder?: string; onSave(value: string): void }) {
  const [draft, setDraft] = useState(value);
  const known = useRef(value);
  const sent = useRef<string | null>(null);
  const save = useRef(onSave);
  save.current = onSave;
  useEffect(() => {
    const previous = known.current;
    known.current = value;
    sent.current = null;
    setDraft((current) => current === previous ? value : current);
  }, [value]);
  const commit = useCallback((next: string) => {
    if (next === known.current || next === sent.current) return;
    sent.current = next;
    save.current(next);
  }, []);
  useEffect(() => {
    const timer = window.setTimeout(() => commit(draft), 900);
    return () => window.clearTimeout(timer);
  }, [commit, draft]);
  const latest = useRef(draft);
  latest.current = draft;
  useEffect(() => () => commit(latest.current), [commit]);
  const shared = { value: draft, placeholder, className: quiet ? "storyboard-quiet" : undefined, "aria-label": quiet ? label : undefined, title: quiet ? label : undefined, onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setDraft(event.target.value), onBlur: () => commit(draft) };
  const field = rows ? <textarea rows={rows} {...shared} /> : <input type={type} min={type === "number" ? 0 : undefined} step={type === "number" ? "any" : undefined} {...shared} />;
  return quiet ? field : <label>{label}{field}</label>;
}

export function languageName(code: string): string {
  try { return new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? code; } catch { return code; }
}

/** A line's words, one row for each subtitle: a new row is where a long subtitle changes. */
export function SubtitleField({ label, text, placeholder, onSave }: { label: string; text: string; placeholder?: string; onSave(text: string): void }) {
  return <DraftField quiet rows={1} label={label} placeholder={placeholder} value={subtitlePieces(text).join("\n")} onSave={(value) => onSave(value.split("\n").map((piece) => piece.trim()).filter(Boolean).join(" | "))} />;
}

export function useMenu() {
  const [open, setOpen] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!holder.current?.contains(event.target as Node)) setOpen(false); };
    window.addEventListener("pointerdown", outside);
    return () => window.removeEventListener("pointerdown", outside);
  }, [open]);
  return { open, setOpen, holder };
}
