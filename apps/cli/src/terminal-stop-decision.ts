// What a `Stop` answers before the turn is recorded. Only the conversation's reconciliation (Lervo
// ADE coordination, "Reconciliation"), a name no work backs (text-handoff-stop.ts), next steps the
// turn did not name (next-steps-stop.ts, ADR-0731), a merge that left the turn's record without its
// commit (merge-result-stop.ts, ADR-0748), and living documents the turn's own change left
// suspect (ADR-0716), and owner rules the turn broke (turn-judgment-stop.ts, ADR-0738) may refuse
// the end of a turn, together and once: neither work an agent holds nor a stored proposal does
// (ADR-0700).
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
import { MERGE_RESULT_CHECK_MS, mergeResultAtStop } from "./merge-result-stop.js";
import type { CliIo } from "./types.js";
import { endTurnRuleChecksAtStop } from "./terminal-turn-rules-record.js";
import { resolveTerminalRoots } from "./terminal-roots.js";
import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";
import { defaultTurnJudgmentStopPorts } from "./turn-judgment-ports.js";
import { turnJudgmentAtReenteredStop } from "./turn-judgment-after-hold.js";

/**
 * A Stop whose turn prepared no context (ADR-0669). A turn answered from the cached base gets its
 * record, and the interrupted turn it ended is settled, in one transaction; a failure loses only
 * those records, never the Stop's answer.
 */
export async function answerStopWithoutContext(
  timing: TerminalStageObservationPort,
  io: CliIo,
  /** The whole block, once the turn's judgment is in (ADR-0738). */
  blockReason: Promise<string | null>,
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
  io.stdout(stopAnswer(await blockReason));
  return 0;
}

/**
 * Said once when a check of the turn's records holds it: the message the agent ended with is
 * already shown, and the calls it records now carry it, named or not, as the provider reports the
 * answer it ended (`callWords` in room-turn.ts). Until pli_f04ac257 each check told the agent to
 * end with the same message, so the conversation showed it twice. A rule the turn broke may still
 * ask for the message written again (turn-judgment-hold-text.ts).
 */
export const HELD_MESSAGE_SHOWN =
  "Your last message is already shown, and work you hand over now carries it with the turn's other messages that name an agent with `@`, so do not write it again: end with nothing more, or with one short line on what you recorded.";

/** The blocks of the checks of the turn's records, with {@link HELD_MESSAGE_SHOWN} once. */
export function recordBlocks(...reasons: readonly (string | null)[]): string | null {
  const blocks = joinStopBlocks(...reasons);
  return blocks === null ? null : `${blocks}\n\n${HELD_MESSAGE_SHOWN}`;
}

/** The reasons of the turn-end checks that keep the turn open, in one answer; null when none. */
export function joinStopBlocks(...reasons: readonly (string | null)[]): string | null {
  const blocks = reasons.filter((reason) => reason !== null);
  return blocks.length === 0 ? null : blocks.join("\n\n");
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
 * The first `Stop`'s block: the reconciliation's reason, the names in the turn's messages that
 * no work change of the turn reached (pli_e3e1ed02, pli_b1b8f789), and the living documents the turn's own
 * change left suspect (ADR-0716), in one answer; null to let the turn end. The turn starts when
 * its prompt's context was prepared; a turn without one, or a call without the session's
 * checkout, is not checked for documents.
 */
export async function stopBlockReason(
  reconciliationBlock: string | null,
  root: string,
  provider: TerminalIntegrationProvider,
  input: Pick<
    ParsedTerminalHookInput,
    "providerSessionId" | "lastAssistantMessage" | "transcriptPath"
  >,
  expectation: { readonly preparedAt: string; readonly observationId: string } | null,
  /** The session's checkout, where the turn end checks documents; absent checks none. */
  io?: Pick<CliIo, "cwd">,
): Promise<string | null> {
  const handoffBlock = await textHandoffAtStop({
    root,
    provider,
    providerSessionId: input.providerSessionId,
    text: input.lastAssistantMessage,
    transcriptPath: input.transcriptPath,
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
  // ADR-0748: a merge the turn ran leaves no record it is for without the merge commit.
  const mergeBlock = await mergeResultAtStop({
    root,
    provider,
    providerSessionId: input.providerSessionId,
    ...(input.transcriptPath === undefined ? {} : { transcriptPath: input.transcriptPath }),
    workingDirectory: io?.cwd ?? root,
    deadline: performance.now() + MERGE_RESULT_CHECK_MS,
  });
  return joinStopBlocks(
    reconciliationBlock,
    recordBlocks(handoffBlock, nextBlock, mergeBlock),
    freshnessBlock,
  );
}

/**
 * A `Stop` that follows one which blocked in the same turn (`stop_hook_active`). Reconciliation's
 * second run lets the turn end, and a conversation's remaining conflicts become unresolved.
 */
export async function answerReenteredStop(
  input: Pick<
    ParsedTerminalHookInput,
    "providerSessionId" | "lastAssistantMessage" | "transcriptPath"
  >,
  provider: TerminalIntegrationProvider,
  io: CliIo,
  startedAt: number,
  /** The provider call of the turn's judgment (ADR-0738); without it nothing is judged. */
  openTurnJudgmentAsk?: OpenTurnJudgmentAsk,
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
  // ADR-0738: what the turn wrote after its first Stop is judged and recorded, never held again.
  if (openTurnJudgmentAsk !== undefined)
    await judgmentAtReenteredStop(input, provider, io, startedAt, openTurnJudgmentAsk);
  io.stdout(stopAnswer(null));
  return 0;
}

async function judgmentAtReenteredStop(
  input: Pick<
    ParsedTerminalHookInput,
    "providerSessionId" | "lastAssistantMessage" | "transcriptPath"
  >,
  provider: TerminalIntegrationProvider,
  io: CliIo,
  startedAt: number,
  openAsk: OpenTurnJudgmentAsk,
): Promise<void> {
  const roots = await resolveTerminalRoots(io.cwd).catch(() => null);
  if (roots === null) return;
  await turnJudgmentAtReenteredStop(
    {
      evidenceRoot: roots.evidenceRoot,
      executionRoot: roots.executionRoot,
      provider,
      providerSessionId: input.providerSessionId,
      lastAssistantMessage: input.lastAssistantMessage ?? null,
      ...(input.transcriptPath === undefined ? {} : { transcriptPath: input.transcriptPath }),
      startedAt,
    },
    { ...defaultTurnJudgmentStopPorts, openAsk },
  );
}
