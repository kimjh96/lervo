// What a `Stop` answers before the turn is recorded: the conversation's reconciliation (Lervo ADE
// coordination, "Reconciliation") and the agent's commitment gate (ADR-0696 part 1). Either one's
// block refuses the turn; an allowed turn may carry the gate's `systemMessage`.
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { reconcileAtStop } from "./conversation-turn-reconciliation.js";
import { gateCommitmentsAtStop, type CommitmentGateAnswer } from "./terminal-commitment-gate.js";
import { recordCachedBaseTurnAtStop } from "./terminal-cached-base-turn-record.js";
import type { TerminalStageObservationPort } from "./terminal-stage-observation.js";
import { stopAnswer } from "./terminal-stop-answer.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import {
  PROPOSAL_GATE_STOP_MS,
  proposalGateWithin,
  proposalStopAnswer,
} from "./terminal-proposal-gate.js";
import type { CliIo } from "./types.js";

/**
 * A Stop whose turn prepared no context (ADR-0669). A turn answered from the cached base gets its
 * record, and the interrupted turn it ended is settled, in one transaction; a failure loses only
 * those records, never the Stop's answer.
 */
export async function answerStopWithoutContext(
  timing: TerminalStageObservationPort,
  io: CliIo,
  answer: CommitmentGateAnswer,
  turn: Parameters<typeof recordCachedBaseTurnAtStop>[0],
): Promise<number> {
  await timing
    .measure("event_commit", () => recordCachedBaseTurnAtStop(turn))
    .catch(() => undefined);
  io.stdout(stopAnswer(answer.blockReason, answer.systemMessage));
  return 0;
}

/**
 * The `Stop` gate on the agent's commitments (ADR-0696 part 1), joined with the conversation's
 * reconciliation: either one's block refuses the turn, and both reasons are given. A turn they let
 * end then meets the proposal gate (ADR-0687), in that fixed order (terminal-proposal-gate.ts).
 */
export async function gateStop(
  input: { readonly providerSessionId: string; readonly providerTurnId: string | null },
  provider: TerminalIntegrationProvider,
  roots: { evidenceRoot: string; executionRoot: string },
  conversationBlockReason: string | null,
): Promise<CommitmentGateAnswer> {
  const gate = await gateCommitmentsAtStop({
    root: roots.evidenceRoot,
    executionRoot: roots.executionRoot,
    provider,
    providerSessionId: input.providerSessionId,
    providerTurnId: input.providerTurnId,
    environment: process.env,
    now: new Date(),
  });
  const reasons = [conversationBlockReason, gate.blockReason].filter((reason) => reason !== null);
  if (reasons.length > 0) return { blockReason: reasons.join("\n\n"), systemMessage: null };
  // ADR-0687: a turn the other gates let end is offered the proposals its staged change touches.
  const now = new Date();
  const proposals = await proposalGateWithin(performance.now() + PROPOSAL_GATE_STOP_MS, {
    ...roots,
    provider,
    providerSessionId: input.providerSessionId,
    now,
  });
  return proposalStopAnswer(proposals, gate.systemMessage);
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
 * second run lets the turn end, and a conversation's remaining conflicts become unresolved; the
 * commitment gate may still refuse, up to its bound.
 */
export async function answerReenteredStop(
  input: { readonly providerSessionId: string; readonly providerTurnId: string | null },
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
