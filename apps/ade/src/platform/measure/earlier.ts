// A reader scrolling up through the long conversation's earlier pages in the real window and back
// down through its later ones, with a slow wheel and a quick one (ADE motion, "Following the
// stream"; pli_8ba71878, pli_39f42f88). The headless check (`scripts/layout-earlier.mjs`) turns
// the wheel over a scripted page source; this scenario reads the same in the release shell's own
// webview, while the scripted core's 100,000-item conversation lands its earlier pages above the
// reader and the later pages the window let go below them. A row the reader holds moves by exactly
// what they scrolled; a row that moves by anything else is the view jumping under the reader.

import { LOG, nextPaint, openWorkspace, quantile, type Report, rounded, waitFor } from "./page";

/** The scripted core's workspace over its 100,000 seeded items. */
const HISTORY = "Design the desktop app";
/** Past the view's crossing from the start screen and the list's placing at its end. */
const SETTLE_MS = 1_000;
/** How far one step of a quick wheel scrolls. */
const STEP_PX = 60;
/** How far one step of a slow wheel scrolls, a trackpad drawn gently. */
const SLOW_STEP_PX = 4;
/** The steps of a slow wheel, at each end of the quick read up and back down. */
const SLOW_STEPS = 300;
/** How far a row may stray in a step and still read as standing still: subpixel rounding. */
const STILL_PX = 1;
/**
 * The quick steps each way: far enough up that the window lets go of later pages, so the read back
 * down has them land below the reader, and within the harness's report wait.
 */
const STEPS = 3_000;
/** How near the live end a read down stops, before the view follows the end again. */
const NEAR_END_PX = 600;
/** The strays a report names one by one, an even share from each read; the count covers them all. */
const NAMED_STRAYS = 12;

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

/** Where a row stands in the window. */
const topOf = (row: Element) => row.getBoundingClientRect().top;

/** Where each row the list rendered stands in the window. */
function rowTops(log: HTMLElement): Map<Element, number> {
  return new Map([...log.querySelectorAll("[data-index]")].map((row) => [row, topOf(row)]));
}

/**
 * How the rows rendered before and after a step moved, as runs of neighbouring rows that moved
 * alike, read as `first..last move` by their index after the step: a view that moved whole has
 * one run, and a change between two rows splits them. A row keeps its element while the list's
 * indexes, counted from its end, shift as later items come and go.
 */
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
function fromStart(log: HTMLElement): number {
  return log.scrollTop + log.scrollHeight - log.clientHeight;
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

/** What one read of the log found: its steps, the pages that landed, and the strays. */
interface Read {
  steps: number;
  landings: number;
  strays: number;
  frames: number[];
  named: string[];
}

/**
 * Turns the wheel `steps` times by `step` px, up for a negative step, and reads where the held row
 * stands in each painted frame. A step moves the list the way a wheel does, after the wheel event
 * that says it turned: without it the view reads every step as its own and keeps following the
 * end, which reads as the reader's rows snapping back. The read up stops at the conversation's
 * start, and the read down near the live end. A step whose held row moved by anything but the
 * scroll the browser took for it is a stray.
 */
async function read(log: HTMLElement, label: string, step: number, steps: number): Promise<Read> {
  const found: Read = { steps: 0, landings: 0, strays: 0, frames: [], named: [] };
  let held = middleRow(log);
  let top = held === null ? null : topOf(held);
  let height = log.scrollHeight;
  let previous = await paintedFrame();
  for (; found.steps < steps; found.steps += 1) {
    const room = step < 0 ? fromStart(log) : -log.scrollTop - NEAR_END_PX;
    if (room <= 0) break;
    const scrolled = Math.sign(step) * Math.min(Math.abs(step), room);
    const before = log.scrollTop;
    const was = held === null ? null : belowOf(log, held);
    const tops = rowTops(log);
    log.dispatchEvent(new WheelEvent("wheel", { deltaY: scrolled, bubbles: true }));
    log.scrollTop += scrolled;
    // What the wheel took, read before any scroll listener runs: at the start the browser may
    // clamp a step short of the room the layout reports, and the row then holds still rightly.
    const taken = log.scrollTop - before;
    const at = await paintedFrame();
    found.frames.push(at - previous);
    previous = at;
    const landed = log.scrollHeight !== height;
    if (landed) found.landings += 1;
    // A held row the list let go, or one that left the view by more than the scroll, is a stray
    // too: read only while it stays in view, a jump that carried it out passed unseen.
    if (held !== null && top !== null && within(log, top - taken)) {
      const moved = held.isConnected ? topOf(held) - top : Number.NaN;
      if (!(Math.abs(moved + taken) < STILL_PX)) {
        found.strays += 1;
        found.named.push(
          `${label} step ${String(found.steps)} moved ${String(rounded(moved))} px, scrolled ` +
            `${String(rounded(taken))} px, then ${String(rounded(log.scrollTop - before - taken))} px` +
            (was === null
              ? ""
              : ` (${changed(was, belowOf(log, held))}, height ${String(height)}>${String(log.scrollHeight)},` +
                ` held ${held.getAttribute("data-index") ?? ""}, rows ${rowMoves(tops, log)})`),
        );
      }
    }
    if (held === null || !held.isConnected || !within(log, topOf(held))) held = middleRow(log);
    height = log.scrollHeight;
    top = held === null ? null : topOf(held);
  }
  return found;
}

/**
 * Opens the long conversation in `theme`, reads it up through its earlier pages, a slow wheel and
 * then a quick one, and back down through the later pages the window let go, a slow wheel and then
 * a quick one. Each read counts the steps whose held row moved by anything but the scroll.
 */
export async function earlierPages(theme: "light" | "dark"): Promise<Report> {
  document.documentElement.dataset.theme = theme;
  await openWorkspace(HISTORY);
  const log = await waitFor(() => document.querySelector<HTMLElement>(`${LOG}:has([data-placed])`));
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  const slowUp = await read(log, "slow up", -SLOW_STEP_PX, SLOW_STEPS);
  const up = await read(log, "up", -STEP_PX, STEPS);
  const slowDown = await read(log, "slow down", SLOW_STEP_PX, SLOW_STEPS);
  const down = await read(log, "down", STEP_PX, STEPS);
  const reads = [slowUp, up, slowDown, down];
  const frames = reads.flatMap((found) => found.frames);
  return {
    theme,
    anchoring: CSS.supports("overflow-anchor", "auto"),
    steps: reads.reduce((sum, found) => sum + found.steps, 0),
    landings: up.landings,
    landingsDown: slowDown.landings + down.landings,
    fromStart: rounded(fromStart(log)),
    strayCount: reads.reduce((sum, found) => sum + found.strays, 0),
    slowStrayCount: slowUp.strays + slowDown.strays,
    downStrayCount: slowDown.strays + down.strays,
    strays: reads.flatMap((found) => found.named.slice(0, NAMED_STRAYS / reads.length)).join("; "),
    frameP95Ms: rounded(quantile(frames, 0.95)),
    frameMaxMs: rounded(Math.max(...frames)),
  };
}
