// A reader resting a little above the live end of the long conversation in the real window while
// an agent's reply streams below them, then turning the wheel slowly up while it still streams
// (ADE motion, "Following the stream"; pli_39f42f88). The row the reader rests on holds still as
// the reply grows below it; each scroll the list writes itself to keep it there is counted.

import { HISTORY, openHistory, readsReport } from "./earlier";
import { replyField, type Report, rounded, type, waitFor } from "./page";
import { countWrites, read } from "./reading";

/** A reply the scripted core streams one line at a time, every 150 ms, for about 90 seconds. */
const SLOW_REPLY = "slow reply streaming below the reader";
/** How far the reply must have grown before the reader leaves the end: its first lines. */
const STARTED_PX = 40;
/** A notch of the wheel up from the live end, and the frames between notches. */
const NOTCH_PX = 40;
const NOTCH_REST_FRAMES = 9;
/** The notches up from the live end, as the headless check's "streaming below" takes. */
const NOTCHES = 6;
/** The frames the reader rests while the reply streams below. */
const REST_FRAMES = 600;
/** How far one step of a slow wheel scrolls, and its steps, while the reply still streams. */
const SLOW_STEP_PX = 4;
const SLOW_STEPS = 300;

/**
 * Opens the long conversation in `theme`, sends a reply that streams slowly, and once it streams,
 * turns the wheel a few notches up, rests, and then reads slowly up while it keeps streaming.
 */
export async function streamingBelow(theme: "light" | "dark"): Promise<Report> {
  const log = await openHistory(theme);
  const field = await replyField();
  field.focus();
  await type(field, SLOW_REPLY);
  const height = log.scrollHeight;
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitFor(() => (log.scrollHeight > height + STARTED_PX ? log : null));
  const writes = countWrites(log);
  const notch = [-NOTCH_PX, ...Array.from({ length: NOTCH_REST_FRAMES }, () => 0)];
  const notches = await read(log, writes, "notches", notch, NOTCHES * notch.length);
  const restStarted = log.scrollHeight;
  const rest = await read(log, writes, "rest", [0], REST_FRAMES);
  const grewPx = log.scrollHeight - restStarted;
  const slow = await read(log, writes, "slow up", [-SLOW_STEP_PX], SLOW_STEPS);
  writes.stop();
  return {
    theme,
    workspace: HISTORY,
    ...readsReport([notches, rest, slow]),
    restStrayCount: rest.strays,
    slowStrayCount: slow.strays,
    restWrites: rest.writes,
    slowWrites: slow.writes,
    // How far the reply grew below the resting reader, and how far they stood above the end: a
    // rest that saw no growth, or one at the end, checked nothing.
    grewPx: rounded(grewPx),
    offEndPx: rounded(-log.scrollTop),
  };
}
