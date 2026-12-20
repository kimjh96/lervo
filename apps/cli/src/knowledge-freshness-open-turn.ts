// ADR-0716 section 4: the prepared turn a `lervo knowledge freshness confirm` belongs to, read
// from the calling session's open-turn marker, so the confirmation answers the suspicions the
// declaration finds before any `Stop` records them.
import { openProjectStorage } from "@lervo/project-storage";
import type { DocumentFreshnessConfirmationTurn } from "@lervo/repository-knowledge";

import { freshnessConfirmationTurn } from "./terminal-freshness-turn-end.js";
import { queryOpenTerminalTurn } from "./terminal-open-turns.js";

/** The turn the declaration reads: the observation and the time its context was prepared. */
async function preparedTurnOf(
  evidenceRoot: string,
  environment: NodeJS.ProcessEnv,
  now: Date,
): Promise<{ observationId: string; turnStartedAt: Date } | null> {
  const turn = await queryOpenTerminalTurn(evidenceRoot, environment, now);
  if (turn === null) return null;
  const storage = await openProjectStorage(evidenceRoot);
  try {
    const context = storage.events.get(turn.contextEventId);
    if (
      context?.type !== "terminal.context.prepared" ||
      context.actor.kind !== "provider" ||
      context.actor.provider !== turn.provider ||
      typeof context.payload.observationId !== "string"
    )
      return null;
    return {
      observationId: context.payload.observationId,
      turnStartedAt: new Date(context.occurredAt),
    };
  } finally {
    await storage.close();
  }
}

/**
 * The calling session's open turn for a confirmation: undefined when no turn is open or it changed
 * nothing, so only recorded suspicions can be confirmed; a reason when its change cannot be told.
 */
export async function confirmationTurnOf(
  roots: { evidenceRoot: string; executionRoot: string },
  environment: NodeJS.ProcessEnv,
  now: Date,
): Promise<
  DocumentFreshnessConfirmationTurn | "store_unavailable" | "deadline_exceeded" | undefined
> {
  const prepared = await preparedTurnOf(roots.evidenceRoot, environment, now);
  if (prepared === null) return undefined;
  const turn = await freshnessConfirmationTurn({
    workingDirectory: roots.executionRoot,
    ...prepared,
  });
  return turn ?? undefined;
}
