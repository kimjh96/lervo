// What a `Stop` answers before the turn is recorded. Only the conversation's reconciliation (Lervo
// ADE coordination, "Reconciliation"), a name no work backs (text-handoff-stop.ts), next steps the
// turn did not name (next-steps-stop.ts, ADR-0731), living documents the turn's own change left
// suspect (ADR-0716), owner rules the turn broke (turn-judgment-stop.ts, ADR-0738), and told breaks
// of committed text that nothing was said of (written-send-back-delivery.ts, ADR-1020) may refuse
// the end of a turn, together and once: neither work an agent holds nor a stored proposal does
// (ADR-0700). Every block asks for actions only, never the shown message again (ADR-0770).
import {
  documentUnlinkedUnrecordedNotice,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";

import {
  terminalProviderSessionDigest,
  unmanagedTerminalCoordinates,
} from "./terminal-event-coordinates.js";
import { reconcileAtStop } from "./conversation-turn-reconciliation.js";
import {
  cachedBaseTurnNotRecorded,
  recordCachedBaseTurnAtStop,
} from "./terminal-cached-base-turn-record.js";
import { decisionDifferencesAtStop } from "./decision-comparison-checkout.js";
import { decisionStatusAtStop } from "./decision-status-checkout.js";
import {
  freshnessBlockAtStop,
  lookForUnlinkedAtReenteredStop,
  recordUnreadTurnAtReenteredStop,
  settleFreshnessAtReenteredStop,
} from "./terminal-freshness-turn-end.js";
import type { ParsedTerminalHookInput } from "./terminal-hook-contract.js";
import { TERMINAL_HOOK_LIMITS } from "./terminal-hook-limits.js";
import type { TerminalStageObservationPort } from "./terminal-stage-observation.js";
import { answerStop } from "./terminal-stop-answer.js";
import { textHandoffAtStop } from "./text-handoff-stop.js";
import { nextStepsAtStop } from "./next-steps-stop.js";
import type { CliIo } from "./types.js";
import { preparedTerminalTurnExpectation } from "./terminal-turn-observation.js";
import { endTurnRuleChecksAtStop } from "./terminal-turn-rules-stop.js";
import { keepHeldTurn } from "./terminal-held-turns.js";
import { afterHoldUnjudged, heldTurnUnended } from "./terminal-stopped-turn-notices.js";
import { hookCalledAt } from "./terminal-hook-called-at.js";
import { markTurnStopped, turnBeganAt } from "./terminal-open-turns.js";
import { resolveTerminalRoots, terminalRootsWithin } from "./terminal-roots.js";
import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";
import { parkedTurnJudgment } from "./turn-judgment-parking.js";
import { defaultTurnJudgmentStopPorts } from "./turn-judgment-ports.js";
import { turnJudgmentAtReenteredStop } from "./turn-judgment-after-hold.js";
import { uncheckedWrittenBreaks } from "./written-break-words.js";
import { unansweredBreaksAtStop } from "./written-send-back-delivery.js";

/**
 * A Stop whose turn prepared no context (ADR-0669). A turn answered from the cached base gets its
 * record, and the interrupted turn it ended is settled, in one transaction; a failure loses only
 * those records, never the Stop's answer, and the hook's error output says so.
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
    .catch((error: unknown) => io.stderr(cachedBaseTurnNotRecorded(error)));
  // pli_c15a8772: the turn's rule checks end; the next observer records them.
  await endTurnRuleChecksAtStop({
    workingDirectory: io.cwd,
    provider: turn.provider,
    providerSessionId: turn.providerSessionId,
    now: new Date(),
  });
  await answerStop(io, blockReason);
  return 0;
}

/**
 * Said once at the end of every `Stop` block (ADR-0770): a hook holds a turn only after its last
 * message is shown, so no hold of any kind asks for it written again. Work handed over now
 * carries its command's own `--message`, not that answer (pli_50ee5baf).
 * Until pli_f04ac257 each record check told the agent to end with the same message, and until
 * ADR-0770 a broken rule asked for the message written again, so the conversation showed it twice.
 * ADR-0878 asked for no words after the actions, but a provider may give the model no way to end
 * without any: Claude Code asked again for visible output in 125 of 180 held turns, and every one
 * still ended with words (pli_9c3ed322). So it asks for one short line that holds nothing the owner
 * must read, and the adapter marks the answer the hold followed (`answerHeld`, ADR-0985).
 */
export const HELD_MESSAGE_SHOWN =
  "Your last message is already shown and stays the answer the owner and the team read; work you hand over now does not carry it, so say what the called agent needs in the command's own `--message`. Whatever this hold is for, take the actions it names, then end with one short line that says they are done. That line stands below your answer and is not part of it: put nothing in it that the owner must read, and ask the owner what only they can decide with `lervo work ask --to owner`.";

/**
 * The one rule of a `Stop` block (ADR-0770): the reasons of the turn-end checks that keep the turn
 * open, in one answer that ends with {@link HELD_MESSAGE_SHOWN} once; null when none. A reason
 * that already carries it, such as an answer joined before, gives it up, so joining twice says it
 * once.
 */
export function joinStopBlocks(...reasons: readonly (string | null)[]): string | null {
  const blocks = reasons
    .filter((reason) => reason !== null)
    .map((reason) =>
      reason
        .split("\n\n")
        .filter((part) => part !== HELD_MESSAGE_SHOWN)
        .join("\n\n"),
    )
    .filter((reason) => reason.length > 0);
  return blocks.length === 0 ? null : [...blocks, HELD_MESSAGE_SHOWN].join("\n\n");
}

/** A conversation's reconciliation at `Stop`: the block reason, or null to let the turn end. */
export function reconcileStop(
  input: { readonly providerSessionId: string },
  provider: TerminalIntegrationProvider,
  io: Pick<CliIo, "cwd" | "stderr">,
  startedAt: number,
  stopHookActive: boolean,
): Promise<string | null> {
  return reconcileAtStop({
    providerSessionId: input.providerSessionId,
    provider,
    workingDirectory: io.cwd,
    stopHookActive,
    startedAt,
    stderr: io.stderr,
  });
}

/**
 * The first `Stop`'s block: the reconciliation's reason, the names in the turn's messages that
 * no work change of the turn reached (pli_e3e1ed02, pli_b1b8f789), the living documents the turn's
 * own change left suspect (ADR-0716), and the differences between the checkout's new decisions and
 * older ones (ADR-0930), and what the branch checks find that its pushes and merges went on without
 * (ADR-0995), and the told breaks of committed text that still stand without an answer (ADR-1020), in
 * one answer; null to let the turn end. The turn starts when
 * its first prompt's context was prepared, also when a later prompt came inside it, as a background
 * task's notification does ({@link turnBeganAt}); its documents are checked from the last one. A turn without one, or a call without the session's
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
  expectation: {
    readonly preparedAt: string;
    readonly observationId: string;
    readonly contextEventId: string;
  } | null,
  /** The session's checkout, where the turn end checks documents; absent checks none. */
  io?: Pick<CliIo, "cwd" | "stderr">,
): Promise<string | null> {
  const sessionDigest = terminalProviderSessionDigest(provider, input.providerSessionId);
  const since = expectation === null ? null : await turnBeganAt(root, sessionDigest, expectation);
  const handoffBlock = await textHandoffAtStop({
    root,
    provider,
    providerSessionId: input.providerSessionId,
    text: input.lastAssistantMessage,
    transcriptPath: input.transcriptPath,
    since,
    deadline: performance.now() + TERMINAL_HOOK_LIMITS.textHandoff,
  });
  const freshnessBlock =
    expectation === null || io === undefined
      ? null
      : await freshnessBlockAtStop(
          {
            workingDirectory: io.cwd,
            providerSessionId: input.providerSessionId,
            terminalSessionDigest: sessionDigest,
            observationId: expectation.observationId,
            turnStartedAt: new Date(expectation.preparedAt),
            now: new Date(),
          },
          (line) => io.stderr(line),
        );
  // ADR-0930: a difference the resident found in this checkout's new decisions, shown once.
  const decisionBlock =
    io === undefined
      ? null
      : await decisionDifferencesAtStop({ workingDirectory: io.cwd, now: new Date() });
  const statusBlock =
    io === undefined
      ? null
      : await decisionStatusAtStop(io.cwd, since === null ? null : new Date(since));
  // pli_a0cabb24: every turn names the records behind its next steps, or none.
  const nextBlock = await nextStepsAtStop({
    root,
    provider,
    providerSessionId: input.providerSessionId,
    since,
    deadline: performance.now() + TERMINAL_HOOK_LIMITS.nextSteps,
  });
  const writtenBlock =
    io === undefined
      ? null
      : await resolveTerminalRoots(io.cwd).then(
          (checkout) =>
            unansweredBreaksAtStop(
              checkout,
              { provider, providerSessionId: input.providerSessionId },
              new Date(),
              TERMINAL_HOOK_LIMITS,
              io.stderr,
            ),
          uncheckedWrittenBreaks,
        );
  return joinStopBlocks(
    reconciliationBlock,
    handoffBlock,
    nextBlock,
    freshnessBlock,
    decisionBlock,
    statusBlock,
    writtenBlock,
  );
}

/**
 * A `Stop` that follows one which blocked in the same turn (`stop_hook_active`). Reconciliation's
 * second run lets the turn end, and a conversation's remaining conflicts become unresolved.
 */
export async function answerReenteredStop(
  input: ParsedTerminalHookInput,
  provider: TerminalIntegrationProvider,
  io: CliIo,
  startedAt: number,
  /** The provider call of the turn's judgment (ADR-0738); without it nothing is judged. */
  openTurnJudgmentAsk?: OpenTurnJudgmentAsk,
): Promise<number> {
  await reconcileStop(input, provider, io, startedAt, true);
  // pli_c15a8772: what the turn wrote after its first Stop sent it back ends with it.
  await endTurnRuleChecksAtStop({
    workingDirectory: io.cwd,
    provider,
    providerSessionId: input.providerSessionId,
    now: hookCalledAt(startedAt),
  });
  await endHeldTurn(input, provider, io.cwd, hookCalledAt(startedAt)).catch((error: unknown) =>
    io.stderr(`${heldTurnUnended(error)}\n`),
  );
  // The turn ends either way; a look that left no record of itself says so where the hook is heard.
  await unlinkedAtReenteredStop(input, provider, io.cwd, hookCalledAt(startedAt)).catch(
    (error: unknown) =>
      io.stderr(
        `${documentUnlinkedUnrecordedNotice(error instanceof Error ? error.message : String(error))}\n`,
      ),
  );
  // ADR-0716: the turn ends; suspicions its first Stop listed stay with its work as unresolved.
  await settleFreshnessAtReenteredStop({
    workingDirectory: io.cwd,
    providerSessionId: input.providerSessionId,
    now: new Date(),
  });
  // ADR-0738: what the turn wrote after its first Stop is judged and recorded, never held again,
  // so the answer is known before the judgment starts. A served one answers now and its judgment
  // runs on parked, as a first Stop's does (ADR-0799, ADR-0850); an in-process one answers once
  // the judgment ends, because its process ends with the answer.
  const judged = (
    openTurnJudgmentAsk === undefined
      ? Promise.resolve()
      : parkedTurnJudgment(openTurnJudgmentAsk, (openAsk) =>
          judgmentAtReenteredStop(input, provider, io, startedAt, openAsk),
        )
  )
    .catch((error: unknown) => io.stderr(`${afterHoldUnjudged(error)}\n`))
    .then(() => null);
  await answerStop(io, io.answer === undefined ? judged : Promise.resolve(null));
  return 0;
}

/**
 * The turn its first `Stop` held ends now, so the next prompt starts one of its own (pli_eaab4a96):
 * neither the file of the hold nor the marker of a prompt that came inside the turn, which took the
 * turn's start from that file, reaches it.
 */
async function endHeldTurn(
  { providerSessionId }: Pick<ParsedTerminalHookInput, "providerSessionId">,
  provider: TerminalIntegrationProvider,
  workingDirectory: string,
  calledAt: Date,
): Promise<void> {
  const { evidenceRoot } = await resolveTerminalRoots(workingDirectory);
  const session = terminalProviderSessionDigest(provider, providerSessionId);
  await Promise.all([
    keepHeldTurn(evidenceRoot, session, null),
    markTurnStopped(evidenceRoot, session, calledAt.toISOString()),
  ]);
}

/**
 * ADR-1088: what the turn left unlinked after its first `Stop`. A turn without a prepared context is
 * not looked at, as at its first `Stop`; one whose record cannot be read is recorded as unchecked.
 */
async function unlinkedAtReenteredStop(
  input: ParsedTerminalHookInput,
  provider: TerminalIntegrationProvider,
  workingDirectory: string,
  calledAt: Date,
): Promise<void> {
  const { providerSessionId } = input;
  const coordinates = unmanagedTerminalCoordinates(provider, input);
  const terminalSessionDigest = coordinates.providerSessionDigest;
  const { evidenceRoot } = await resolveTerminalRoots(workingDirectory);
  let turn: Awaited<ReturnType<typeof preparedTerminalTurnExpectation>>;
  try {
    turn = await preparedTerminalTurnExpectation(
      evidenceRoot,
      coordinates,
      provider,
      providerSessionId,
      calledAt,
    );
  } catch (error) {
    const failure = error instanceof Error ? error.message : String(error);
    return recordUnreadTurnAtReenteredStop({
      evidenceRoot,
      terminalSessionDigest,
      now: new Date(),
      failure,
    });
  }
  if (turn === null) return;
  await lookForUnlinkedAtReenteredStop({
    workingDirectory,
    providerSessionId,
    terminalSessionDigest,
    observationId: turn.observationId,
    turnStartedAt: new Date(turn.preparedAt),
    now: new Date(),
  });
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
  const roots = await terminalRootsWithin(io.cwd);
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
      answerWaits: io.answer === undefined,
    },
    { ...defaultTurnJudgmentStopPorts, openAsk },
  );
}
