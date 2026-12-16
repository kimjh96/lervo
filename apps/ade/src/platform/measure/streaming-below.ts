// A reader resting a little above the live end of the long conversation in the real window while
// an agent's reply streams below them, then turning the wheel slowly up while it still streams
// (ADE motion, "Following the stream"; pli_39f42f88). The list holds what it showed from the
// reader's input until they rest (`useHeldWindow`), and the reply's row waits with it
// (`ReaderHolds`), so the reply grows below the reader only at rest. The row the reader rests on
// holds still as it does; each scroll the list writes itself to keep it there is counted. A second
// reader reads slowly up from just above the end and never rests, so the reply never grows under
// them: that read checks the hold, not the room. In the real window it grew in 0 of 600 steps in
// each of 8 runs, before and after the room stopped writing under the hand (2026-12-16;
// pli_570049f8), so no streaming scene reaches a write the room makes while the hand moves.

import { HISTORY, openHistory, readsReport } from "./earlier";
import { replyField, type Report, rounded, type, waitFor } from "./page";
import { read, strayCount } from "./reading";
import { countWrites } from "./writes";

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

/** A step of a wheel read so slowly that the reader stays near the end while the reply grows. */
const NEAR_STEP_PX = 1;
/** The steps that take the reader just past the live end, and the slow steps after them. */
const LEAVE_STEPS = 3;
const LEAVE_STEP_PX = 8;
const NEAR_STEPS = 600;

/**
 * Opens the long conversation in `theme`, sends a reply that streams slowly, and returns the
 * conversation's scroller once the reply has begun to grow.
 */
export async function streamingReply(theme: "light" | "dark"): Promise<HTMLElement> {
  const log = await openHistory(theme);
  const field = await replyField();
  field.focus();
  await type(field, SLOW_REPLY);
  const height = log.scrollHeight;
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await waitFor(() => (log.scrollHeight > height + STARTED_PX ? log : null));
  return log;
}

/**
 * Once the reply streams, turns the wheel a few notches up, rests, and then reads slowly up while
 * it keeps streaming.
 */
export async function streamingBelow(theme: "light" | "dark"): Promise<Report> {
  const log = await streamingReply(theme);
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
    restStrayCount: strayCount(rest),
    slowStrayCount: strayCount(slow),
    restWrites: rest.writes,
    slowWrites: slow.writes,
    // How far the reply grew below the resting reader, and how far they stood above the end: a
    // rest that saw no growth, or one at the end, checked nothing.
    grewPx: rounded(grewPx),
    offEndPx: rounded(-log.scrollTop),
  };
}

/**
 * Once the reply streams, leaves the live end by a few pixels and reads slowly up from there while
 * it keeps streaming, the hand never resting. The list holds the reply while the hand moves, so the
 * reader's rows stay put and the list writes no scroll; growth under the moving hand means the hold
 * let the reply go (pli_bd3de1ae, pli_570049f8).
 */
export async function streamingNearEnd(theme: "light" | "dark"): Promise<Report> {
  const log = await streamingReply(theme);
  const writes = countWrites(log);
  const leave = await read(log, writes, "leave", [-LEAVE_STEP_PX], LEAVE_STEPS);
  const started = log.scrollHeight;
  const near = await read(log, writes, "near up", [-NEAR_STEP_PX], NEAR_STEPS);
  const grewPx = log.scrollHeight - started;
  writes.stop();
  return {
    theme,
    workspace: HISTORY,
    ...readsReport([leave, near]),
    nearStrayCount: strayCount(near),
    nearWrites: near.writes,
    // How far the list grew under the moving hand. The hold keeps the reply from it; rows mounted
    // above the reader change it by their measured height.
    grewPx: rounded(grewPx),
    offEndPx: rounded(-log.scrollTop),
  };
}
