import type {
  DetachedRunRecordUnreadableAttentionItemV1,
  KnowledgeObserverFailedAttentionItemV1,
} from "@lervo/application-contract";

import { detachedRunFailuresOf } from "./detached-run-attention.js";
import type { DetachedRunReading } from "./detached-run-failures.js";
import type { KnowledgeObserverFailure } from "./knowledge-observer-failures.js";

/** What each failed part left unobserved, for the item's instruction. */
const LEFT: Record<KnowledgeObserverFailure["step"], string> = {
  observer: "observed nothing",
  rule_checks: "recorded no ended turn's rule checks",
  session: "left at least one session's deliveries waiting",
};

/**
 * One item per part of the detached knowledge observer whose latest run failed (pli_85ab3e21,
 * owner rule rule_71ba2fb3), until that part succeeds again. The next `Stop` runs the observer
 * again, so no one waits on the item; it is there so a failure that repeats every turn is seen.
 */
export function knowledgeObserverAttentionItems(
  reading: DetachedRunReading<KnowledgeObserverFailure["step"]> | null | undefined,
  observedAt: Date,
): (KnowledgeObserverFailedAttentionItemV1 | DetachedRunRecordUnreadableAttentionItemV1)[] {
  return detachedRunFailuresOf("knowledge_observer", reading, (failures) =>
    failures.map((failure): KnowledgeObserverFailedAttentionItemV1 => ({
      schemaVersion: 1,
      kind: "knowledge_observer_failed",
      itemId: `knowledge_observer_failed:${failure.step}`,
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
        `The knowledge observer's ${failure.step} step failed ${failure.failures === 1 ? "once" : `${failure.failures} times`} ` +
        `since ${failure.firstAt}, last with ${failure.code}, and ${LEFT[failure.step]}; their injection stays unknown. ` +
        `The next Stop runs the observer again; a step that keeps failing is a defect of its module.`,
    })),
  );
}

/** Owner rule rule_71ba2fb3: the next `Stop` runs the observer again; nobody waits on the item. */
export function knowledgeObserverStep(item: KnowledgeObserverFailedAttentionItemV1) {
  return {
    actor: "knowledge observer",
    waitingSince: item.firstAt,
    recommendation: `Run ${item.step} again at the next Stop; if it keeps failing, fix the cause in its module`,
  };
}
