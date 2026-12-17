// Where a read of Claude Code's transcript from a time starts. The transcript only grows, and a
// long session's reaches gigabytes: read from its first line, each read cost the whole session, and
// the resident core read one back for every call it made, so turn ends waited behind it for hours
// (pli_0ca8cf61). Read back from the end to the last line recorded before the time, a read costs
// what came after it (rule_e340d7b8).
//
// A line's time is not always when it was written. Claude Code writes a compaction's summary, and
// some hook and queued-command attachments, with the time of something earlier, up to ten hours
// before the lines around them; stopping at such a line skipped every message written between the
// time asked for and the line (pli_af44e68f). So a line is a start only when the lines before it
// bear it out: none of them is later than it.
import type { FileHandle } from "node:fs/promises";
import { open } from "node:fs/promises";

/** How much of the transcript one step back reads. */
const STEP_BYTES = 256 * 1024;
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
const NEWLINE = 0x0a;

interface TranscriptLine {
  /** The byte offset the line starts at. */
  readonly start: number;
  /** When the line says it was recorded, or null when it says no time or is no whole line. */
  readonly at: number | null;
}

/** When a transcript line was recorded, or null when it says no time or is no whole line. */
function recordedAt(line: Buffer): number | null {
  try {
    const value: unknown = JSON.parse(line.toString("utf8"));
    if (typeof value !== "object" || value === null) return null;
    const { timestamp } = value as { timestamp?: unknown };
    if (typeof timestamp !== "string") return null;
    const at = Date.parse(timestamp);
    return Number.isNaN(at) ? null : at;
  } catch {
    return null;
  }
}

/**
 * The transcript's lines from the last to the second; the first has no line before it to bear it
 * out, and a start there is the file's start. A line longer than `maxLineBytes` is never held whole
 * and comes with no time.
 */
async function* linesBackward(
  handle: FileHandle,
  maxLineBytes: number,
): AsyncGenerator<TranscriptLine> {
  let end = (await handle.stat()).size;
  // The end of a line whose start lies in an earlier step; null once it is too long to hold.
  let rest: Buffer | null = Buffer.alloc(0);
  while (end > 0) {
    const start = Math.max(0, end - STEP_BYTES);
    const step = Buffer.alloc(end - start);
    await handle.read(step, 0, step.length, start);
    let lineEnd = step.length;
    for (let index = step.length - 1; index >= 0; index -= 1) {
      if (step[index] !== NEWLINE) continue;
      const piece = step.subarray(index + 1, lineEnd);
      const line = rest === null ? null : Buffer.concat([piece, rest]);
      const at = line === null || line.length > maxLineBytes ? null : recordedAt(line);
      yield { start: start + index + 1, at };
      rest = Buffer.alloc(0);
      lineEnd = index;
    }
    const head = step.subarray(0, lineEnd);
    rest =
      rest === null || head.length + rest.length > maxLineBytes
        ? null
        : Buffer.concat([head, rest]);
    end = start;
  }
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
    for await (const { start, at } of linesBackward(handle, maxLineBytes)) {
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
