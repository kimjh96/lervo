// The earlier-page failure line in the real window (ADE sessions, "Earlier pages"; pli_f95bf0dc):
// a reader keeps reading up the scripted core's long conversation until a read of an earlier page
// fails, then rests at the conversation's start, where the line stands above the list. The scene
// fails nothing itself: whoever runs it holds the scripted core (SIGSTOP) once the conversation
// is open, so the next earlier read gets no answer and ends at its deadline. Without that hold the
// scene reports that no line showed.

import { openHistory } from "./earlier";
import { nextPaint, type Report, rounded } from "./page";
import { countWrites, fromStart, read } from "./reading";

/** How far one step of the wheel scrolls, as the quick read of the earlier-pages scene. */
const STEP_PX = 60;
/** The steps of one read up; the read stops sooner at the start of what the window holds. */
const STEPS_PER_READ = 600;
/** How long the reader reads up for a failed read: past the hold and the read's 30 s deadline. */
const LIMIT_MS = 120_000;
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
  const view = log.getBoundingClientRect();
  const box = line.getBoundingClientRect();
  return {
    failureShownMs: shownMs,
    failureText: line.textContent.trim(),
    lineInView: box.top >= view.top && box.bottom <= view.bottom,
    fromStartPx: rounded(fromStart(log)),
    steps,
    listWrites: writes.count(),
  };
}
