import type {
  DetachedRunRecordUnreadableAttentionItemV1,
  TurnSettlementFailedAttentionItemV1,
} from "@lervo/application-contract";

import { detachedRunFailuresOf } from "./detached-run-attention.js";
import type { DetachedRunReading } from "@lervo/repository-knowledge-runtime";
import type { TerminalTurnSettlementFailure } from "./terminal-turn-settlement-failures.js";

/** What each failed part left unrecorded, for the item's instruction. */
const LEFT: Record<TerminalTurnSettlementFailure["step"], string> = {
  worker: "recorded no turn that ended without a Stop hook",
  request: "left at least one such turn unrecorded",
};

/**
 * One item per part of the detached turn settlement worker whose latest run failed
 * (pli_47954897), until that part succeeds again or no request waits. A later prompt, session
 * start, or Stop starts the worker again, so no one waits on the item; it is there so a failure
 * that repeats every turn is seen.
 */
export function turnSettlementAttentionItems(
  reading: DetachedRunReading<TerminalTurnSettlementFailure["step"]> | null | undefined,
  observedAt: Date,
): (TurnSettlementFailedAttentionItemV1 | DetachedRunRecordUnreadableAttentionItemV1)[] {
  return detachedRunFailuresOf("turn_settlement", reading, (failures) =>
    failures.map((failure): TurnSettlementFailedAttentionItemV1 => ({
      schemaVersion: 1,
      kind: "turn_settlement_failed",
      itemId: `turn_settlement_failed:${failure.step}`,
      state: "observed",
      step: failure.step,
      code: failure.code,
      firstAt: failure.firstAt,
      since: failure.lastAt,
      ageSeconds: Math.max(
        0,
        Math.floor((observedAt.getTime() - new Date(failure.firstAt).getTime()) / 1000),
      ),
      failures: failure.failures,
      actionOwner: "agent",
      requiresUserAction: false,
      blocking: false,
      instruction:
        `The turn settlement worker's ${failure.step} step failed ${failure.failures === 1 ? "once" : `${failure.failures} times`} ` +
        `since ${failure.firstAt}, last with ${failure.code}, and ${LEFT[failure.step]}. ` +
        `The next prompt, session start, or Stop runs the worker again, and a request is dropped after its third failed attempt; a step that keeps failing is a defect of its module.`,
    })),
  );
}

/** The next hook starts the worker again; nobody waits on the item. */
export function turnSettlementStep(item: TurnSettlementFailedAttentionItemV1) {
  return {
    actor: "turn settlement worker",
    waitingSince: item.firstAt,
    recommendation: `Run ${item.step} again at the next hook; if it keeps failing, fix the cause in its module`,
  };
}
