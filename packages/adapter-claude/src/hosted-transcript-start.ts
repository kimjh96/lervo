// Where a read of Claude Code's transcript from a time starts. The transcript only grows, and a
// long session's reaches gigabytes: read from its first line, each read cost the whole session, and
// the resident core read one back for every call it made, so turn ends waited behind it for hours
// (pli_0ca8cf61). A read costs what came after its start (rule_e340d7b8), and finding the start
// costs a few lines at each of a few dozen offsets, fewer the nearer the end it lies, plus the
// lines just before it (pli_30ee9f28).
//
// A line's time is not always when it was written. Claude Code writes a compaction's summary, and
// some hook and queued-command attachments, with the time of something earlier, up to ten hours
// before the lines around them; stopping at such a line skipped every message written between the
// time asked for and the line (pli_af44e68f). So a line is a start only when the lines before it
// bear it out: none of them is later than it.
import type { FileHandle } from "node:fs/promises";
import { open } from "node:fs/promises";

import { linesBackward, linesForward } from "./hosted-transcript-timed-lines.js";

/**
 * Lines are appended as they are recorded, but a line's own time may run behind the one before it,
 * so the start goes back this much further than the time asked for, and a line before the start
 * may be this much later than it.
 */
const ORDER_LEEWAY_MS = 60_000;
/**
 * How many lines before a start must be no later than it. Lines written with an earlier time come
 * in runs; the longest found in 2.9 million lines of 112 transcripts on 2026-12-17 was 12, so a run
 * this long ends inside the witnesses, at a line later than the start.
 */
const START_WITNESS_LINES = 64;
/**
 * How many lines from an offset are looked at for one recorded at or after the time. A run of
 * earlier-dated lines is shorter than this, so past the first such line every offset finds one.
 */
const PROBE_LINES = START_WITNESS_LINES + 1;
/** The offsets are halved until the first line at or after the time lies within this many bytes. */
const PROBE_SPAN_BYTES = 256 * 1024;

/** The start of the first line from `from` on recorded at or after `sinceMs`, or null. */
async function lateLineFrom(
  handle: FileHandle,
  from: number,
  sinceMs: number,
  maxLineBytes: number,
): Promise<number | null> {
  let looked = 0;
  for await (const { start, at } of linesForward(handle, from, maxLineBytes)) {
    if (at !== null && at >= sinceMs) return start;
    looked += 1;
    if (looked >= PROBE_LINES) return null;
  }
  return null;
}

/**
 * Where the scan back starts: a line recorded at or after `sinceMs` close after the last line
 * recorded before it, or the file's size. The backward scan forgets any start it held at such a
 * line, so starting there gives what a scan from the end gives, unless a start lies after it; that
 * start needs 64 earlier-dated lines after a later one, and then this start is only earlier.
 *
 * Offsets go back from the end at doubling distances until one finds no such line, then halve the
 * stretch between, so finding a start costs offsets by how far back it lies, not by the file's size.
 */
async function scanEnd(handle: FileHandle, sinceMs: number, maxLineBytes: number): Promise<number> {
  const size = (await handle.stat()).size;
  let low = 0;
  let high = size;
  let end = size;
  for (let distance = PROBE_SPAN_BYTES; distance < size; distance *= 2) {
    const offset = size - distance;
    const late = await lateLineFrom(handle, offset, sinceMs, maxLineBytes);
    if (late === null) {
      low = offset;
      break;
    }
    high = offset;
    end = late;
  }
  while (high - low > PROBE_SPAN_BYTES) {
    const middle = low + Math.floor((high - low) / 2);
    const late = await lateLineFrom(handle, middle, sinceMs, maxLineBytes);
    if (late === null) low = middle;
    else {
      high = middle;
      end = late;
    }
  }
  return end;
}

/**
 * The byte offset of the last line recorded before `sinceMs`, less the leeway, that the
 * `START_WITNESS_LINES` timed lines before it bear out, so that every line from there on holds what
 * was recorded since; 0 when no such line is found, or the file cannot be read, so the reader then
 * reads it all or finds it missing itself. A line with no time neither starts nor bears out.
 */
export async function transcriptStartSince(
  path: string,
  sinceMs: number,
  maxLineBytes: number,
): Promise<number> {
  const before = sinceMs - ORDER_LEEWAY_MS;
  const handle = await open(path, "r").catch(() => null);
  if (handle === null) return 0;
  try {
    let candidate: { readonly start: number; readonly at: number } | null = null;
    let witnesses = 0;
    const end = await scanEnd(handle, sinceMs, maxLineBytes);
    for await (const { start, at } of linesBackward(handle, end, maxLineBytes)) {
      if (at === null) continue;
      if (candidate !== null && at <= candidate.at + ORDER_LEEWAY_MS) {
        witnesses += 1;
        if (witnesses >= START_WITNESS_LINES) return candidate.start;
        continue;
      }
      // No candidate yet, or a line before it is later: that one was written after its own time.
      candidate = at < before ? { start, at } : null;
      witnesses = 0;
    }
    // Too few lines bear any candidate out, and the first line never can: read from the start.
    return 0;
  } finally {
    await handle.close();
  }
}
