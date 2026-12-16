// A reader moving through the long conversation in the real window, step by step, and where the
// row they hold stands after each painted frame (ADE motion, "Following the stream"; pli_8ba71878,
// pli_39f42f88). A row the reader holds moves by exactly what they scrolled; a row that moves by
// anything else is the view jumping under the reader. The scenes that read this way are
// `earlier.ts` and `streaming-below.ts`.

import { nextPaint, rounded } from "./page";
import { sceneOf, strayCause } from "./stray-cause";
import type { Writes } from "./writes";

/** How far a row may stray in a step and still read as standing still: subpixel rounding. */
const STILL_PX = 1;
/** How near the live end a read down stops, before the view follows the end again. */
const NEAR_END_PX = 600;
/**
 * How WebKit pages a scroller: by its visible height less this overlap, kept in view across the
 * page, but never by less than this share of the height.
 */
const PAGE_OVERLAP_PX = 40;
const PAGE_SHARE_MIN = 0.8;
/** An alert the window shows where something failed, the conversation's open failure among them. */
export const ALERT = '[role="alert"]';

/**
 * How far past the conversation's end the list is drawn, read from its rendered `translate`: a room
 * below zero draws the list past the end (`roomLayout`), and the scroller's range then reaches above
 * zero. Read from the rendered style, so the report shows the path the real window took.
 */
export function pastEndOf(log: HTMLElement): number {
  const list = log.firstElementChild;
  if (list === null) return 0;
  const [, y] = getComputedStyle(list).translate.split(" ");
  return y === undefined ? 0 : Number.parseFloat(y);
}

/** Where a row stands in the window. */
const topOf = (row: Element) => row.getBoundingClientRect().top;

/** The row nearest the middle of the view, which the reader holds while it stays in view. */
function middleRow(log: HTMLElement): Element | null {
  const view = log.getBoundingClientRect();
  const middle = (view.top + view.bottom) / 2;
  let nearest: Element | null = null;
  for (const row of log.querySelectorAll("[data-index]")) {
    const box = row.getBoundingClientRect();
    if (box.bottom < view.top || box.top > view.bottom) continue;
    if (nearest === null || Math.abs(box.top - middle) < Math.abs(topOf(nearest) - middle))
      nearest = row;
  }
  return nearest;
}

/** Whether a row's top at `top` stands in the view, above the view's last line. */
function within(log: HTMLElement, top: number): boolean {
  const view = log.getBoundingClientRect();
  return top >= view.top && top <= view.bottom - 40;
}

/**
 * How far the log stands below its start. The log lays out from its end, whose scroll position is
 * zero, and scrolls up to negative positions.
 */
export function fromStart(log: HTMLElement): number {
  return log.scrollTop + log.scrollHeight - log.clientHeight;
}

/**
 * How far the log stands above its end: the end is at zero, or past it by as far as the list is
 * drawn past it (`pastEndOf`). Counted from zero, a read down stopped short of the end by that
 * much and never reached the rows drawn there (Bora on #1690).
 */
export function fromEndOf(log: HTMLElement): number {
  return pastEndOf(log) - log.scrollTop;
}

/** How far one press of Page Up or Page Down scrolls the log. */
export function pageOf(log: HTMLElement): number {
  return Math.max(log.clientHeight * PAGE_SHARE_MIN, log.clientHeight - PAGE_OVERLAP_PX);
}

/**
 * The painted frame. A row measured anew is kept in place after layout, before the paint, so a
 * read in the frame's callbacks could see a space that grew before the view kept the reader's row.
 */
async function paintedFrame(): Promise<number> {
  const at = await nextPaint();
  await new Promise((resolve) => setTimeout(resolve));
  return at;
}

/** The frames a drag holds the scroll bar at the window's edge, waiting for a page, before it ends. */
const DRAG_HOLD_FRAMES = 120;

/**
 * How a step reaches the log: a turn of the wheel, a press of Page Up or Page Down, or a move of
 * the scroll bar the reader holds, which the browser reports with no event but the scroll.
 */
export type Input = "wheel" | "page key" | "drag";

function inputEvent(input: Exclude<Input, "drag">, scrolled: number): Event {
  return input === "wheel"
    ? new WheelEvent("wheel", { deltaY: scrolled, bubbles: true })
    : new KeyboardEvent("keydown", { key: scrolled < 0 ? "PageUp" : "PageDown", bubbles: true });
}

/**
 * What one read of the log found: its steps, the pages that landed, the strays, and the writes.
 * `maxPx` is the farthest a held row strayed, and `letGo` counts the strays whose row the list
 * removed, whose distance is unknown.
 */
export interface Read {
  steps: number;
  landings: number;
  /**
   * The steps whose held row stood in view and was read, a let-go row included. A step that carried
   * the row out of view checks nothing, so `strays` covers these steps alone.
   */
  readSteps: number;
  strays: number;
  maxPx: number;
  letGo: number;
  writes: number;
  /** The writes that came while the reader's scroll still moved (`Writes.moving`). */
  movingWrites: number;
  /** The writes over the reader's scroll this read named (`Writes.named`). */
  movingNamed: readonly string[];
  frames: number[];
  named: string[];
  /** The farthest the list was drawn past the end, and in how many steps it was. */
  pastEndMaxPx: number;
  pastEndSteps: number;
  /** The farthest the scroller stood above zero, which only a list drawn past the end allows. */
  pastZeroMaxPx: number;
  /** The step at which an alert first showed in the window, or null when none did. */
  alertStep: number | null;
  /**
   * Each step's stray in px, the held row's move beyond the scroll the browser took (0 when it
   * held, NaN when the list removed it, null when it was out of view and unread), and the list's
   * own scroll writes in that step.
   */
  stepOffsets: (number | null)[];
  stepWrites: number[];
}

/**
 * The strays of `reads` together, or "unknown" when one of them took steps and read none: a read
 * whose held row never stood in view checked nothing, so its count is not 0. The d1 drag reported
 * 0 strays while reading none of its 600 steps down (2026-12-15; pli_2d58d28f).
 */
export function strayCount(...reads: readonly Read[]): number | "unknown" {
  return reads.some((found) => found.steps > 0 && found.readSteps === 0)
    ? "unknown"
    : reads.reduce((sum, found) => sum + found.strays, 0);
}

/**
 * Takes `steps` steps through `pattern`, over and over, each by its px, up for a negative one, and
 * reads where the held row stands in each painted frame. A step of 0 is a frame the reader rests
 * in. A step moves the list the way the input does, after the event that says it came: without
 * it the view reads every step as its own and keeps following the end, which reads as the
 * reader's rows snapping back. The read up stops at the conversation's start, and the read down
 * near the live end. A step whose held row moved by anything but the scroll the browser took for
 * it is a stray.
 */
export async function read(
  log: HTMLElement,
  writes: Writes,
  label: string,
  pattern: readonly number[],
  steps: number,
  input: Input = "wheel",
): Promise<Read> {
  const found: Read = {
    steps: 0,
    landings: 0,
    readSteps: 0,
    strays: 0,
    maxPx: 0,
    letGo: 0,
    writes: 0,
    movingWrites: 0,
    movingNamed: [],
    frames: [],
    named: [],
    pastEndMaxPx: 0,
    pastEndSteps: 0,
    pastZeroMaxPx: 0,
    alertStep: null,
    stepOffsets: [],
    stepWrites: [],
  };
  const writesBefore = writes.count();
  const movingBefore = writes.moving();
  const namedBefore = writes.named().length;
  let held = middleRow(log);
  let top = held === null ? null : topOf(held);
  let height = log.scrollHeight;
  // The read begins with its first step, so each read's writes are the list's under that read's
  // steps alone. A frame awaited before that step is one the reader still rests in, and a streamed
  // line kept there with one write at their rest counted as written while they scrolled: the write
  // read the resting scroll, -1920 px, before the step's 4 px (slow up, 2 of 4 light runs in the
  // real window, 2026-12-15; pli_39f42f88). The first frame is timed from the read's start, which
  // follows the last painted frame of the read before it.
  let previous = performance.now();
  // A drag holds the scroll bar from its first step to its last: one press, then scrolls alone.
  let heldAtEdge = 0;
  if (input === "drag") log.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  for (; found.steps < steps; found.steps += 1) {
    const step = pattern[found.steps % pattern.length] ?? 0;
    const before = log.scrollTop;
    const scene = sceneOf(log, held);
    const writesAt = writes.count();
    if (step !== 0) {
      const room = step < 0 ? fromStart(log) : fromEndOf(log) - NEAR_END_PX;
      // A drag outruns the pages: the reader holds the scroll bar at the window's edge while the
      // next page lands, and lets go once none has come for a while.
      if (room <= 0 && (input !== "drag" || ++heldAtEdge >= DRAG_HOLD_FRAMES)) break;
      if (room > 0) {
        heldAtEdge = 0;
        const scrolled = Math.sign(step) * Math.min(Math.abs(step), room);
        if (input !== "drag") log.dispatchEvent(inputEvent(input, scrolled));
        writes.own(() => (log.scrollTop += scrolled));
      }
    }
    // What the input took, read before any scroll listener runs: at the start the browser may
    // clamp a step short of the room the layout reports, and the row then holds still rightly.
    const taken = log.scrollTop - before;
    const at = await paintedFrame();
    found.frames.push(at - previous);
    previous = at;
    const pastEnd = pastEndOf(log);
    if (pastEnd > 0) found.pastEndSteps += 1;
    found.pastEndMaxPx = Math.max(found.pastEndMaxPx, pastEnd);
    found.pastZeroMaxPx = Math.max(found.pastZeroMaxPx, log.scrollTop);
    if (found.alertStep === null && document.querySelector(ALERT) !== null)
      found.alertStep = found.steps;
    const landed = log.scrollHeight !== height;
    if (landed) found.landings += 1;
    // A held row the list let go, or one that left the view by more than the scroll, is a stray
    // too: read only while it stays in view, a jump that carried it out passed unseen.
    let offset: number | null = null;
    if (held !== null && top !== null && within(log, top - taken)) {
      const moved = held.isConnected ? topOf(held) - top : Number.NaN;
      offset = moved + taken;
      found.readSteps += 1;
      if (!(Math.abs(moved + taken) < STILL_PX)) {
        found.strays += 1;
        if (Number.isNaN(moved)) found.letGo += 1;
        else found.maxPx = Math.max(found.maxPx, Math.abs(moved + taken));
        found.named.push(
          `${label} step ${String(found.steps)} moved ${String(rounded(moved))} px, scrolled ` +
            `${String(rounded(taken))} px, then ${String(rounded(log.scrollTop - before - taken))} px` +
            strayCause(scene, log, held, writes.count() - writesAt),
        );
      }
    }
    found.stepOffsets.push(offset === null || Number.isNaN(offset) ? offset : rounded(offset));
    found.stepWrites.push(writes.count() - writesAt);
    if (held === null || !held.isConnected || !within(log, topOf(held))) held = middleRow(log);
    height = log.scrollHeight;
    top = held === null ? null : topOf(held);
  }
  if (input === "drag") globalThis.dispatchEvent(new PointerEvent("pointerup"));
  found.writes = writes.count() - writesBefore;
  found.movingWrites = writes.moving() - movingBefore;
  found.movingNamed = writes.named().slice(namedBefore);
  return found;
}
