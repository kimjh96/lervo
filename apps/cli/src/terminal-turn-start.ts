// Where a turn's words start and when it opened, read from the markers of its prompts alone
// (ADR-0744, "A prompt inside a turn keeps the turn's range").
import { resolve } from "node:path";

import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import { newTranscriptStart, type TranscriptPosition } from "@lervo/repository-knowledge-runtime";

import type { OpenTerminalTurn } from "./terminal-open-turns.js";

/**
 * Where a new prompt's turn is judged from (ADR-0744, "A prompt inside a turn keeps the turn's
 * range"). No `Stop` closed `previous`, so its words were never judged: the new marker keeps where
 * the judgment of `previous` would have started, while both read the same transcript file and it
 * starts no later than `transcript`. A `previous` opened before its transcript existed, as at a
 * session's first prompt, started at `created` in the file now at that path. Otherwise the new
 * turn starts at its own prompt.
 */
async function carriedJudgeFrom(
  provider: TerminalIntegrationProvider,
  previous: OpenTerminalTurn | null,
  transcript: TranscriptPosition | null | undefined,
  created: number | null,
): Promise<TranscriptPosition | undefined> {
  if (transcript === null || transcript === undefined) return undefined;
  const start =
    previous?.judgeFrom ??
    previous?.transcript ??
    (previous?.transcriptAbsent !== undefined &&
    created !== null &&
    resolve(transcript.path) === previous.transcriptAbsent
      ? ((await newTranscriptStart(provider, transcript, created)) ?? undefined)
      : undefined);
  if (
    start === undefined ||
    start.path !== transcript.path ||
    start.device !== transcript.device ||
    start.inode !== transcript.inode ||
    start.offset >= transcript.offset
  )
    return undefined;
  return start;
}

/**
 * What a new prompt's marker keeps of an unclosed `previous`: where it is judged from
 * ({@link carriedJudgeFrom}), and, unless its `Stop` came (`stopped`), when it opened, because this
 * prompt then came inside it: its words and its changes start together. A turn its first `Stop` held
 * goes on, so a prompt inside it keeps when it opened (`heldSince`), and nothing of `previous`: that
 * `Stop` read the words before it, whether or not it has removed the marker yet.
 */
export async function carriedTurnStart(
  provider: TerminalIntegrationProvider,
  previous: OpenTerminalTurn | null,
  transcript: TranscriptPosition | null | undefined,
  stopped: boolean,
  heldSince: string | null,
  created: number | null,
): Promise<Pick<OpenTerminalTurn, "judgeFrom" | "turnOpenedAt">> {
  if (heldSince !== null) return { turnOpenedAt: heldSince };
  const judgeFrom = await carriedJudgeFrom(provider, previous, transcript, created);
  if (previous === null || judgeFrom === undefined) return {};
  if (stopped) return { judgeFrom };
  return { judgeFrom, turnOpenedAt: previous.turnOpenedAt ?? previous.openedAt };
}

/**
 * Where the closing turn's transcript range starts: the position recorded at its prompt, or the
 * `created` start of a transcript that did not exist at that prompt and now exists at the same path.
 */
export async function openTurnTranscriptStart(
  provider: TerminalIntegrationProvider,
  marker: OpenTerminalTurn,
  end: TranscriptPosition | null,
  transcriptPath: string | undefined,
  created: number | null,
): Promise<TranscriptPosition | null> {
  if (marker.transcript) return marker.transcript;
  if (
    marker.transcriptAbsent === undefined ||
    end === null ||
    created === null ||
    transcriptPath === undefined ||
    resolve(transcriptPath) !== marker.transcriptAbsent
  )
    return null;
  return newTranscriptStart(provider, end, created);
}

/**
 * Where the turn judgment reads the closing turn from in `transcriptPath`: where a turn this
 * marker replaced started (`judgeFrom`), the position recorded at its prompt, or the `created` start
 * of a transcript that did not exist at that prompt, as at a session's first prompt, and that the
 * `Stop` names at the same path. Undefined when the marker gives no start in that transcript.
 */
export function openTurnJudgmentOffset(
  marker: OpenTerminalTurn | null,
  transcriptPath: string | undefined,
  created: number | null,
): number | undefined {
  const recorded = marker?.judgeFrom ?? marker?.transcript ?? undefined;
  if (recorded !== undefined) return recorded.offset;
  return marker?.transcriptAbsent !== undefined &&
    created !== null &&
    transcriptPath !== undefined &&
    resolve(transcriptPath) === marker.transcriptAbsent
    ? created
    : undefined;
}
