// A reader dragging the scroll bar of the long conversation in the real window while the page is
// busy: an agent's reply streams at the live end, the earlier pages land above the reader as the
// drag carries them up, and the later pages the window let go land below them on the way back down
// (ADE motion, "Following the stream"; pli_2d58d28f). Each step's held row is read for how far it
// moved beyond the scroll, and the list's own scroll writes in that step are counted: a drag holds
// the scroll bar the whole way, so the list must not write under it.

import { HISTORY, readsReport } from "./earlier";
import { type Report, rounded } from "./page";
import { fromEndOf, read, strayCount } from "./reading";
import { countWrites } from "./writes";
import { streamingReply } from "./streaming-below";

/**
 * How far each frame of the drag moves the list, as a share of the view: about 29,000 px a second
 * at 60 frames in a 1,200 px view, a quick drag. The held row is taken from the view's middle, so
 * a step under half the view leaves it in view to be read. A fixed 2,400 px step carried it out of
 * every step but those held at the window's edge, and the drag down read none of its 600 steps in
 * 7 of 8 real-window runs while reporting 0 strays (d1, 2026-12-15; pli_2d58d28f).
 */
const DRAG_VIEW_SHARE = 0.4;
/** The frames each way, far enough that earlier pages land and the window lets later ones go. */
const DRAG_STEPS = 600;
/** The frames the reader rests at the top, the scroll bar let go, before dragging back down. */
const REST_FRAMES = 60;

/**
 * A step series in runs, `value×count` for a repeated value: hundreds of steps that mostly read 0
 * stay short enough to report while every step still reads in order.
 */
function runs(values: readonly (number | null)[]): string {
  const out: string[] = [];
  let index = 0;
  while (index < values.length) {
    const value = values[index] ?? null;
    let end = index + 1;
    while (end < values.length && Object.is(values[end], value)) end += 1;
    const shown = value === null ? "unread" : Number.isNaN(value) ? "let go" : String(value);
    out.push(end - index > 1 ? `${shown}×${String(end - index)}` : shown);
    index = end;
  }
  return out.join(" ");
}

/**
 * Once the reply streams, drags the scroll bar up through the earlier pages, rests with it let go,
 * and drags it back down to the live end while the reply still streams.
 */
export async function dragBusy(theme: "light" | "dark"): Promise<Report> {
  const log = await streamingReply(theme);
  const writes = countWrites(log);
  const started = log.scrollHeight;
  const step = Math.round(log.clientHeight * DRAG_VIEW_SHARE);
  const up = await read(log, writes, "drag up", [-step], DRAG_STEPS, "drag");
  const rest = await read(log, writes, "rest", [0], REST_FRAMES);
  const down = await read(log, writes, "drag down", [step], DRAG_STEPS, "drag");
  writes.stop();
  return {
    theme,
    workspace: HISTORY,
    ...readsReport([up, rest, down]),
    landings: up.landings,
    landingsDown: down.landings,
    dragStepPx: step,
    // The steps whose held row was read; the strays cover these alone.
    upReadSteps: up.readSteps,
    downReadSteps: down.readSteps,
    upStrayCount: strayCount(up),
    downStrayCount: strayCount(down),
    upWrites: up.writes,
    downWrites: down.writes,
    // Each step in order, by drag: the held row's stray in px, and the list's writes.
    upOffsets: runs(up.stepOffsets),
    upStepWrites: runs(up.stepWrites),
    downOffsets: runs(down.stepOffsets),
    downStepWrites: runs(down.stepWrites),
    // How far the page grew over the drags, landings and the reply together: a run where nothing
    // landed and nothing streamed checked a calm page, not a busy one.
    grewPx: rounded(log.scrollHeight - started),
    offEndPx: rounded(fromEndOf(log)),
  };
}
