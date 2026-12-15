// A reader moving through the long conversation in the real window, step by step, and where the
// row they hold stands after each painted frame (ADE motion, "Following the stream"; pli_8ba71878,
// pli_39f42f88). A row the reader holds moves by exactly what they scrolled; a row that moves by
// anything else is the view jumping under the reader. The scenes that read this way are
// `earlier.ts` and `streaming-below.ts`.

import { motion } from "@lervo/design-tokens";

import { nextPaint, rounded } from "./page";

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

/** What stands between a row and the list's end, and the room the list keeps for rows not mounted there. */
function belowOf(log: HTMLElement, row: Element): { below: number; own: number; room: number } {
  const list = log.firstElementChild;
  const box = row.getBoundingClientRect();
  return {
    below: (list?.getBoundingClientRect().bottom ?? 0) - box.bottom,
    own: box.height,
    room: list === null ? 0 : Number.parseFloat(getComputedStyle(list).paddingBlockEnd),
  };
}

/** How each part below a held row changed over a step, read as `name before>after`. */
function changed(was: ReturnType<typeof belowOf>, now: ReturnType<typeof belowOf>): string {
  return (["below", "own", "room"] as const)
    .map((name) => `${name} ${String(rounded(was[name]))}>${String(rounded(now[name]))}`)
    .join(", ");
}

/**
 * How far past the conversation's end the list is drawn, read from its rendered `translate`: a room
 * below zero draws the list past the end (`roomLayout`), and the scroller's range then reaches above
 * zero. Read from the rendered style, so the report shows the path the real window took.
 */
function pastEndOf(log: HTMLElement): number {
  const list = log.firstElementChild;
  if (list === null) return 0;
  const [, y] = getComputedStyle(list).translate.split(" ");
  return y === undefined ? 0 : Number.parseFloat(y);
}

/** Where a row stands in the window. */
const topOf = (row: Element) => row.getBoundingClientRect().top;

/** Where each row the list rendered stands in the window. */
function rowTops(log: HTMLElement): Map<Element, number> {
  return new Map([...log.querySelectorAll("[data-index]")].map((row) => [row, topOf(row)]));
}

/** How tall each row the list rendered stands. */
function rowHeights(log: HTMLElement): Map<Element, number> {
  return new Map(
    [...log.querySelectorAll("[data-index]")].map((row) => [
      row,
      row.getBoundingClientRect().height,
    ]),
  );
}

/**
 * The rows that kept their element over a step but changed height, read as `index before>after`:
 * a row that grew or shrank after it was placed moves every row laid out after it.
 */
function rowResizes(was: Map<Element, number>, log: HTMLElement): string {
  const resized: string[] = [];
  for (const [row, height] of rowHeights(log)) {
    const before = was.get(row);
    if (before === undefined || Math.abs(height - before) < STILL_PX) continue;
    const index = row.getAttribute("data-index") ?? "";
    resized.push(`${index} ${String(rounded(before))}>${String(rounded(height))}`);
  }
  return resized.length === 0 ? "none" : resized.join(" ");
}

/**
 * How the rows rendered before and after a step moved, as runs of neighbouring rows that moved
 * alike, read as `first..last move` by their index after the step: a view that moved whole has
 * one run, and a change between two rows splits them. A row keeps its element while the list's
 * indexes, counted from its end, shift as later items come and go.
 */
/**
 * Where the scroller and its list stand in the window. A held row that strays with no write and no
 * row resized moved with one of these: the scroller when something beside it in the pane changed
 * size, the list when the scroll did not carry it by what was taken.
 */
function boxTops(log: HTMLElement): { log: number; list: number } {
  return {
    log: log.getBoundingClientRect().top,
    list: log.firstElementChild?.getBoundingClientRect().top ?? Number.NaN,
  };
}

function boxMoves(was: { log: number; list: number }, log: HTMLElement): string {
  const now = boxTops(log);
  return `log ${String(rounded(now.log - was.log))} list ${String(rounded(now.list - was.list))}`;
}

function rowMoves(was: Map<Element, number>, log: HTMLElement): string {
  const runs: { first: string; last: string; move: number }[] = [];
  for (const [row, top] of rowTops(log)) {
    const before = was.get(row);
    if (before === undefined) continue;
    const index = row.getAttribute("data-index") ?? "";
    const move = rounded(top - before);
    const run = runs.at(-1);
    if (run?.move === move) run.last = index;
    else runs.push({ first: index, last: index, move });
  }
  return runs.map((run) => `${run.first}..${run.last} ${String(run.move)}`).join(" ");
}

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

/**
 * The scroll writes the list makes itself. The reading's own steps stand for the reader's input
 * and go through `own`, so they are not counted. In the real window each counted write races the
 * platform's own scrolling, which may have moved the list on since the page last heard.
 *
 * `moving` counts the writes that came while the reader's scroll still moved: within the rest time
 * of their last step, as the view itself hears their rest (`hearList`). A read's total counted the
 * writes at the reader's rests as well, so it could not show whether the list wrote over their
 * hand (r23 in the team room, 77 writes, 2026-12-15; pli_570049f8). `named` keeps the first of
 * them: how long after the step, and how far the write moved the scroll.
 */
export interface Writes {
  own: (write: () => void) => void;
  count: () => number;
  moving: () => number;
  named: () => readonly string[];
  stop: () => void;
}

/** The most writes over the reader's scroll a run names. */
const NAMED_WRITES = 12;

const WRITE_METHODS = ["scrollBy", "scrollTo"] as const;

/** Counts the scroll writes made to `log` until `stop`. */
export function countWrites(log: HTMLElement): Writes {
  let count = 0;
  let moving = 0;
  const named: string[] = [];
  let ours = false;
  let stepAt = Number.NEGATIVE_INFINITY;
  const position = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
  const read = () => position?.get?.call(log) as number;
  const counted = (from: number) => {
    count += 1;
    const since = performance.now() - stepAt;
    if (since >= motion.scrollRestMs) return;
    moving += 1;
    if (named.length < NAMED_WRITES)
      named.push(
        `${String(rounded(since))} ms after a step, by ${String(rounded(read() - from))} px`,
      );
  };
  Object.defineProperty(log, "scrollTop", {
    configurable: true,
    get: read,
    set: (value: number) => {
      const from = read();
      position?.set?.call(log, value);
      if (!ours) counted(from);
    },
  });
  for (const name of WRITE_METHODS) {
    const write = Element.prototype[name];
    Object.defineProperty(log, name, {
      configurable: true,
      value: (...values: unknown[]) => {
        const from = read();
        Reflect.apply(write, log, values);
        counted(from);
      },
    });
  }
  return {
    own: (write) => {
      ours = true;
      try {
        write();
      } finally {
        ours = false;
        stepAt = performance.now();
      }
    },
    count: () => count,
    moving: () => moving,
    named: () => named,
    stop: () => {
      for (const name of ["scrollTop", ...WRITE_METHODS]) Reflect.deleteProperty(log, name);
    },
  };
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
 * Takes `steps` steps through `pattern`, over and over, each by its px, up for a negative one, and
 * reads where the held row stands in each painted frame. A step of 0 is a frame the reader rests
 * in. A step moves the list the way the input does, after the event that says it came: without
 * it the view reads every step as its own and keeps following the end, which reads as the
 * reader's rows snapping back. The read up stops at the conversation's start, and the read down
 * near the live end. A step whose held row moved by anything but the scroll the browser took for
 * it is a stray.
 */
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
    const was = held === null ? null : belowOf(log, held);
    const tops = rowTops(log);
    const heights = rowHeights(log);
    const boxes = boxTops(log);
    const writesAt = writes.count();
    if (step !== 0) {
      const room = step < 0 ? fromStart(log) : -log.scrollTop - NEAR_END_PX;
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
            (was === null
              ? ""
              : ` (${changed(was, belowOf(log, held))}, height ${String(height)}>${String(log.scrollHeight)},` +
                ` held ${held.getAttribute("data-index") ?? ""}, rows ${rowMoves(tops, log)},` +
                ` resized ${rowResizes(heights, log)}, boxes ${boxMoves(boxes, log)},` +
                ` writes ${String(writes.count() - writesAt)})`),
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
