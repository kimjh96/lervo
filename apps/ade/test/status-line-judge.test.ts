import { describe, expect, it } from "vitest";

// @ts-expect-error The status line judge is a plain build script without type declarations.
import { hollows, judge, wholeAt } from "../scripts/status-line-judge.mjs";

type Text = { text: string; opacity: number; left: number; clause: string | null };
type Frame = { t: number; texts: Text[]; places?: string[] };

/** Frames 16 ms apart, each a list of `[text, opacity, clause]`. */
const framesOf = (...shown: [string, number, string | null][][]): Frame[] =>
  shown.map((texts, at) => ({
    t: at * 16,
    texts: texts.map(([text, opacity, clause]): Text => ({ text, opacity, left: 0, clause })),
  }));

describe("the status line judge's hollow frames", () => {
  it("finds a clause whose words go before the new ones show, while another clause stays", () => {
    const frames = framesOf(
      [
        ["Thinking", 1, "Yuna"],
        [",", 1, "Yuna"],
        ["Read", 1, "Haru"],
        ["Y", 1, null],
      ],
      [
        ["Thinking", 0.01, "Yuna"],
        [",", 1, "Yuna"],
        ["Read", 1, "Haru"],
        ["Y", 1, null],
      ],
      [
        ["Waiting", 0.02, "Yuna"],
        [",", 1, "Yuna"],
        ["Read", 1, "Haru"],
        ["Y", 1, null],
      ],
      [
        ["Waiting", 1, "Yuna"],
        [",", 1, "Yuna"],
        ["Read", 1, "Haru"],
        ["Y", 1, null],
      ],
    );
    expect(hollows(frames)).toEqual([16, 32]);
  });

  it("finds a place that stays open while its old words went and its new have not come", () => {
    const frames = framesOf(
      [
        ["Read", 1, "Yuna"],
        ["Thinking", 1, "Haru"],
      ],
      [
        ["Read", 0.3, "Yuna"],
        ["Thinking", 1, "Haru"],
      ],
      [["Thinking", 1, "Haru"]],
      [
        ["Write", 1, "Yuna"],
        ["Thinking", 1, "Haru"],
      ],
    ).map((frame) => ({ ...frame, places: ["Yuna", "Haru"] }));
    expect(hollows(frames)).toEqual([32]);
    // Closed between, the place stood nowhere: the clause left and came back.
    const closed = frames.map((frame) => (frame.t === 32 ? { ...frame, places: ["Haru"] } : frame));
    expect(hollows(closed)).toEqual([]);
  });

  it("finds the sentence empty while the marks beside it stay", () => {
    const frames = framesOf(
      [
        ["Thinking", 1, "work"],
        ["Y", 1, null],
      ],
      [["Y", 1, null]],
      [
        ["Waiting", 1, "work"],
        ["Y", 1, null],
      ],
    );
    expect(hollows(frames)).toEqual([16]);
  });

  it("finds no gap where words cross, where newer words fill one, or where a clause leaves", () => {
    const crossing = framesOf(
      [["Thinking", 1, "work"]],
      [
        ["Thinking", 0.5, "work"],
        ["Waiting", 0.5, "work"],
      ],
      [["Waiting", 1, "work"]],
    );
    const filled = framesOf(
      [["Thinking", 1, "work"]],
      [["Read", 0.6, "work"]],
      [["Waiting", 1, "work"]],
    );
    const leaving = framesOf(
      [
        ["Thinking", 1, "Yuna"],
        ["Read", 1, "Haru"],
      ],
      [
        ["Thinking", 0.01, "Yuna"],
        ["Read", 1, "Haru"],
      ],
      [["Read", 1, "Haru"]],
    );
    // The clause leaves, another stands alone, and the first comes back with new words.
    const returning = framesOf(
      [["Thinking", 1, "work"]],
      [
        ["Thinking", 0.5, "work"],
        ["Needs you", 0.5, "needs"],
      ],
      [["Needs you", 1, "needs"]],
      [
        ["Needs you", 0.5, "needs"],
        ["Thinking", 0.5, "work"],
      ],
      [["Thinking", 1, "work"]],
    );
    expect([hollows(crossing), hollows(filled), hollows(leaving), hollows(returning)]).toEqual([
      [],
      [],
      [],
      [],
    ]);
  });
});

describe("the status line judge's jumps", () => {
  /** Frames 16 ms apart, each a list of `[text, opacity, left]`. */
  const moving = (...shown: [string, number, number][][]) =>
    shown.map((texts, at) => ({
      t: at * 16,
      ink: 1,
      overlap: 0,
      stalled: [],
      held: [],
      dot: { left: 0, top: 0, own: 1, seen: 1, color: "rgb(0, 0, 0)" },
      texts: texts.map(([text, opacity, left]) => ({ text, opacity, left, clause: "work" })),
    }));

  it("counts how far words moved while faint, since words fade in while their place moves", () => {
    const easing = moving([["Read", 0.3, 0]], [["Read", 0.6, 10]], [["Read", 0.9, 30]]);
    expect(judge(easing).jump).toEqual([]);
  });

  it("finds words whose place moves at once, after standing or where nothing showed", () => {
    const cut = moving([["Read", 1, 0]], [["Read", 1, 0]], [["Read", 1, 30]]);
    const fromNowhere = moving([], [["Read", 1, 0]], [["Read", 1, 30]]);
    expect([judge(cut).jump, judge(fromNowhere).jump]).toEqual([["Read@32"], ["Read@32"]]);
  });
});

describe("the status line judge's whole words", () => {
  it("finds the frames in which a text shows at 0.9 or more", () => {
    const frames = framesOf(
      [["Read is running", 0.2, "work"]],
      [["Read is running", 0.9, "work"]],
      [["Read is running", 0.95, "work"]],
    );
    expect([wholeAt(frames, "Read is running"), wholeAt(frames, "Thinking")]).toEqual([
      [16, 32],
      [],
    ]);
  });
});
