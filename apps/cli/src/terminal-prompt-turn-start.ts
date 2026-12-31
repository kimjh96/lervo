// What the turn a prompt opens keeps of the turn its session had open, read from the records of
// stopped and held turns and from the transcript (ADR-0744).
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";
import type { TranscriptPosition } from "@lervo/repository-knowledge-runtime";

import { takeHeldTurn } from "./terminal-held-turns.js";
import type { UnmanagedTerminalCoordinates } from "./terminal-hook-contract.js";
import type { OpenTerminalTurn } from "./terminal-open-turns.js";
import { heldTurnUnread, stoppedTurnUnread } from "./terminal-stopped-turn-notices.js";
import { turnHasStopped } from "./terminal-stopped-turns.js";
import { carriedTurnStart } from "./terminal-turn-start.js";
import { createdTranscriptStart } from "./transcript-own-start.js";

/** The prompt that opens the turn. */
interface TurnPrompt {
  root: string;
  provider: TerminalIntegrationProvider;
  coordinates: Pick<UnmanagedTerminalCoordinates, "providerSessionDigest">;
  occurredAt: string;
  transcript?: TranscriptPosition | null;
  stderr?: (message: string) => void;
}

/** What the new turn's marker keeps of `previous`, the turn its session still had open. */
export async function promptTurnStart(
  previous: OpenTerminalTurn | null,
  prompt: TurnPrompt,
): ReturnType<typeof carriedTurnStart> {
  return carriedTurnStart(
    prompt.provider,
    previous,
    prompt.transcript,
    previous !== null && (await stoppedBefore(prompt, previous.contextEventId)),
    await heldTurnOpenedAt(prompt),
    await createdTranscriptStart(prompt.provider, previous, prompt.transcript?.path),
  );
}

/**
 * Whether the first `Stop` of the turn before this prompt came. When that cannot be read, the prompt
 * starts a turn of its own, as it did before this was recorded, and the error output says so.
 */
function stoppedBefore(prompt: TurnPrompt, contextEventId: string): Promise<boolean> {
  return turnHasStopped(prompt.root, contextEventId).catch((error: unknown) => {
    prompt.stderr?.(`${stoppedTurnUnread(error)}\n`);
    return true;
  });
}

/**
 * When the turn this prompt came inside of opened, if its first `Stop` held it and it has not ended.
 * When that cannot be read, the prompt starts a turn of its own, and the error output says so.
 */
function heldTurnOpenedAt(prompt: TurnPrompt): Promise<string | null> {
  return takeHeldTurn(
    prompt.root,
    prompt.coordinates.providerSessionDigest,
    new Date(prompt.occurredAt),
  ).catch((error: unknown) => {
    prompt.stderr?.(`${heldTurnUnread(error)}\n`);
    return null;
  });
}
