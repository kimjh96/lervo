// What a session takes along when it starts from the context another one ended with (`--resume
// <earlier> --fork-session`): whether the earlier record holds a stretch short enough to take, and
// where the new record's own lines start after the ones Claude Code copied into it.
import type { FileHandle } from "node:fs/promises";
import { access, constants, open } from "node:fs/promises";

import { HOSTED_TRANSCRIPT_BOUND_BYTES } from "@lervo/adapter-contract";

import { claudeTranscriptPath } from "./hosted-session-record.js";
import { MAX_LINE_BYTES, transcriptLines } from "./hosted-transcript-lines.js";

/** How Claude Code writes the line a compaction starts with. Quoted text escapes its quotes. */
const COMPACTION = Buffer.from('"subtype":"compact_boundary"');
/** Bytes one read of the search for it takes. */
const STEP_BYTES = 1024 * 1024;

/**
 * Whether the record of `session` holds a compaction within its last `within` bytes. A session
 * that continues it copies what follows its last compaction, so without one so near, the new
 * record would start at or past the bound that the earlier one reached. A record that cannot be
 * read throws, so it is never taken for one without a compaction.
 */
export async function claudeContextCarriable(
  session: { readonly sessionId: string; readonly workingDirectory: string },
  environment: NodeJS.ProcessEnv = process.env,
  within = HOSTED_TRANSCRIPT_BOUND_BYTES,
): Promise<boolean> {
  const handle = await open(claudeTranscriptPath(session, environment), "r");
  try {
    const { size } = await handle.stat();
    const floor = Math.max(0, size - within);
    for (let end = size; end > floor;) {
      const start = Math.max(floor, end - STEP_BYTES);
      if ((await bytesOf(handle, start, end)).includes(COMPACTION)) return true;
      // The next read overlaps this one, so a mark that lies across the two is found.
      end = start === floor ? floor : start + COMPACTION.length - 1;
    }
    return false;
  } finally {
    await handle.close();
  }
}

async function bytesOf(handle: FileHandle, start: number, end: number): Promise<Buffer> {
  const bytes = Buffer.alloc(end - start);
  const { bytesRead } = await handle.read(bytes, 0, bytes.length, start);
  return bytes.subarray(0, bytesRead);
}

interface RecordLine {
  readonly type?: unknown;
  readonly uuid?: unknown;
  readonly timestamp?: unknown;
  readonly sessions?: unknown;
  readonly attachment?: { readonly hookEvent?: unknown } | null;
}

function recordLine(bytes: Buffer): RecordLine {
  try {
    const value: unknown = JSON.parse(bytes.toString("utf8"));
    return typeof value === "object" && value !== null ? value : {};
  } catch {
    return {};
  }
}

const isFork = ({ type, sessions }: RecordLine): boolean =>
  type === "derived-from" &&
  Array.isArray(sessions) &&
  sessions.some((from: { via?: unknown } | null) => from?.via === "fork");

/** What a hook said at a session's start. */
const isStartAnswer = ({ type, attachment }: RecordLine): boolean =>
  type === "attachment" && attachment?.hookEvent === "SessionStart";

const timeOf = ({ timestamp }: RecordLine): number =>
  typeof timestamp === "string" ? Date.parse(timestamp) : Number.NaN;

/**
 * The byte offset at which a transcript's own lines start: 0, or, in one that began as a copy of
 * another session's context, the first line written after its first input. Null for such a copy
 * that does not say when its first input came, so nobody takes the other session's words for its
 * own. Rejects when the transcript cannot be opened.
 *
 * Claude Code 2.1.358 writes a copy's file at its first input: lines about the session, among them
 * `derived-from` with `fork`, then a `queue-operation` with the input's time, then the copied lines
 * with the times they were first written, then what the hooks of its own start said, whose time is
 * before the input's, then the input. Its terminal interface queues nothing.
 */
export async function claudeOwnLinesStart(path: string): Promise<number | null> {
  // The line reader finds no lines in a file it cannot open; here that must not read as a start.
  await access(path, constants.R_OK);
  let copied = false;
  let begun = Number.NaN;
  let end = 0;
  // Where the hooks' answers to a start began, while nothing else came after them.
  let answers: number | null = null;
  for await (const { start, length, bytes } of transcriptLines(path, 0, MAX_LINE_BYTES)) {
    end = start + length;
    if (bytes === undefined) continue;
    const line = recordLine(bytes);
    if (isFork(line)) copied = true;
    else if (line.type === "queue-operation" && Number.isNaN(begun)) begun = timeOf(line);
    if (typeof line.uuid !== "string") continue;
    if (!copied) return 0;
    if (Number.isNaN(begun)) return null;
    if (timeOf(line) >= begun) return answers ?? start;
    answers = isStartAnswer(line) ? (answers ?? start) : null;
  }
  if (!copied) return 0;
  return Number.isNaN(begun) ? null : (answers ?? end);
}
