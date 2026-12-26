import { useCallback, useEffect, useRef, useState } from "react";
import type { VoiceRecord } from "@reed/core";

// A newer take keeps its name, so the time it was written tells the two apart.
const voiceCache = new Map<string, Promise<string>>();
export function loadVoice(root: string, voice: VoiceRecord): Promise<string> {
  const key = [root, voice.language, voice.lineId, voice.modifiedAt].join("\u001f");
  const cached = voiceCache.get(key);
  if (cached) return cached;
  const loading = window.reed.getVoice(voice.lineId, voice.language);
  loading.catch(() => voiceCache.delete(key));
  voiceCache.set(key, loading);
  if (voiceCache.size > 40) voiceCache.delete(voiceCache.keys().next().value ?? "");
  return loading;
}

/** Plays one voice at a time; asking for the same one again stops it. */
export function useVoicePlayer(root: string, onError: (error: unknown) => void) {
  const [playing, setPlaying] = useState<string | null>(null);
  const current = useRef<{ lineId: string; audio: HTMLAudioElement | null } | null>(null);
  const stop = useCallback(() => { current.current?.audio?.pause(); current.current = null; setPlaying(null); }, []);
  useEffect(() => stop, [stop]);
  const toggle = useCallback(async (voice: VoiceRecord) => {
    const again = current.current?.lineId === voice.lineId;
    stop();
    if (again) return;
    const entry: { lineId: string; audio: HTMLAudioElement | null } = { lineId: voice.lineId, audio: null };
    current.current = entry;
    setPlaying(voice.lineId);
    try {
      const audio = new Audio(await loadVoice(root, voice));
      if (current.current !== entry) return;
      entry.audio = audio;
      audio.addEventListener("ended", () => { if (current.current === entry) stop(); });
      await audio.play();
    } catch (error) { if (current.current === entry) { stop(); onError(error); } }
  }, [onError, root, stop]);
  return { playing, toggle, stop };
}
