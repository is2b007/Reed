import { describe, expect, it } from "vitest";
import { dropPlacement, faceMoments, facesAt, filmPosition, filmStep, filmTimeline, hasChoices, lineAt, lineMatches, linesSeconds, missingSeconds, plainText, shortTitle, shownSlot, speakingSeconds, subtitleAt, subtitlePieces, talkOrder, writtenLine } from "./storyboard-logic.js";

const heard = (text: string, seconds?: number, breaks: number[] = []) => ({ text, spokenText: "", voice: seconds === undefined ? null : { seconds, breaks } });

describe("storyboard film", () => {
  const items = [{ kind: "shot" as const, seconds: 10, said: [heard("One. | Two.", 4, [3])] }, { kind: "play" as const, seconds: 240, said: [] }, { kind: "shot" as const, seconds: 2, said: [heard("Three.", 2), heard("Four.", 3)] }, { kind: "shot" as const, seconds: null, said: [] }];
  const cuts = filmTimeline(items, (item) => item.said);

  it("gives every line its own time, and the picture waits when the shot is too short", () => {
    expect(cuts.map((cut) => cut.end - cut.start)).toEqual([10, 3, expect.closeTo(6.4), 3]);
    expect(cuts[0]?.lines.map((line) => [line.start, line.end])).toEqual([[3, 7]]);
    expect(cuts[2]?.lines.map((line) => [line.start, line.end])).toEqual([[13.5, 15.5], [expect.closeTo(15.9), expect.closeTo(18.9)]]);
    expect(missingSeconds({ kind: "shot", seconds: 2 }, items[2]?.said ?? [])).toBe(6);
    expect(missingSeconds({ kind: "shot", seconds: 10 }, items[0]?.said ?? [])).toBeNull();
    expect(missingSeconds({ kind: "play", seconds: 2 }, items[2]?.said ?? [])).toBeNull();
    expect([0, 9.9, 10, 99].map((time) => filmPosition(cuts, time))).toEqual([0, 0, 1, 3]);
    expect(filmPosition([], 0)).toBe(0);
  });

  it("lets a face stay until that person's next one, on a line or in a silent moment", () => {
    const line = (lineId: string, faces: Array<{ characterId: string; face: string; at: number }>) => ({ ...heard(lineId, 2), node: { lineId, faces } });
    const faced = filmTimeline([
      { kind: "shot" as const, seconds: 8, faces: [{ characterId: "maria", face: "sad", at: 6 }], said: [line("one", [{ characterId: "maria", face: "happy", at: 0 }, { characterId: "keeper", face: "worried", at: 1 }])] },
      { kind: "shot" as const, seconds: 4, said: [line("two", [])] },
    ], (item) => item.said);
    const moments = faced.flatMap((cut) => faceMoments(cut));
    expect(moments.map(({ characterId, face, time, lineId }) => [characterId, face, time, lineId])).toEqual([["maria", "happy", 3, "one"], ["keeper", "worried", 4, "one"], ["maria", "sad", 6, null]]);
    const worn = (time: number) => Object.fromEntries([...facesAt(moments, time)].map(([who, moment]) => [who, moment.face]));
    expect([2, 3, 5.9, 11].map(worn)).toEqual([{}, { maria: "happy" }, { maria: "happy", keeper: "worried" }, { maria: "sad", keeper: "worried" }]);
  });

  it("shows a subtitle only while its line is heard, and changes it at the marked second", () => {
    const cut = cuts[0];
    if (!cut) throw new Error("no cut");
    expect(lineAt(cut, 2.9)).toBeNull();
    expect(lineAt(cut, 7)).toBeNull();
    const line = lineAt(cut, 3);
    if (!line) throw new Error("no line");
    expect([3, 5.9, 6, 6.9].map((time) => subtitleAt(line, time))).toEqual(["One.", "One.", "Two.", "Two."]);
  });

  it("estimates a line by the words that are heard until it is recorded", () => {
    expect(speakingSeconds("Ναι.")).toBe(1.2);
    expect(linesSeconds([{ text: "Yes.", spokenText: "The ferry is late again tonight.", voice: null }])).toBeCloseTo(1 + 0.5 + 32 * 0.062);
    expect(linesSeconds([])).toBe(0);
  });

  it("steps from line to line and over pictures without words", () => {
    const stops = [0, 3, 10, 13.5, 15.9, 19.4].map((time) => filmStep(cuts, time, 1));
    expect(stops).toEqual([3, 10, 13.5, expect.closeTo(15.9), expect.closeTo(19.4), 19.4]);
    expect(filmStep(cuts, 16, -1)).toBe(13.5);
    expect(filmStep(cuts, 1, -1)).toBe(0);
  });

  it("drops a card on the nearer side", () => {
    expect(dropPlacement(120, 100, 200)).toBe("before");
    expect(dropPlacement(250, 100, 200)).toBe("after");
  });
});

describe("storyboard pictures", () => {
  it("shows the chosen image, the other one when it is missing, and none when there is none", () => {
    expect(shownSlot({ picturePath: "a.png", drawingPath: "b.png", shownPicture: "drawing" })).toBe("drawing");
    expect(shownSlot({ picturePath: "a.png", drawingPath: null, shownPicture: "drawing" })).toBe("picture");
    expect(shownSlot({ picturePath: null, drawingPath: null, shownPicture: "picture" })).toBeNull();
  });
});

describe("storyboard lines", () => {
  it("breaks a long line into subtitles at the marks and hides the marks elsewhere", () => {
    expect(subtitlePieces("The boat is late. | It always is.")).toEqual(["The boat is late.", "It always is."]);
    expect(plainText("The boat is late. | It always is.")).toBe("The boat is late. It always is.");
  });

  it("finds a line by words from its text, speaker, and conversation in any order", () => {
    const line = { speaker: "Keeper", text: "The lamp | is out.", conversation: "Harbour", node: { lineId: "demo-1" } };
    expect(lineMatches(line, "harbour lamp")).toBe(true);
    expect(lineMatches(line, "")).toBe(true);
    expect(lineMatches(line, "keeper boat")).toBe(false);
  });
});

describe("conversations beside the storyboard", () => {
  const talk = {
    nodes: [{ id: "tea", kind: "choice" }, { id: "start", kind: "start" }, { id: "ask", kind: "line" }, { id: "coffee", kind: "choice" }, { id: "loose", kind: "line" }, { id: "bye", kind: "line" }],
    links: [["start", "ask", 0], ["ask", "coffee", 1], ["ask", "tea", 0], ["tea", "bye", 0], ["coffee", "ask", 0]].map(([originNodeId, destinationNodeId, priority]) => ({ originNodeId: String(originNodeId), destinationNodeId: String(destinationNodeId), priority: Number(priority) })),
  };

  it("reads in the order it is met, also when it runs in a circle", () => {
    expect(talkOrder(talk).map((node) => node.id)).toEqual(["start", "ask", "tea", "bye", "coffee", "loose"]);
    expect(hasChoices(talk)).toBe(true);
    expect(hasChoices({ nodes: talk.nodes, links: [] })).toBe(false);
  });

  it("drops only a folder that every conversation shares", () => {
    expect(shortTitle("Harbour/Arrival", ["Harbour/Arrival", "Harbour/Farewell"])).toBe("Arrival");
    expect(shortTitle("Harbour/Arrival", ["Harbour/Arrival", "Market/Arrival"])).toBe("Harbour/Arrival");
  });

  it("takes the speaker from the start of a written line, but only one who exists", () => {
    const characters: Array<{ id: string; name: string; displayNames: Record<string, string> }> = [{ id: "k", name: "Old Keeper", displayNames: { el: "Φύλακας" } }, { id: "m", name: "Maria", displayNames: {} }];
    expect(writtenLine("keeper: The lamp is out.", characters)).toEqual({ speakerId: "k", text: "The lamp is out." });
    expect(writtenLine("Φύλακας: Ναι: τώρα.", characters)).toEqual({ speakerId: "k", text: "Ναι: τώρα." });
    expect(writtenLine("Listen: the bell.", characters)).toEqual({ speakerId: null, text: "Listen: the bell." });
  });
});
