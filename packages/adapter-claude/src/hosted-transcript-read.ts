// Reads Claude Code's transcript of a session into the items the native conversation shows: whole,
// from a time, or from a mark an earlier read left, so a read of a long session costs what came
// after the mark (rule_e340d7b8, ADR-0824).
import type { HostedTranscriptItem } from "@lervo/adapter-contract";

import { claudeOwnLinesStart } from "./hosted-session-continuation.js";
import { claudeTranscriptPath } from "./hosted-session-record.js";
import { ClaudeTranscriptDecoder } from "./hosted-transcript.js";
import {
  MAX_LINE_BYTES,
  MAX_LINE_CHARACTERS,
  type TranscriptLine,
  transcriptBytesAt,
  transcriptLines,
} from "./hosted-transcript-lines.js";
import {
  type CheckedLine,
  checkedEnd,
  decodeMark,
  encodeMark,
  endHolds,
  type LinePlace,
  lineCheck,
  MAX_MARK_CALLS,
} from "./hosted-transcript-mark.js";
import { transcriptStartSince } from "./hosted-transcript-start.js";

interface ClaudeSession {
  readonly sessionId: string;
  readonly workingDirectory: string;
}

/**
 * The session's transcript items, oldest first; none when Claude Code kept no transcript. With
 * `sinceMs`, the read starts at the last line recorded well before it, so items older than that may
 * be left out and the read costs what came since. A whole read marks where a later read may resume
 * ({@link HostedTranscriptItem.resumeAfter}); a read from a time marks nothing, since the calls made
 * before its start are unknown to it. Lines copied from the session this one continues are left out:
 * the conversation already holds them from there (ADR-1168). A transcript that cannot say where its
 * own lines start is read whole. Rejects when Claude Code kept one that cannot be opened.
 */
export async function* readClaudeTranscript(
  session: ClaudeSession & { readonly sinceMs?: number },
  environment: NodeJS.ProcessEnv = process.env,
): AsyncGenerator<HostedTranscriptItem> {
  const path = claudeTranscriptPath(session, environment);
  let own: number;
  try {
    own = (await claudeOwnLinesStart(path)) ?? 0;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const start =
    session.sinceMs === undefined
      ? own
      : Math.max(own, await transcriptStartSince(path, session.sinceMs, MAX_LINE_CHARACTERS));
  const lines = transcriptLines(path, start, MAX_LINE_BYTES);
  yield* decoded(lines, new ClaudeTranscriptDecoder(), session.sinceMs === undefined);
}

/**
 * The session's items after the mark `after`, or null when the mark no longer names a point of the
 * transcript: the line it resumes after is gone or changed, or a call it carries is no longer on
 * its line.
 */
export async function resumeClaudeTranscript(
  session: ClaudeSession & { readonly after: string },
  environment: NodeJS.ProcessEnv = process.env,
): Promise<AsyncIterable<HostedTranscriptItem> | null> {
  const mark = decodeMark(session.after);
  if (mark === null) return null;
  const path = claudeTranscriptPath(session, environment);
  // The calls a mark carries, by the line that made them, so each line is read once.
  const byLine = new Map<number, { line: CheckedLine; ids: string[] }>();
  for (const { id, line } of mark.calls) {
    const group = byLine.get(line.start) ?? { line, ids: [] };
    group.ids.push(id);
    byLine.set(line.start, group);
  }
  const groups = [...byLine.values()];
  // The checked end of every line it names first: a mark whose lines no longer end so is found lost
  // before any line is read whole.
  const named = [mark.line, ...groups.map(({ line }) => line)];
  const ends = await transcriptBytesAt(path, named.map(checkedEnd));
  if (ends === null || !named.every((line, index) => endHolds(line, ends[index] as Buffer)))
    return null;
  const callLines = await transcriptBytesAt(
    path,
    groups.map(({ line }) => line),
  );
  if (callLines === null) return null;
  const decoder = new ClaudeTranscriptDecoder();
  for (const [index, { line: place, ids }] of groups.entries())
    if (!decoder.recall((callLines[index] as Buffer).toString("utf8"), ids, place)) return null;
  // The file held the mark's lines just now; one gone before the first item reads as ended.
  return decoded(
    transcriptLines(path, mark.line.start + mark.line.length, MAX_LINE_BYTES),
    decoder,
    true,
  );
}

/**
 * The items of `lines`. With `marking`, the last item of a whole line after which the decoder holds
 * nothing but calls a mark can carry says where a read may resume.
 */
async function* decoded(
  lines: AsyncIterable<TranscriptLine>,
  decoder: ClaudeTranscriptDecoder,
  marking: boolean,
): AsyncGenerator<HostedTranscriptItem> {
  for await (const line of lines) {
    if (line.bytes === undefined) continue;
    // Only a whole line may be named by a mark, and a read that marks nothing names none.
    const place = marking && line.whole ? placeOf(line.start, line.length, line.bytes) : undefined;
    const items = decoder.line(line.bytes.toString("utf8"), place);
    if (items.length === 0) continue;
    const resumeAfter = place === undefined ? undefined : markAfter(decoder, place);
    if (resumeAfter === undefined) {
      yield* items;
      continue;
    }
    yield* items.slice(0, -1);
    yield { ...(items.at(-1) as HostedTranscriptItem), resumeAfter };
  }
  yield* decoder.end();
}

function markAfter(decoder: ClaudeTranscriptDecoder, place: LinePlace): string | undefined {
  const calls = decoder.pending();
  if (calls === null || calls.length > MAX_MARK_CALLS) return undefined;
  return encodeMark({ line: place(), calls });
}

/**
 * The place of a whole line: its check is taken once, when the decoder records a call the line
 * makes or a mark names the line, and a line neither asks for is never hashed.
 */
function placeOf(start: number, length: number, bytes: Buffer): LinePlace {
  let checked: CheckedLine | undefined;
  return () => (checked ??= { start, length, check: lineCheck(bytes) });
}
