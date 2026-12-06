// What a `Stop` answers before the turn is recorded. Only the conversation's reconciliation (Lervo
// ADE coordination, "Reconciliation"), a name no work backs (text-handoff-stop.ts), next steps the
// turn did not name (next-steps-stop.ts, ADR-0731), and living documents the turn's own change left
// suspect (ADR-0716) may refuse the end of a turn, together and once: neither work an agent holds
// nor a stored proposal does (ADR-0700).
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { reconcileAtStop } from "./conversation-turn-reconciliation.js";
import { recordCachedBaseTurnAtStop } from "./terminal-cached-base-turn-record.js";
import {
  freshnessBlockAtStop,
  settleFreshnessAtReenteredStop,
} from "./terminal-freshness-turn-end.js";
import type { ParsedTerminalHookInput } from "./terminal-hook-contract.js";
import type { TerminalStageObservationPort } from "./terminal-stage-observation.js";
import { stopAnswer } from "./terminal-stop-answer.js";
import { TEXT_HANDOFF_CHECK_MS, textHandoffAtStop } from "./text-handoff-stop.js";
import { NEXT_STEPS_CHECK_MS, nextStepsAtStop } from "./next-steps-stop.js";
import type { CliIo } from "./types.js";
import { endTurnRuleChecksAtStop } from "./terminal-turn-rules-record.js";

/**
 * A Stop whose turn prepared no context (ADR-0669). A turn answered from the cached base gets its
 * record, and the interrupted turn it ended is settled, in one transaction; a failure loses only
 * those records, never the Stop's answer.
 */
export async function answerStopWithoutContext(
  timing: TerminalStageObservationPort,
  io: CliIo,
  blockReason: string | null,
  turn: Parameters<typeof recordCachedBaseTurnAtStop>[0],
): Promise<number> {
  await timing
    .measure("event_commit", () => recordCachedBaseTurnAtStop(turn))
    .catch(() => undefined);
  // pli_c15a8772: the turn's rule checks end; the next observer records them.
  await endTurnRuleChecksAtStop({
    workingDirectory: io.cwd,
    provider: turn.provider,
    providerSessionId: turn.providerSessionId,
  });
  io.stdout(stopAnswer(blockReason));
  return 0;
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
 * The first `Stop`'s block: the reconciliation's reason, the names in the turn's last message
 * that no work change of the turn reached (pli_e3e1ed02), and the living documents the turn's own
 * change left suspect (ADR-0716), in one answer; null to let the turn end. The turn starts when
 * its prompt's context was prepared; a turn without one, or a call without the session's
 * checkout, is not checked for documents.
 */
export async function stopBlockReason(
  reconciliationBlock: string | null,
  root: string,
  provider: TerminalIntegrationProvider,
  input: Pick<ParsedTerminalHookInput, "providerSessionId" | "lastAssistantMessage">,
  expectation: { readonly preparedAt: string; readonly observationId: string } | null,
  /** The session's checkout, where the turn end checks documents; absent checks none. */
  io?: Pick<CliIo, "cwd">,
): Promise<string | null> {
  const handoffBlock = await textHandoffAtStop({
    root,
    provider,
    providerSessionId: input.providerSessionId,
    text: input.lastAssistantMessage,
    since: expectation?.preparedAt ?? null,
    deadline: performance.now() + TEXT_HANDOFF_CHECK_MS,
  });
  const freshnessBlock =
    expectation === null || io === undefined
      ? null
      : await freshnessBlockAtStop({
          workingDirectory: io.cwd,
          providerSessionId: input.providerSessionId,
          observationId: expectation.observationId,
          turnStartedAt: new Date(expectation.preparedAt),
          now: new Date(),
        });
  // pli_a0cabb24: every turn names the records behind its next steps, or none.
  const nextBlock = await nextStepsAtStop({
    root,
    provider,
    providerSessionId: input.providerSessionId,
    since: expectation?.preparedAt ?? null,
    deadline: performance.now() + NEXT_STEPS_CHECK_MS,
  });
  const blocks = [reconciliationBlock, handoffBlock, nextBlock, freshnessBlock].filter(
    (reason) => reason !== null,
  );
  return blocks.length === 0 ? null : blocks.join("\n\n");
}

/**
 * A `Stop` that follows one which blocked in the same turn (`stop_hook_active`). Reconciliation's
 * second run lets the turn end, and a conversation's remaining conflicts become unresolved.
 */
export async function answerReenteredStop(
  input: { readonly providerSessionId: string },
  provider: TerminalIntegrationProvider,
  io: CliIo,
  startedAt: number,
): Promise<number> {
  await reconcileStop(input, provider, io.cwd, startedAt, true);
  // pli_c15a8772: what the turn wrote after its first Stop sent it back ends with it.
  await endTurnRuleChecksAtStop({
    workingDirectory: io.cwd,
    provider,
    providerSessionId: input.providerSessionId,
  });
  // ADR-0716: the turn ends; suspicions its first Stop listed stay with its work as unresolved.
  await settleFreshnessAtReenteredStop({
    workingDirectory: io.cwd,
    providerSessionId: input.providerSessionId,
    now: new Date(),
  });
  io.stdout(stopAnswer(null));
  return 0;
}
