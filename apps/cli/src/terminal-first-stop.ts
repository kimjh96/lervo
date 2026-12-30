// A turn's first `Stop` (terminal-hook-command.ts hands it here): the turn-end checks, the turn's
// judgment against the owner rules (ADR-0738), and the turn's records, in one answer.
import type { TerminalIntegrationProvider } from "@lervo/repository-knowledge";

import type { BudgetedTerminalStages } from "./terminal-hook-budget.js";
import type { TerminalHookServices } from "./terminal-hook-command.js";
import type { UnmanagedTerminalCoordinates } from "./terminal-hook-contract.js";
import { keepHeldTurn } from "./terminal-held-turns.js";
import { hookCalledAt } from "./terminal-hook-called-at.js";
import { markTurnStopped, turnBeganAt } from "./terminal-open-turns.js";
import { heldTurnUnrecorded, stoppedTurnUnrecorded } from "./terminal-stopped-turn-notices.js";
import { stopAnswer } from "./terminal-stop-answer.js";
import {
  answerStopWithoutContext,
  joinStopBlocks,
  reconcileStop,
  stopBlockReason,
} from "./terminal-stop-decision.js";
import { completeTerminalHookTurn } from "./terminal-stop-hook.js";
import { preparedTerminalTurnExpectation } from "./terminal-turn-observation.js";
import { parkedTurnJudgment } from "./turn-judgment-parking.js";
import { defaultTurnJudgmentStopPorts } from "./turn-judgment-ports.js";
import { turnJudgmentAtStop } from "./turn-judgment-stop.js";
import type { CliIo } from "./types.js";

/** Whether a served hook already delivered its answer (ADR-0636), and a `Stop`'s whole block. */
export interface ServedAnswer {
  answered: boolean;
  /** The first `Stop`'s check of the turn's changes, once it began (ADR-0981). */
  reconciliation?: Promise<string | null>;
  /** The `Stop`'s block once its turn judgment decided its hold; a served answer waits for it. */
  finalBlock?: Promise<string | null>;
}

/**
 * A turn's first `Stop`: its checks, its judgment against the owner rules (ADR-0738), which runs
 * beside the checks, and its records. An in-process answer waits for the judgment; a served one
 * waits only while an earlier turn may be held (ADR-0845), and the hook hands that waiting answer on and ends (ADR-0799).
 */
export async function answerFirstStop({
  io,
  services,
  timing,
  input,
  provider,
  contractId,
  root,
  executionRoot,
  coordinates,
  occurredAt,
  startedAt,
  stageContext,
  served,
}: {
  io: CliIo;
  services: TerminalHookServices;
  timing: BudgetedTerminalStages;
  input: Parameters<typeof completeTerminalHookTurn>[0]["input"];
  provider: TerminalIntegrationProvider;
  contractId: "lervo_terminal_hooks_v1" | "lervo_terminal_hooks_v2";
  root: string;
  executionRoot: string;
  coordinates: UnmanagedTerminalCoordinates;
  occurredAt: string;
  startedAt: number;
  stageContext: { observationId: string };
  served: ServedAnswer;
}): Promise<number> {
  // The time the hook was called: the session's checkpoint came between, and a prompt may have too.
  const calledAt = hookCalledAt(startedAt);
  const session = coordinates.providerSessionDigest;
  await markTurnStopped(root, session, calledAt.toISOString()).catch((error: unknown) =>
    io.stderr(`${stoppedTurnUnrecorded(error)}\n`),
  );
  const openAsk = services.openTurnJudgmentAsk;
  // A served answer goes out once the judgment knows it holds no earlier turn, not when the
  // turn's own judgment ends: its provider calls took most of a served Stop (ADR-0845).
  let holdsNothing: (() => void) | undefined;
  const nothingHeld =
    io.answer === undefined
      ? undefined
      : new Promise<null>((resolve) => {
          holdsNothing = () => resolve(null);
        });
  // A served process drains its reads before the next hook, even when this hook fails before
  // them, and serves the next hook while its provider calls run (ADR-0799).
  const judged =
    openAsk === undefined
      ? Promise.resolve(null)
      : parkedTurnJudgment(openAsk, (parked) =>
          turnJudgmentAtStop(
            {
              evidenceRoot: root,
              executionRoot,
              provider,
              providerSessionId: input.providerSessionId,
              lastAssistantMessage: input.lastAssistantMessage ?? null,
              ...(input.transcriptPath === undefined
                ? {}
                : { transcriptPath: input.transcriptPath }),
              startedAt,
              answerWaits: true,
            },
            { ...defaultTurnJudgmentStopPorts, openAsk: parked },
            holdsNothing,
          ),
        );
  // Claims, then unbacked names, each block the first `Stop` once (ADE coordination; pli_e3e1ed02).
  const reconciliation = reconcileStop(input, provider, io, startedAt, false);
  served.reconciliation = reconciliation;
  const claims = await timing.measure("stop_reconciliation", () => reconciliation);
  const expectation = await timing.measure("turn_expectation", () =>
    preparedTerminalTurnExpectation(root, coordinates, provider, input.providerSessionId, calledAt),
  );
  // Only timed: the checks keep their own deadlines, and a block reason is never turned into a
  // failed hook (BudgetedTerminalStages.observe).
  const blockReason = await timing.observe("stop_decision", () =>
    stopBlockReason(claims, root, provider, input, expectation, io),
  );
  // The answer sends the agent on inside this turn, so what holds it is recorded before it goes.
  const openedAt = expectation === null ? null : await turnBeganAt(root, session, expectation);
  const judgment = (nothingHeld === undefined ? judged : Promise.race([nothingHeld, judged])).then(
    async (held) => {
      await keepHeldTurn(
        root,
        session,
        joinStopBlocks(blockReason, held) === null ? null : openedAt,
      ).catch((error: unknown) => io.stderr(`${heldTurnUnrecorded(error)}\n`));
      return held;
    },
  );
  served.finalBlock = judgment.then((held) => joinStopBlocks(blockReason, held));
  if (expectation === null)
    return answerStopWithoutContext(timing, io, served.finalBlock, {
      root,
      executionRoot,
      provider,
      coordinates,
      providerSessionId: input.providerSessionId,
      occurredAt,
    });
  stageContext.observationId = expectation.observationId;
  // ADR-0636: only a worker's Stop decides its block after inspection; any other Stop knows
  // its answer, so a served one answers as soon as the turn's repository is captured, and
  // records after. The provider may start the next turn then, and its edits must not count as
  // this turn's.
  const answer = io.answer;
  const answerAtCapture =
    answer !== undefined && expectation.workspaceBinding?.executionKind !== "worker"
      ? () => {
          served.answered = true;
          answer(served.finalBlock!.then(stopAnswer));
        }
      : undefined;
  return await completeTerminalHookTurn({
    reconciliationBlock: blockReason,
    turnJudgment: judgment,
    ...(answerAtCapture === undefined ? {} : { onRepositoryCaptured: answerAtCapture }),
    root,
    executionRoot,
    coordinates,
    input,
    provider,
    contractId,
    occurredAt,
    expectation,
    timing,
    io,
  });
}
