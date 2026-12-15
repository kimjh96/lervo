// A reader dragging the scroll bar of the long conversation in the real window while the page is
// busy: an agent's reply streams at the live end, the earlier pages land above the reader as the
// drag carries them up, and the later pages the window let go land below them on the way back down
// (ADE motion, "Following the stream"; pli_2d58d28f). Each step's held row is read for how far it
// moved beyond the scroll, and the list's own scroll writes in that step are counted: a drag holds
// the scroll bar the whole way, so the list must not write under it.

import { HISTORY, readsReport } from "./earlier";
import { type Report, rounded } from "./page";
import { countWrites, read } from "./reading";
import { streamingReply } from "./streaming-below";

/** How far each frame of the drag moves the list: several viewports, a quick drag. */
const DRAG_PX = 2_400;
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
  const up = await read(log, writes, "drag up", [-DRAG_PX], DRAG_STEPS, "drag");
  const rest = await read(log, writes, "rest", [0], REST_FRAMES);
  const down = await read(log, writes, "drag down", [DRAG_PX], DRAG_STEPS, "drag");
  writes.stop();
  return {
    theme,
    workspace: HISTORY,
    ...readsReport([up, rest, down]),
    landings: up.landings,
    landingsDown: down.landings,
    upStrayCount: up.strays,
    downStrayCount: down.strays,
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
    offEndPx: rounded(-log.scrollTop),
  };
}
