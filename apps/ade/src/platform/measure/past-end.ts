// A reader near the live end of the long conversation in the real window while a row below them
// grows outside any commit of the list, as a space that opens or an image that loads grows it
// (ADE motion, "Following the stream"; pli_570049f8). The list holds what the core sends until the
// reader rests, so no other scene grows a row under a moving hand near the end: each of 11 real-window
// runs of the room's change drew its list 0 px past the end (Bora on #1690). This scene grows the
// conversation's last row itself while the reader reads up, so the room takes the growth below zero
// and the list draws its rows past its end. The held row must stay, the list must write no scroll
// while the hand moves, a read down must reach the end those rows make, and "Jump to latest" must
// land there.

import { HISTORY, openHistory, readsReport } from "./earlier";
import { nextPaint, type Report, rounded, waitFor } from "./page";
import { fromEndOf, pastEndOf, read, strayCount } from "./reading";
import { countWrites, type Writes } from "./writes";

/** How far the reader leaves the live end before the row grows, in steps of the wheel. */
const LEAVE_STEPS = 3;
const LEAVE_STEP_PX = 8;
/** How far the last row grows in each frame, and the frames it grows while the reader reads up. */
const GROW_PX = 2;
const GROW_FRAMES = 150;
/** One step of the wheel up while the row grows: slow, so the reader stays near the end. */
const UP_STEP_PX = 4;
/** One step of the wheel down to the end, and the most steps the read down takes. */
const DOWN_STEP_PX = 4;
const DOWN_STEPS_MAX = 1_000;
/** The steps in a row that move no scroll before the read down counts the end as out of reach. */
const STUCK_STEPS = 10;
/** How near the end counts as there: the scroll moves in whole pixels, the list in fractions. */
const AT_END_PX = 1;
/** The frames "Jump to latest" may take to land. */
const JUMP_FRAMES = 60;
/** The conversation's last row: the list counts its rows from its end. */
const LAST_ROW = '[data-index="0"]';
/** The English text of "conversation.jumpToLatest", the button a scene presses as a reader does. */
const JUMP_TO_LATEST = "Jump to latest";

/**
 * Grows `row` by `GROW_PX` in each of `frames` frames, as a change no commit of the list makes,
 * and returns how far it grew.
 */
async function grow(row: HTMLElement, frames: number): Promise<number> {
  const from = row.getBoundingClientRect().height;
  const start = Number.parseFloat(row.style.paddingBlockEnd || "0");
  for (let frame = 1; frame <= frames; frame += 1) {
    row.style.paddingBlockEnd = `${String(start + frame * GROW_PX)}px`;
    await nextPaint();
  }
  return row.getBoundingClientRect().height - from;
}

/**
 * Reads down by the wheel, the hand never resting, until the view stands at the list's end, drawn
 * past it or not, or the scroll stops moving short of it.
 */
async function downToEnd(log: HTMLElement, writes: Writes): Promise<Report> {
  const movingBefore = writes.moving();
  let steps = 0;
  let stuck = 0;
  let pastEndMax = 0;
  for (; steps < DOWN_STEPS_MAX && fromEndOf(log) >= AT_END_PX && stuck < STUCK_STEPS; steps++) {
    const step = Math.min(DOWN_STEP_PX, Math.ceil(fromEndOf(log)));
    const before = log.scrollTop;
    log.dispatchEvent(new WheelEvent("wheel", { deltaY: step, bubbles: true }));
    writes.own(() => (log.scrollTop += step));
    stuck = log.scrollTop === before ? stuck + 1 : 0;
    await nextPaint();
    pastEndMax = Math.max(pastEndMax, pastEndOf(log));
  }
  return {
    endSteps: steps,
    endFromEndPx: rounded(fromEndOf(log)),
    endPastEndPx: rounded(pastEndOf(log)),
    endPastEndMaxPx: rounded(pastEndMax),
    endScrollTop: rounded(log.scrollTop),
    endMovingWrites: writes.moving() - movingBefore,
  };
}

/** Presses "Jump to latest" and reads where the view lands once it stands at the end or gives up. */
async function jumpToLatest(log: HTMLElement): Promise<Report> {
  const button = await waitFor(
    () =>
      Array.from(document.querySelectorAll("button")).find(
        (found) => found.textContent.trim() === JUMP_TO_LATEST,
      ) ?? null,
  );
  const pastEnd = pastEndOf(log);
  button.click();
  let frames = 0;
  while (frames < JUMP_FRAMES && Math.abs(fromEndOf(log)) >= AT_END_PX) {
    await nextPaint();
    frames += 1;
  }
  return {
    jumpPastEndPx: rounded(pastEnd),
    jumpFromEndPx: rounded(fromEndOf(log)),
    jumpScrollTop: rounded(log.scrollTop),
    jumpFrames: frames,
  };
}

/**
 * Opens the long conversation in `theme`, leaves the live end, and reads slowly up while the last
 * row grows below; then reads down to the end, leaves it again as the row grows on, and presses
 * "Jump to latest". The hand never rests until the jump.
 */
export async function pastEnd(theme: "light" | "dark"): Promise<Report> {
  const log = await openHistory(theme);
  const writes = countWrites(log);
  const row = await waitFor(() => log.querySelector<HTMLElement>(LAST_ROW));
  const leave = await read(log, writes, "leave", [-LEAVE_STEP_PX], LEAVE_STEPS);
  const [up, grewUpPx] = await Promise.all([
    read(log, writes, "grow up", [-UP_STEP_PX], GROW_FRAMES),
    grow(row, GROW_FRAMES),
  ]);
  const end = await downToEnd(log, writes);
  const [again, grewAgainPx] = await Promise.all([
    read(log, writes, "grow up again", [-UP_STEP_PX], GROW_FRAMES),
    grow(row, GROW_FRAMES),
  ]);
  const jump = await jumpToLatest(log);
  writes.stop();
  return {
    theme,
    workspace: HISTORY,
    ...readsReport([leave, up, again]),
    upStrayCount: strayCount(up, again),
    upMovingWrites: up.movingWrites + again.movingWrites,
    grewPx: rounded(grewUpPx + grewAgainPx),
    ...end,
    ...jump,
  };
}
