// Why a held row strayed in one step of a measured read (ADE motion, "Following the stream";
// pli_8ba71878, pli_39f42f88). `reading.ts` decides that a row strayed; this module keeps what
// stood around the row before the step and names what changed after it, so a stray's report says
// which part of the list moved the row.

import { rounded } from "./page";

/** How far a row may change in a step and still read as unchanged: subpixel rounding. */
const STILL_PX = 1;
/** The list's room for rows not mounted below the reader, as its stylesheet reads it (`roomLayout`). */
const ROOM_END = "--room-end";

/** The box the list renders above the rows it renders, for the rows not mounted above them. */
const ABOVE = ":scope > :first-child";

/**
 * What stands between a row and the list's end, the room the list keeps for rows not mounted
 * there, how far it draws its rows past its end (`translate`), and the room for rows not mounted
 * above them: a row that grows below the reader and moves them by its growth either went past the
 * end into the translate, or a room the list keeps changed with it in the same frame.
 */
function belowOf(log: HTMLElement, row: Element) {
  const list = log.firstElementChild;
  const box = row.getBoundingClientRect();
  if (list === null) return { below: 0, own: box.height, room: 0, past: 0, above: 0 };
  const style = getComputedStyle(list);
  const [, past] = style.translate.split(" ");
  return {
    below: list.getBoundingClientRect().bottom - box.bottom,
    own: box.height,
    // The room the list renders for rows not mounted, apart from the dock's in the same padding.
    room: Number.parseFloat(style.getPropertyValue(ROOM_END)),
    past: past === undefined ? 0 : Number.parseFloat(past),
    above: list.querySelector(ABOVE)?.getBoundingClientRect().height ?? 0,
  };
}

/** How each part below a held row changed over a step, read as `name before>after`. */
function changed(was: ReturnType<typeof belowOf>, now: ReturnType<typeof belowOf>): string {
  return (["below", "own", "room", "past", "above"] as const)
    .map((name) => `${name} ${String(rounded(was[name]))}>${String(rounded(now[name]))}`)
    .join(", ");
}

/** Where each row the list rendered stands in the window. */
function rowTops(log: HTMLElement): Map<Element, number> {
  return new Map(
    [...log.querySelectorAll("[data-index]")].map((row) => [row, row.getBoundingClientRect().top]),
  );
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

/**
 * How the rows rendered before and after a step moved, as runs of neighbouring rows that moved
 * alike, read as `first..last move` by their index after the step: a view that moved whole has
 * one run, and a change between two rows splits them. A row keeps its element while the list's
 * indexes, counted from its first placed row, shift as earlier items are placed.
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

/** What stood around the held row before a step, kept to name what changed after it. */
export interface StepScene {
  below: ReturnType<typeof belowOf> | null;
  tops: Map<Element, number>;
  heights: Map<Element, number>;
  boxes: { log: number; list: number };
  height: number;
}

/** Keeps what stands around `held` in `log` before a step. */
export function sceneOf(log: HTMLElement, held: Element | null): StepScene {
  return {
    below: held === null ? null : belowOf(log, held),
    tops: rowTops(log),
    heights: rowHeights(log),
    boxes: boxTops(log),
    height: log.scrollHeight,
  };
}

/**
 * What changed around `held` since `scene` was kept, read as one parenthesis for a stray's report,
 * with the list's own scroll writes in the step; empty when no row was held before the step.
 */
export function strayCause(
  scene: StepScene,
  log: HTMLElement,
  held: Element,
  writes: number,
): string {
  if (scene.below === null) return "";
  return (
    ` (${changed(scene.below, belowOf(log, held))}, height ${String(scene.height)}>${String(log.scrollHeight)},` +
    ` held ${held.getAttribute("data-index") ?? ""}, rows ${rowMoves(scene.tops, log)},` +
    ` resized ${rowResizes(scene.heights, log)}, boxes ${boxMoves(scene.boxes, log)},` +
    ` writes ${String(writes)})`
  );
}
