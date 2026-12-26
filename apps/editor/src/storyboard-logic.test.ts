import { describe, expect, it } from "vitest";
import { dropPlacement, filmPosition, filmTimeline, lineMatches, plainText, shownSlot, subtitleAt, subtitlePieces } from "./storyboard-logic.js";

describe("storyboard film", () => {
  const cuts = filmTimeline([{ kind: "shot" as const, seconds: 8 }, { kind: "play" as const, seconds: 240 }, { kind: "shot" as const, seconds: null }, { kind: "shot" as const, seconds: 2.5 }]);

  it("plays shots at their length and only shows a card for play blocks and shots without one", () => {
    expect(cuts.map((cut) => [cut.start, cut.end])).toEqual([[0, 8], [8, 11], [11, 14], [14, 16.5]]);
    expect([0, 7.9, 8, 14, 16.5, 99].map((time) => filmPosition(cuts, time))).toEqual([0, 0, 1, 3, 3, 3]);
    expect(filmPosition([], 0)).toBe(0);
  });

  it("gives longer lines more of the shot", () => {
    const lines = [{ text: "Ναι." }, { text: "The ferry is late." }];
    expect(subtitleAt(lines, 0, 11)?.text).toBe("Ναι.");
    expect(subtitleAt(lines, 2.1, 11)?.text).toBe("The ferry is late.");
    expect(subtitleAt(lines, 11, 11)?.text).toBe("The ferry is late.");
    expect(subtitleAt([], 1, 11)).toBeNull();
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
