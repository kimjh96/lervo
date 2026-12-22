// A Claude Code transcript's lines read from a byte offset, each with the time it says it was
// recorded. Reading only what a question needs, from where it needs it, keeps a read of a long
// session from costing all of it (rule_e340d7b8).
import type { FileHandle } from "node:fs/promises";

/** How much of the transcript one read takes. */
const STEP_BYTES = 256 * 1024;
/**
 * How much the first forward read takes. A forward read often needs only a few lines, so its reads
 * start this small and double up to `STEP_BYTES`.
 */
const FIRST_FORWARD_STEP_BYTES = 16 * 1024;
const NEWLINE = 0x0a;

export interface TimedLine {
  /** The byte offset the line starts at. */
  readonly start: number;
  /** When the line says it was recorded, or null when it says no time or is no whole line. */
  readonly at: number | null;
}

/** When a transcript line was recorded, or null when it says no time or is no whole line. */
export function claudeLineTime(line: string): number | null {
  try {
    const value: unknown = JSON.parse(line);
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
 * The lines that end at or before `end`, a line's start or the file's size, from the last to the
 * second; the first has no line before it, and a start there is the file's start. A line longer
 * than `maxLineBytes` is never held whole and comes with no time.
 */
export async function* linesBackward(
  handle: FileHandle,
  end: number,
  maxLineBytes: number,
): AsyncGenerator<TimedLine> {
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
      const at =
        line === null || line.length > maxLineBytes ? null : claudeLineTime(line.toString("utf8"));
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
 * The lines that start at or after `from`, in order, to the end of the file; a line `from` falls
 * inside is left out. A line longer than `maxLineBytes` is never held whole and comes with no time,
 * and so does a last line not yet ended.
 */
export async function* linesForward(
  handle: FileHandle,
  from: number,
  maxLineBytes: number,
): AsyncGenerator<TimedLine> {
  const size = (await handle.stat()).size;
  // A line starts where the byte before it is a newline, so reading from one byte earlier finds it.
  let position = Math.max(0, from - 1);
  // The start of the line being read, or null while still looking for the first line's start.
  let lineStart: number | null = from === 0 ? 0 : null;
  // The line read so far; null once it is too long to hold.
  let held: Buffer | null = Buffer.alloc(0);
  let stepBytes = FIRST_FORWARD_STEP_BYTES;
  while (position < size) {
    const step = Buffer.alloc(Math.min(stepBytes, size - position));
    stepBytes = Math.min(2 * stepBytes, STEP_BYTES);
    await handle.read(step, 0, step.length, position);
    let pieceStart = 0;
    for (let index = 0; index < step.length; index += 1) {
      if (step[index] !== NEWLINE) continue;
      if (lineStart !== null) {
        const piece = step.subarray(pieceStart, index);
        const line =
          held === null || held.length + piece.length > maxLineBytes
            ? null
            : Buffer.concat([held, piece]);
        yield {
          start: lineStart,
          at: line === null ? null : claudeLineTime(line.toString("utf8")),
        };
      }
      lineStart = position + index + 1;
      held = Buffer.alloc(0);
      pieceStart = index + 1;
    }
    if (lineStart !== null && held !== null) {
      const piece = step.subarray(pieceStart);
      held = held.length + piece.length > maxLineBytes ? null : Buffer.concat([held, piece]);
    }
    position += step.length;
  }
  if (lineStart !== null && lineStart < size) yield { start: lineStart, at: null };
}
