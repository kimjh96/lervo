// What a `Stop` answers before the turn is recorded: the conversation's reconciliation (Lervo ADE
// coordination, "Reconciliation"), then the knowledge proposals a staged change touches (ADR-0687).
// Work an agent holds never refuses the end of a turn (ADR-0700).
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { reconcileAtStop } from "./conversation-turn-reconciliation.js";
import { recordCachedBaseTurnAtStop } from "./terminal-cached-base-turn-record.js";
import type { TerminalStageObservationPort } from "./terminal-stage-observation.js";
import { stopAnswer } from "./terminal-stop-answer.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import {
  PROPOSAL_GATE_MS,
  proposalGateWithin,
  proposalStopAnswer,
} from "./terminal-proposal-gate.js";
import type { CliIo } from "./types.js";

/** A `Stop`'s answer: the refusal the provider gives the model, or what an allowed end shows. */
export interface StopAnswer {
  readonly blockReason: string | null;
  readonly systemMessage: string | null;
}

/**
 * A Stop whose turn prepared no context (ADR-0669). A turn answered from the cached base gets its
 * record, and the interrupted turn it ended is settled, in one transaction; a failure loses only
 * those records, never the Stop's answer.
 */
export async function answerStopWithoutContext(
  timing: TerminalStageObservationPort,
  io: CliIo,
  answer: StopAnswer,
  turn: Parameters<typeof recordCachedBaseTurnAtStop>[0],
): Promise<number> {
  await timing
    .measure("event_commit", () => recordCachedBaseTurnAtStop(turn))
    .catch(() => undefined);
  io.stdout(stopAnswer(answer.blockReason, answer.systemMessage));
  return 0;
}

/**
 * The conversation's reconciliation, and for a turn it lets end, the proposal gate (ADR-0687), in
 * that fixed order (terminal-proposal-gate.ts).
 */
export async function gateStop(
  input: { readonly providerSessionId: string },
  provider: TerminalIntegrationProvider,
  roots: { evidenceRoot: string; executionRoot: string },
  conversationBlockReason: string | null,
): Promise<StopAnswer> {
  if (conversationBlockReason !== null)
    return { blockReason: conversationBlockReason, systemMessage: null };
  const proposals = await proposalGateWithin(performance.now() + PROPOSAL_GATE_MS, {
    ...roots,
    provider,
    providerSessionId: input.providerSessionId,
    now: new Date(),
  });
  return proposalStopAnswer(proposals);
}

/** A conversation's reconciliation at `Stop`: the block reason, or null to let the turn end. */
export function reconcileStop(
  input: { readonly providerSessionId: string },
  provider: TerminalIntegrationProvider,
  workingDirectory: string,
  startedAt: number,
  stopHookActive: boolean,
): Promise<string | null> {
  return reconcileAtStop({
    providerSessionId: input.providerSessionId,
    provider,
    workingDirectory,
    stopHookActive,
    startedAt,
  });
}

/**
 * A `Stop` that follows one which blocked in the same turn (`stop_hook_active`). Reconciliation's
 * second run lets the turn end, and a conversation's remaining conflicts become unresolved.
 */
export async function answerReenteredStop(
  input: { readonly providerSessionId: string },
  provider: TerminalIntegrationProvider,
  io: CliIo,
  timing: TerminalStageObservationPort,
  startedAt: number,
): Promise<number> {
  await reconcileStop(input, provider, io.cwd, startedAt, true);
  const roots = await resolveTerminalRoots(io.cwd).catch(() => null);
  const gate =
    roots === null
      ? null
      : await timing.measure("lifecycle_inspection", () => gateStop(input, provider, roots, null));
  io.stdout(stopAnswer(gate?.blockReason ?? null, gate?.systemMessage ?? null));
  return 0;
}
