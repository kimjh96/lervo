// The mark a read of Claude Code's transcript resumes from (ADR-0824). The transcript only grows, so
// a point in it stays where it is; the mark names the line the read resumes after and the tool calls
// made before it whose results come after it, which the decoder must know again to show those
// results. Each line it names carries a check of its end, so a transcript replaced or cut under it is
// caught before any of those lines is read whole.
import { createHash } from "node:crypto";

import { MAX_LINE_BYTES, type TranscriptLineSpan } from "./hosted-transcript-lines.js";

/**
 * Raised when a mark means something else, and when a line shows something else than it did: the
 * items before a mark are kept as an earlier release read them, so only a whole read brings what the
 * lines there show now. Version 3 shows what the agent says before a tool call.
 */
const MARK_VERSION = 3;
const NEWLINE = 0x0a;
/** Bytes of a line's end its check covers; Claude Code ends each line with its own uuid and time. */
const CHECK_BYTES = 4096;
/**
 * Unanswered calls a mark carries at most. A call cut off may never be answered, so a long session
 * keeps a few; a point with more sets no mark, and the read before it stays the one to resume.
 */
export const MAX_MARK_CALLS = 16;
/**
 * Bytes a line a mark names takes at most: the reader marks only lines it held whole, so a longer
 * length is no mark it made, and reading it back would ask for more than one line can hold.
 */
const MAX_MARKED_LINE_BYTES = MAX_LINE_BYTES + 1;

/** Where a line lies, with {@link lineCheck} of its bytes without its newline. */
export interface CheckedLine extends TranscriptLineSpan {
  readonly check: string;
}

/**
 * Where a whole line lies, with its check taken only when first asked for. It is asked while the
 * line is read, and only for a line a mark may name, so a read hashes no line a mark never names.
 */
export type LinePlace = () => CheckedLine;

/** A tool call the decoder holds until its result: its ID and the line that made it. */
export interface TranscriptCallPlace {
  readonly id: string;
  readonly line: CheckedLine;
}

export interface TranscriptMark {
  /** The line the read resumes after. */
  readonly line: CheckedLine;
  readonly calls: readonly TranscriptCallPlace[];
}

/** A digest of the end of a line's bytes. */
export function lineCheck(bytes: Buffer): string {
  return createHash("sha256")
    .update(bytes.subarray(Math.max(0, bytes.length - CHECK_BYTES)))
    .digest("base64url");
}

/**
 * The end of `line` its check covers, with the newline after it: all a resume reads of a line before
 * each line the mark names holds, so a mark one of whose lines no longer ends so is found lost after
 * at most `CHECK_BYTES` and a newline for each, however long its lines (pli_899d0be8). A line's start
 * is not checked: a mark naming a line's real end from an earlier start is found lost only once that
 * span is read whole.
 */
export function checkedEnd(line: TranscriptLineSpan): TranscriptLineSpan {
  const length = Math.min(line.length, CHECK_BYTES + 1);
  return { start: line.start + line.length - length, length };
}

/** Whether `end`, the bytes at {@link checkedEnd} of `line`, still ends the line named there. */
export function endHolds(line: CheckedLine, end: Buffer): boolean {
  const last = end.length - 1;
  return end[last] === NEWLINE && lineCheck(end.subarray(0, last)) === line.check;
}

export function encodeMark(mark: TranscriptMark): string {
  const calls = mark.calls.map(({ id, line }) => [line.start, line.length, line.check, id]);
  const value = [MARK_VERSION, mark.line.start, mark.line.length, mark.line.check, calls];
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function isOffset(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isLineLength(value: unknown): value is number {
  return isOffset(value) && value > 0 && value <= MAX_MARKED_LINE_BYTES;
}

/** The mark `value` encodes, or null when it is no mark this reader made. */
export function decodeMark(value: string): TranscriptMark | null {
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!Array.isArray(decoded) || decoded.length !== 5) return null;
  const [version, start, length, check, calls] = decoded as unknown[];
  if (version !== MARK_VERSION || !isOffset(start) || !isLineLength(length)) return null;
  if (typeof check !== "string" || !Array.isArray(calls) || calls.length > MAX_MARK_CALLS)
    return null;
  const places: TranscriptCallPlace[] = [];
  for (const call of calls as unknown[]) {
    if (!Array.isArray(call) || call.length !== 4) return null;
    const [callStart, callLength, callCheck, id] = call as unknown[];
    if (!isOffset(callStart) || !isLineLength(callLength)) return null;
    if (typeof callCheck !== "string" || typeof id !== "string") return null;
    places.push({ id, line: { start: callStart, length: callLength, check: callCheck } });
  }
  return { line: { start, length, check }, calls: places };
}
