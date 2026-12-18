// The scroll writes the list makes itself while a measured reader moves through the conversation
// (ADE motion, "Following the stream"; pli_570049f8). `reading.ts` steps the reader and reads
// where their row stands; this module only hears the writes made to the log between those steps.

import { motion } from "@lervo/design-tokens";

import { rounded } from "./page";

/**
 * The scroll writes the list makes itself. The reading's own steps stand for the reader's input
 * and go through `own`, so they are not counted. In the real window each counted write races the
 * platform's own scrolling, which may have moved the list on since the page last heard.
 *
 * `moving` counts the writes that came while the reader's scroll still moved: within the rest time
 * of their last step, as the view itself hears their rest (`hearList`). A read's total counted the
 * writes at the reader's rests as well, so it could not show whether the list wrote over their
 * hand (r23 in the team room, 77 writes, 2026-12-15; pli_570049f8). `named` keeps the first of
 * them: how long after the step, and how far the write moved the scroll.
 */
export interface Writes {
  own: (write: () => void) => void;
  count: () => number;
  moving: () => number;
  named: () => readonly string[];
  stop: () => void;
}

/** The most writes over the reader's scroll a run names. */
const NAMED_WRITES = 12;

const WRITE_METHODS = ["scrollBy", "scrollTo"] as const;

/** Counts the scroll writes made to `log` until `stop`. */
export function countWrites(log: HTMLElement): Writes {
  let count = 0;
  let moving = 0;
  const named: string[] = [];
  let ours = false;
  let stepAt = Number.NEGATIVE_INFINITY;
  const position = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
  const read = () => position?.get?.call(log) as number;
  const counted = (from: number) => {
    count += 1;
    const since = performance.now() - stepAt;
    if (since >= motion.scrollRestMs) return;
    moving += 1;
    if (named.length < NAMED_WRITES)
      named.push(
        `${String(rounded(since))} ms after a step, by ${String(rounded(read() - from))} px`,
      );
  };
  Object.defineProperty(log, "scrollTop", {
    configurable: true,
    get: read,
    set: (value: number) => {
      const from = read();
      position?.set?.call(log, value);
      if (!ours) counted(from);
    },
  });
  for (const name of WRITE_METHODS) {
    const write = Element.prototype[name];
    Object.defineProperty(log, name, {
      configurable: true,
      value: (...values: unknown[]) => {
        const from = read();
        Reflect.apply(write, log, values);
        counted(from);
      },
    });
  }
  return {
    own: (write) => {
      ours = true;
      try {
        write();
      } finally {
        ours = false;
        stepAt = performance.now();
      }
    },
    count: () => count,
    moving: () => moving,
    named: () => named,
    stop: () => {
      for (const name of ["scrollTop", ...WRITE_METHODS]) Reflect.deleteProperty(log, name);
    },
  };
}
