// The earlier-page failure line in the real window (ADE sessions, "Earlier pages"; pli_f95bf0dc):
// a reader keeps reading up the scripted core's long conversation until a read of an earlier page
// fails, then rests at the conversation's start, where the line stands above the list. The scene
// fails nothing itself: whoever runs it holds the scripted core (SIGSTOP) once the conversation
// is open, so the next earlier read gets no answer and ends at its deadline. Without that hold the
// scene reports that no line showed.

import { openHistory } from "./earlier";
import { nextPaint, type Report, rounded } from "./page";
import { fromStart, read } from "./reading";
import { countWrites } from "./writes";

/** How far one step of the wheel scrolls, as the quick read of the earlier-pages scene. */
const STEP_PX = 60;
/** The steps of one read up; the read stops sooner at the start of what the window holds. */
const STEPS_PER_READ = 600;
/** How long the reader reads up for a failed read: past the hold and the read's 30 s deadline. */
const LIMIT_MS = 120_000;
/** How long after the reader rests the line is judged: several times any motion's length. */
const SETTLE_MS = 1_000;
/** The failure line's alert, inside the conversation's log. */
const ALERT = '[role="alert"]';

/** Reads up in `theme` until an earlier read's failure shows, and rests at the start beside it. */
export async function earlierHeld(theme: "light" | "dark"): Promise<Report> {
  const log = await openHistory(theme);
  const writes = countWrites(log);
  const started = performance.now();
  let steps = 0;
  let line = log.querySelector(ALERT);
  while (line === null && performance.now() - started < LIMIT_MS) {
    steps += (await read(log, writes, "up", [-STEP_PX], STEPS_PER_READ)).steps;
    await nextPaint();
    line = log.querySelector(ALERT);
  }
  if (line === null) {
    writes.stop();
    throw new Error("measure_earlier_failure_not_shown");
  }
  const shownMs = rounded(performance.now() - started);
  // The line can show while the reader is still a few steps below the start; rest beside it.
  steps += (await read(log, writes, "up", [-STEP_PX], STEPS_PER_READ)).steps;
  writes.stop();
  await nextPaint();
  const resting = seen(log, line);
  // The line's motion lasts far less than this, so the line is whole by then unless it is stuck.
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  await nextPaint();
  return {
    failureShownMs: shownMs,
    failureText: line.textContent.trim(),
    restingMotions: resting["lineMotions"] ?? "unknown",
    restingPlaceHeightPx: resting["placeHeightPx"] ?? "unknown",
    ...seen(log, line),
    fromStartPx: rounded(fromStart(log)),
    steps,
    listWrites: writes.count(),
    movingWrites: writes.moving(),
  };
}

/**
 * Whether a person sees the line, not only whether its box lies in the view: the box of a line
 * whose place is closed, clipped, or transparent still lies there. The line shows when the topmost
 * element at its center is inside it, its place is as tall as it, and every element from it up to
 * the log is opaque. The place's height and the motions still on the place and the line say why
 * it does not.
 */
function seen(log: Element, line: Element): Report {
  const view = log.getBoundingClientRect();
  const box = line.getBoundingClientRect();
  const layer = line.closest("[data-layer]");
  const place = layer?.parentElement ?? null;
  const placeHeight = place === null ? 0 : place.getBoundingClientRect().height;
  let opacity = 1;
  for (let at: Element | null = line; at !== null && at !== log; at = at.parentElement)
    opacity *= Number.parseFloat(getComputedStyle(at).opacity);
  const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  const hit = top !== null && line.contains(top);
  const motions = [place, layer]
    .flatMap((element) => (element === null ? [] : element.getAnimations()))
    .map((motion) => `${motion.playState}@${String(motion.currentTime ?? "unknown")}`);
  const inView = box.top >= view.top && box.bottom <= view.bottom;
  return {
    lineInView: inView,
    lineHeightPx: rounded(box.height),
    placeHeightPx: rounded(placeHeight),
    lineOpacity: rounded(opacity),
    lineHit: hit,
    lineMotions: motions.length === 0 ? "none" : motions.join(" "),
    lineShown: inView && hit && opacity === 1 && box.height > 0 && placeHeight >= box.height,
  };
}
