// Where a session's own lines start in its transcript. A session that starts with the context of
// the one it continues begins with a copy of that one's lines (ADR-1168), which are no part of its
// first turn.
import { messageText } from "@lervo/message-catalog";
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { codedFailureMessage } from "./terminal-coded-message.js";
import { knowledgeReading } from "./terminal-knowledge-reading.js";
import type { OpenTerminalTurn } from "./terminal-open-turns.js";

/** Said when a transcript's own start could not be read, with the read's own code. */
const OWN_START_UNREADABLE = "transcript_own_start_unreadable";

/**
 * The byte offset at which the transcript at `path` holds the session's own lines. Null when the
 * transcript cannot say, and, after a line on the hook's error output, when it could not be read:
 * the turn's start is then unknown to whoever asks.
 */
export async function transcriptOwnStart(
  provider: TerminalIntegrationProvider,
  path: string,
  warn: (line: string) => void = (line) => process.stderr.write(line),
): Promise<number | null> {
  const reading = knowledgeReading(provider);
  if (reading?.ownLinesStart === undefined) return 0;
  try {
    return await reading.ownLinesStart(path);
  } catch (error) {
    warn(
      codedFailureMessage(OWN_START_UNREADABLE, [], messageText("turn.ownStartUnread", {}), error),
    );
    return null;
  }
}

/**
 * Where a turn whose transcript did not exist at its prompt starts in the transcript that is now at
 * `path`. Null when that is not known, and when the marker needs none: it names a position, or no
 * absent transcript, so nothing is read.
 */
export async function createdTranscriptStart(
  provider: TerminalIntegrationProvider,
  marker: Pick<OpenTerminalTurn, "transcript" | "judgeFrom" | "transcriptAbsent"> | null,
  path: string | undefined,
): Promise<number | null> {
  if (marker?.transcriptAbsent === undefined || path === undefined) return null;
  return marker.transcript || marker.judgeFrom ? null : transcriptOwnStart(provider, path);
}
