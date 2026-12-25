/** The little a pace calculation needs to know about a storyboard item. */
export interface StoryboardPaceItem {
  id: string;
  kind: "shot" | "play";
  part: string;
  title: string;
  seconds: number | null;
}

export interface StoryboardPaceSegment {
  kind: "shot" | "play";
  part: string;
  title: string;
  itemIds: string[];
  seconds: number;
  /** True when at least one item has no length of its own, for example a shot that runs under a play block. */
  incomplete: boolean;
}

export interface StoryboardPace {
  watchSeconds: number;
  playSeconds: number;
  segments: StoryboardPaceSegment[];
  /** The longest run of shots with no play block between them. */
  longestWatch: { seconds: number; firstSegment: number; lastSegment: number } | null;
}

/** Items must arrive in storyboard order. Neighbouring shots of one part become one segment; every play block stands alone. */
export function storyboardPace(items: readonly StoryboardPaceItem[]): StoryboardPace {
  const segments: StoryboardPaceSegment[] = [];
  let watchSeconds = 0;
  let playSeconds = 0;
  for (const item of items) {
    const seconds = item.seconds ?? 0;
    if (item.kind === "play") playSeconds += seconds;
    else watchSeconds += seconds;
    const previous = segments.at(-1);
    if (item.kind === "shot" && previous?.kind === "shot" && previous.part === item.part) {
      previous.itemIds.push(item.id);
      previous.seconds += seconds;
      previous.incomplete ||= item.seconds === null;
      continue;
    }
    segments.push({ kind: item.kind, part: item.part, title: item.kind === "play" ? item.title : item.part, itemIds: [item.id], seconds, incomplete: item.seconds === null });
  }
  let longestWatch: StoryboardPace["longestWatch"] = null;
  let first = -1;
  let running = 0;
  segments.forEach((segment, index) => {
    if (segment.kind === "play") { first = -1; running = 0; return; }
    if (first < 0) first = index;
    running += segment.seconds;
    if (running > (longestWatch?.seconds ?? 0)) longestWatch = { seconds: running, firstSegment: first, lastSegment: index };
  });
  return { watchSeconds, playSeconds, segments, longestWatch };
}

export function formatStoryboardSeconds(seconds: number): string {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
