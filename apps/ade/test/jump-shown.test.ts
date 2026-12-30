import { describe, expect, it } from "vitest";

import { type JumpFrame, JumpShowings } from "../src/features/conversation/model/jump-shown";
import type { ViewFrame } from "../src/features/conversation/model/view-moves";
import type { JumpShown } from "../src/ports";

/** A frame of a view at rest at its end, with no input for a while. */
const resting: ViewFrame = {
  atMs: 0,
  clockMs: 0,
  gapMs: 16,
  shift: 0,
  topBefore: 9000,
  top: 9000,
  written: 0,
  endBefore: 9000,
  end: 9000,
  live: true,
  rowsBefore: 0,
  rowsAfter: 0,
  listChange: 0,
  viewChange: 0,
  input: "wheel",
  inputAgoMs: 5000,
  openForMs: 60_000,
};
const gone: JumpFrame = { shown: false, atEnd: true, left: null };
const atEnd: JumpFrame = { shown: true, atEnd: true, left: null };
const away: JumpFrame = { shown: true, atEnd: false, left: null };

type Step = readonly [Partial<ViewFrame>, JumpFrame];

/** The showings that ended in `steps`, and the one that the conversation's close at `closedAt` ends. */
function showingsOf(steps: readonly Step[], closedAt?: number): JumpShown[] {
  const showings = new JumpShowings();
  const ended = steps.map(([frame, jump]) => showings.take({ ...resting, ...frame }, jump));
  if (closedAt !== undefined) ended.push(showings.end(closedAt));
  return ended.filter((shown) => shown !== null);
}

describe('the times "Jump to latest" showed', () => {
  it("records none while the button is not drawn", () => {
    expect(
      showingsOf(
        [
          [{}, gone],
          [{ atMs: 16 }, gone],
        ],
        100,
      ),
    ).toEqual([]);
  });

  it("tells a row that brought the button up at the end, and how long it stayed there", () => {
    const row = { rowsAfter: 1, listChange: 66, end: 9066, clockMs: 1_798_000_000_000 };
    const shown = showingsOf([
      [{ atMs: 1000 }, gone],
      [{ atMs: 1016, ...row }, away],
      [{ atMs: 1032, live: false, top: 9066, end: 9066, written: 66 }, atEnd],
      [{ atMs: 1232, top: 9066, end: 9066 }, gone],
    ]);
    expect(shown).toEqual([
      {
        atMs: 1_798_000_000_000,
        shownMs: 216,
        atEndMs: 200,
        closed: false,
        live: true,
        up: false,
        turnedUp: false,
        turnedDown: false,
        written: 0,
        read: 0,
        fromEnd: 66,
        farthest: 66,
        fromEndAfter: 0,
        rowsAfter: 1,
        listChange: 66,
        viewChange: 0,
        input: "wheel",
        inputAgoMs: 5000,
        openForMs: 60_000,
      },
    ]);
  });

  it("tells a reader who left the end by how far they had scrolled up", () => {
    const [shown] = showingsOf([
      [{ atMs: 0, topBefore: 9000, top: 8970 }, gone],
      [
        { atMs: 16, topBefore: 8970, top: 8900, live: false },
        { ...away, left: { up: true, turnedUp: true, turnedDown: false } },
      ],
      [{ atMs: 516, topBefore: 8900, top: 8000, live: false }, away],
      [{ atMs: 1016, topBefore: 8000, top: 9000, live: false }, gone],
    ]);
    expect(shown).toMatchObject({
      live: true,
      up: true,
      turnedUp: true,
      read: -100,
      fromEnd: 100,
      farthest: 1000,
      fromEndAfter: 0,
      atEndMs: 0,
    });
  });

  it("tells nothing of what came more than 250 ms before the button", () => {
    const [shown] = showingsOf([
      [{ atMs: 0, rowsAfter: 3, listChange: 200 }, gone],
      [{ atMs: 251, live: false, top: 8000, topBefore: 8000 }, away],
      [{ atMs: 300, live: false }, gone],
    ]);
    expect(shown).toMatchObject({ live: true, rowsAfter: 0, listChange: 0 });
  });

  it("tells a place from before the list's write, told late, from a reader who went as far", () => {
    const row = { rowsAfter: 1, listChange: 66, end: 9066 };
    const [late] = showingsOf([
      [{}, gone],
      [
        { atMs: 16, ...row, written: 66, inputAgoMs: 8 },
        { ...away, left: { up: false, turnedUp: false, turnedDown: false } },
      ],
      [{ atMs: 200, top: 9066, end: 9066 }, gone],
    ]);
    const [reader] = showingsOf([
      [{}, gone],
      [
        { atMs: 16, top: 8934 },
        { ...away, left: { up: true, turnedUp: true, turnedDown: false } },
      ],
      [{ atMs: 200 }, gone],
    ]);
    expect(late).toMatchObject({ live: true, up: false, turnedUp: false, written: 66, read: -66 });
    expect(reader).toMatchObject({ live: true, up: true, turnedUp: true, written: 0, read: -66 });
  });

  it("tells a view that the list held at its end a few pixels above it as one at the end", () => {
    const raised = { topBefore: 8993, top: 8993, live: false };
    const [shown] = showingsOf([
      [raised, { ...gone, atEnd: false }],
      [
        { atMs: 16, ...raised, rowsAfter: 1, listChange: 66, end: 9066 },
        { ...away, left: { up: false, turnedUp: false, turnedDown: false } },
      ],
      [{ atMs: 200, top: 9066, end: 9066 }, gone],
    ]);
    expect(shown).toMatchObject({ live: true, up: false, read: 0, fromEnd: 73 });
  });

  it("tells a conversation that showed the button from its first frame as one away from the end", () => {
    const [shown] = showingsOf([
      [{ top: 8000 }, away],
      [{ atMs: 300 }, gone],
    ]);
    expect(shown).toMatchObject({ live: false });
  });

  it("counts the time between two reads for the place the first left the view at", () => {
    const [shown] = showingsOf([
      [{ atMs: 0 }, atEnd],
      [{ atMs: 5000, gapMs: 16, top: 8000 }, away],
      [{ atMs: 7000, gapMs: 16 }, gone],
    ]);
    expect(shown).toMatchObject({ shownMs: 7000, atEndMs: 5000 });
  });

  it("records a button still shown when the conversation closes, and each showing once", () => {
    const steps: Step[] = [
      [{ atMs: 0 }, atEnd],
      [{ atMs: 100 }, gone],
      [{ atMs: 400 }, atEnd],
    ];
    expect(showingsOf(steps, 900)).toMatchObject([
      { shownMs: 100, closed: false },
      { shownMs: 500, atEndMs: 500, closed: true },
    ]);
  });
});
