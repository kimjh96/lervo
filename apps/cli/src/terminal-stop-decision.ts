// What a `Stop` answers before the turn is recorded. Only the conversation's reconciliation (Lervo
// ADE coordination, "Reconciliation") and a name no work backs (text-handoff-stop.ts) may refuse
// the end of a turn, each once: neither work an agent holds nor a stored proposal does (ADR-0700).
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import { reconcileAtStop } from "./conversation-turn-reconciliation.js";
import { recordCachedBaseTurnAtStop } from "./terminal-cached-base-turn-record.js";
import type { ParsedTerminalHookInput } from "./terminal-hook-contract.js";
import type { TerminalStageObservationPort } from "./terminal-stage-observation.js";
import { stopAnswer } from "./terminal-stop-answer.js";
import { TEXT_HANDOFF_CHECK_MS, textHandoffAtStop } from "./text-handoff-stop.js";
import type { CliIo } from "./types.js";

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
 * The first `Stop`'s block: the reconciliation's reason, and the names in the turn's last message
 * that no work change of the turn reached (pli_e3e1ed02), in one answer; null to let the turn end.
 * The turn starts when its prompt's context was prepared, when one was.
 */
export async function withTextHandoffBlock(
  reconciliationBlock: string | null,
  root: string,
  provider: TerminalIntegrationProvider,
  input: Pick<ParsedTerminalHookInput, "providerSessionId" | "lastAssistantMessage">,
  expectation: { readonly preparedAt: string } | null,
): Promise<string | null> {
  const handoffBlock = await textHandoffAtStop({
    root,
    provider,
    providerSessionId: input.providerSessionId,
    text: input.lastAssistantMessage,
    since: expectation?.preparedAt ?? null,
    deadline: performance.now() + TEXT_HANDOFF_CHECK_MS,
  });
  const blocks = [reconciliationBlock, handoffBlock].filter((reason) => reason !== null);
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
  io.stdout(stopAnswer(null));
  return 0;
}
