// Reads Claude Code's transcript of a session into the items the native conversation shows: whole,
// from a time, or from a mark an earlier read left, so a read of a long session costs what came
// after the mark (rule_e340d7b8, ADR-0824).
import type { HostedTranscriptItem } from "@lervo/adapter-contract";

import { ClaudeTranscriptDecoder, claudeTranscriptPath } from "./hosted-transcript.js";
import {
  MAX_LINE_BYTES,
  MAX_LINE_CHARACTERS,
  type TranscriptLine,
  type TranscriptLineSpan,
  transcriptBytesAt,
  transcriptLines,
} from "./hosted-transcript-lines.js";
import {
  checkedEnd,
  decodeMark,
  encodeMark,
  endHolds,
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
 * before its start are unknown to it.
 */
export async function* readClaudeTranscript(
  session: ClaudeSession & { readonly sinceMs?: number },
  environment: NodeJS.ProcessEnv = process.env,
): AsyncGenerator<HostedTranscriptItem> {
  const path = claudeTranscriptPath(session, environment);
  const start =
    session.sinceMs === undefined
      ? 0
      : await transcriptStartSince(path, session.sinceMs, MAX_LINE_CHARACTERS);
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
  const byLine = new Map<number, { line: TranscriptLineSpan; ids: string[] }>();
  for (const { id, line } of mark.calls) {
    const group = byLine.get(line.start) ?? { line, ids: [] };
    group.ids.push(id);
    byLine.set(line.start, group);
  }
  const groups = [...byLine.values()];
  // The line's checked end first: a wrong mark is found lost before any call line is read whole.
  const end = await transcriptBytesAt(path, [checkedEnd(mark.line)]);
  if (end === null || !endHolds(mark, end[0] as Buffer)) return null;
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
    const items = decoder.line(line.bytes.toString("utf8"), line);
    if (items.length === 0) continue;
    const resumeAfter = marking && line.whole ? markAfter(decoder, line, line.bytes) : undefined;
    if (resumeAfter === undefined) {
      yield* items;
      continue;
    }
    yield* items.slice(0, -1);
    yield { ...(items.at(-1) as HostedTranscriptItem), resumeAfter };
  }
  yield* decoder.end();
}

function markAfter(
  decoder: ClaudeTranscriptDecoder,
  line: TranscriptLine,
  bytes: Buffer,
): string | undefined {
  const calls = decoder.pending();
  if (calls === null || calls.length > MAX_MARK_CALLS) return undefined;
  return encodeMark({
    line: { start: line.start, length: line.length },
    check: lineCheck(bytes),
    calls,
  });
}
