// A reader scrolling up through the long conversation's earlier pages in the real window (ADE
// motion, "Following the stream"; pli_8ba71878). The headless check
// (`scripts/layout-earlier.mjs`) turns the wheel over a scripted page source; this scenario reads
// the same in the release shell's own webview, while the scripted core's 100,000-item
// conversation lands its earlier pages above the reader. A row the reader holds moves by exactly
// what they scrolled; a row that moves by anything else is the view jumping under the reader.

import { LOG, nextPaint, openWorkspace, quantile, type Report, rounded, waitFor } from "./page";

/** The scripted core's workspace over its 100,000 seeded items. */
const HISTORY = "Design the desktop app";
/** Past the view's crossing from the start screen and the list's placing at its end. */
const SETTLE_MS = 1_000;
/** How far one step scrolls, a quick wheel. */
const STEP_PX = 60;
/** How far a row may stray in a step and still read as standing still: subpixel rounding. */
const STILL_PX = 1;
/** The steps, enough for several earlier pages to land and within the harness's report wait. */
const STEPS = 1_200;
/** The strays a report names one by one; the count covers them all. */
const NAMED_STRAYS = 12;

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

/** Whether `row` still stands in the view, its top above the view's last line. */
function inView(log: HTMLElement, row: Element): boolean {
  if (!row.isConnected) return false;
  const view = log.getBoundingClientRect();
  const top = topOf(row);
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

/**
 * Opens the long conversation in `theme` and scrolls it up step by step. Each step turns the wheel
 * and moves the list the way a wheel does, before its scroll event reaches the view, and reads in
 * the painted frame where the held row stands. Each step whose held row moved by anything but the scroll is a stray.
 */
export async function earlierPages(theme: "light" | "dark"): Promise<Report> {
  document.documentElement.dataset.theme = theme;
  await openWorkspace(HISTORY);
  const log = await waitFor(() => document.querySelector<HTMLElement>(`${LOG}:has([data-placed])`));
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  const named: string[] = [];
  const frames: number[] = [];
  let strays = 0;
  let landings = 0;
  let held = middleRow(log);
  let top = held === null ? null : topOf(held);
  let left = fromStart(log);
  let height = log.scrollHeight;
  let previous = await paintedFrame();
  let steps = 0;
  for (; steps < STEPS && left > 0; steps += 1) {
    // A wheel says it turned before it moves the list. Without it the view reads every step as
    // its own and keeps following the end, which reads as the reader's rows snapping back.
    log.dispatchEvent(new WheelEvent("wheel", { deltaY: -STEP_PX, bubbles: true }));
    log.scrollTop -= STEP_PX;
    const at = await paintedFrame();
    frames.push(at - previous);
    previous = at;
    if (log.scrollHeight > height) landings += 1;
    height = log.scrollHeight;
    if (held !== null && top !== null && inView(log, held)) {
      const moved = topOf(held) - top;
      if (Math.abs(moved - Math.min(STEP_PX, left)) >= STILL_PX) {
        strays += 1;
        if (named.length < NAMED_STRAYS) named.push(`step ${steps} moved ${rounded(moved)} px`);
      }
    } else held = middleRow(log);
    top = held === null ? null : topOf(held);
    left = fromStart(log);
  }
  return {
    theme,
    steps,
    landings,
    fromStart: rounded(left),
    strayCount: strays,
    strays: named.join("; "),
    frameP95Ms: rounded(quantile(frames, 0.95)),
    frameMaxMs: rounded(Math.max(...frames)),
  };
}
