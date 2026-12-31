// The agent's messages of the turn a `Stop` ends, from the provider's transcript (pli_b1b8f789).
// A turn held by a `Stop` hook keeps talking, and the turn end judges the names of every message
// it published (names spec); the hand-off check at `Stop` reads them the same way. The range starts
// where this prompt's marker says its turn starts, the same prompt whose context sets the check's
// `since`, or, for a turn without a marker, at the line of its prompt (pli_95cff379), and the
// provider's adapter reads the words (ADR-0738's `turnMessages`).
import { resolve } from "node:path";

import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import { readTurnTranscript } from "@lervo/repository-knowledge-runtime";

import { terminalProviderSessionDigest } from "./terminal-event-coordinates.js";
import { knowledgeReading } from "./terminal-knowledge-reading.js";
import { sessionOpenTerminalTurn, type OpenTerminalTurn } from "./terminal-open-turns.js";
import { transcriptOwnStart } from "./transcript-own-start.js";
import { turnPromptStart } from "./turn-prompt-start.js";

export interface TurnTextsInput {
  readonly root: string;
  readonly provider: TerminalIntegrationProvider;
  readonly providerSessionId: string;
  /** The transcript the provider gave `Stop`; the marker's when it gave none. */
  readonly transcriptPath?: string | undefined;
}

/**
 * Where the turn starts in its transcript: where the turn this prompt came inside of started
 * (`judgeFrom`), the marker's position, or the session's first own
 * line in a transcript the provider created during the turn, as for a session's first prompt
 * (`transcriptAbsent`).
 */
async function turnStart(
  provider: TerminalIntegrationProvider,
  marker: OpenTerminalTurn,
  transcriptPath: string | undefined,
): Promise<{ path: string; offset: number } | null> {
  const inside = marker.turnOpenedAt === undefined ? undefined : marker.judgeFrom;
  const recorded = inside ?? marker.transcript;
  if (recorded) return recorded;
  const created = marker.transcriptAbsent;
  if (created === undefined || transcriptPath === undefined) return null;
  if (resolve(transcriptPath) !== created) return null;
  const offset = await transcriptOwnStart(provider, created);
  return offset === null ? null : { path: created, offset };
}

/**
 * Where a turn without a marker starts: the line of the prompt that started it, in the transcript
 * the provider gave `Stop` ({@link turnPromptStart}).
 */
async function promptStart(
  input: TurnTextsInput,
): Promise<{ path: string; offset: number } | null> {
  if (input.transcriptPath === undefined) return null;
  const offset = await turnPromptStart(input.provider, input.transcriptPath);
  return offset === null ? null : { path: input.transcriptPath, offset };
}

/**
 * Each text message of the turn, oldest first; null when the provider's adapter reads no turn
 * messages, the turn has neither a marker with a start in its transcript nor a prompt found in
 * it, or the range cannot be read.
 */
export async function turnTextsAtStop(input: TurnTextsInput): Promise<readonly string[] | null> {
  const reading = knowledgeReading(input.provider);
  const turnMessages = reading?.turnMessages;
  if (reading === null || turnMessages === undefined) return null;
  const marker = await sessionOpenTerminalTurn(
    input.root,
    terminalProviderSessionDigest(input.provider, input.providerSessionId),
  );
  const start =
    marker === null
      ? await promptStart(input)
      : await turnStart(input.provider, marker, input.transcriptPath);
  if (start === null) return null;
  const read = await readTurnTranscript(reading, input.transcriptPath ?? start.path, start.offset);
  if (read === null) return null;
  return turnMessages(read.lines).flatMap((entry) => (entry.kind === "text" ? [entry.text] : []));
}
