import { motion } from "../../../design/generated/motion";

/** How long newly arrived text takes to appear in full; also the most a stream ever trails. */
export const PACE_MS = motion.paceMs;

/**
 * The longest run without a place to stop that still counts as a word. A longer run, such as a
 * hash or minified data, flows in by characters, so it never waits for its end and pops in whole.
 */
const WORD_LIMIT = 80;

/** Whether `code` is whitespace a word ends at, including the ideographic space. */
function isSpace(code: number): boolean {
  return code === 0x20 || (code >= 0x09 && code <= 0x0d) || code === 0xa0 || code === 0x3000;
}

/** Whether `code` writes a word by itself: Han, kana, and their punctuation take no spaces. */
function standsAlone(code: number): boolean {
  return (code >= 0x3001 && code <= 0x30ff) || (code >= 0x3400 && code <= 0x9fff) || code >= 0xff00;
}

/** Whether a frame may stop with `at` characters of `text` shown: between words, never in one. */
function isWordStop(text: string, at: number): boolean {
  const before = text.charCodeAt(at - 1);
  const after = text.charCodeAt(at);
  if (isSpace(before)) return !isSpace(after);
  return !isSpace(after) && (standsAlone(before) || standsAlone(after));
}

/**
 * Where a frame that would show `target` characters stops instead, so no word shows in part: at
 * the end of the word `target` falls in when that word has arrived whole, which only shows text
 * sooner, and otherwise before the word, which may still be growing. A Korean eojeol is a word.
 * `shown` is returned when the only word left is the growing one; its deadline still shows it.
 */
function wordStop(text: string, shown: number, target: number): number {
  const length = text.length;
  const ahead = Math.min(length, target + WORD_LIMIT);
  for (let at = target; at < ahead; at += 1) if (isWordStop(text, at)) return at;
  if (ahead === length && isSpace(text.charCodeAt(length - 1))) return length;
  if (ahead < length) return target;
  const behind = Math.max(shown, target - WORD_LIMIT);
  for (let at = target - 1; at > behind; at -= 1) if (isWordStop(text, at)) return at;
  return length - shown > WORD_LIMIT ? target : shown;
}

/**
 * How much of a streaming text to show after a frame of `elapsedMs`, given that `shown`
 * characters are on screen and `msLeft` remain until all of the text should be. The rest is
 * revealed evenly over the time left, so a burst flows in over a few frames instead of appearing
 * at once, and nothing trails the text that arrived by more than `PACE_MS`. A frame stops between
 * words, so a word or a Korean eojeol never shows half-written while more of it may come. The
 * last frame before the time is up shows everything that arrived, even a word that has not
 * ended, so a word held for its end is never later than the pace. It never splits a surrogate
 * pair.
 */
export function nextShown(text: string, shown: number, elapsedMs: number, msLeft: number): number {
  const length = text.length;
  // `msLeft` counts from the frame before this one, so under two frames of it means the next
  // frame would come after the time is up. No time left shows everything, whatever the frame.
  if (shown >= length || msLeft <= 0 || msLeft < 2 * elapsedMs) return length;
  const share = elapsedMs / msLeft;
  const target = Math.min(length, shown + Math.max(1, Math.ceil((length - shown) * share)));
  let next = wordStop(text, shown, target);
  const code = text.charCodeAt(next - 1);
  if (code >= 0xd800 && code <= 0xdbff && next < length) next += 1;
  return next;
}

/** When a streaming text grew to `length` characters. */
export interface Arrival {
  readonly length: number;
  readonly at: number;
}

/**
 * When all text that arrived so far must be on screen: `PACE_MS` after the oldest arrival not
 * yet shown in full, or null once everything is shown. A text that keeps growing never moves
 * this deadline, so the first characters of a steady stream never trail by more than the pace.
 */
export function paceDeadline(arrivals: readonly Arrival[], shown: number): number | null {
  const oldest = arrivals.find((arrival) => arrival.length > shown);
  return oldest === undefined ? null : oldest.at + PACE_MS;
}

/** The arrivals still to show, with `length` recorded at `at` when the text grew. */
export function recordArrival(
  arrivals: readonly Arrival[],
  shown: number,
  length: number,
  at: number,
): Arrival[] {
  const pending = arrivals.filter((arrival) => arrival.length > shown);
  const last = pending.at(-1)?.length ?? shown;
  return length > last ? [...pending, { length, at }] : pending;
}
