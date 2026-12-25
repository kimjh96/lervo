import type {
  DetachedRunRecordUnreadableAttentionItemV1,
  OwnerTurnStepFailedAttentionItemV1,
} from "@lervo/application-contract";
import type { DetachedRunReading, OwnerTurnStepFailure } from "@lervo/repository-knowledge-runtime";

import { detachedRunFailuresOf } from "./detached-run-attention.js";
import { KNOWLEDGE_RESIDENT_ACTOR } from "./knowledge-resident-actor.js";

/** What runs a step again: the next cycle, or for the mark the next rule that needs one. */
const nextRunOf = (step: OwnerTurnStepFailure["step"]) =>
  step === "placement_mark"
    ? "when the next owner rule is applied without a scope"
    : "in the knowledge resident's next cycle";

/**
 * One item per step of the owner-turn work whose latest run failed (pli_3f687473, owner rule
 * rule_71ba2fb3), until that step succeeds again. The next cycle tries it again, so no one waits on
 * the item; it is there so a step that fails every cycle is seen.
 */
export function ownerTurnStepAttentionItems(
  reading: DetachedRunReading<OwnerTurnStepFailure["step"]> | null | undefined,
  observedAt: Date,
): (OwnerTurnStepFailedAttentionItemV1 | DetachedRunRecordUnreadableAttentionItemV1)[] {
  return detachedRunFailuresOf("owner_turn_work", reading, (failures) =>
    failures.map((failure): OwnerTurnStepFailedAttentionItemV1 => ({
      schemaVersion: 1,
      kind: "owner_turn_step_failed",
      itemId: `owner_turn_step_failed:${failure.step}`,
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
        `The owner-turn step ${failure.step} failed ${failure.failures === 1 ? "once" : `${failure.failures} times`} ` +
        `since ${failure.firstAt}, last with ${failure.code}. The steps after it still ran, and it runs again ` +
        `${nextRunOf(failure.step)}; a step that keeps failing is a defect of its module, unless its code names a cause outside it.`,
    })),
  );
}

/** Owner rule rule_71ba2fb3: the step runs again by itself; nobody waits on the item. */
export function ownerTurnStepStep(item: OwnerTurnStepFailedAttentionItemV1) {
  return {
    actor: KNOWLEDGE_RESIDENT_ACTOR,
    waitingSince: item.firstAt,
    recommendation: `Run ${item.step} again ${nextRunOf(item.step)}; if it keeps failing, fix the cause its code names`,
  };
}
