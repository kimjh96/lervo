import type {
  DetachedRunRecordUnreadableAttentionItemV1,
  KnowledgeObserverFailedAttentionItemV1,
} from "@lervo/application-contract";

import { detachedRunFailuresOf } from "./detached-run-attention.js";
import type { DetachedRunReading } from "@lervo/repository-knowledge-runtime";
import type { KnowledgeObserverFailure } from "./knowledge-observer-failures.js";

const nextStop = (step: string) => ({
  instruction: "The next Stop runs the observer again",
  advice: `Run ${step} again at the next Stop`,
});

/** What each failed part left unobserved, for the item's instruction. */
const LEFT: Record<KnowledgeObserverFailure["step"], string> = {
  observer: "observed nothing",
  rule_checks: "recorded no ended turn's rule checks",
  session: "left at least one session's deliveries waiting",
  delivery: "left at least one delivery with no observation to come",
};

/** What tries each part again: the next `Stop`'s run, or the next delivery a hook makes. */
const AGAIN: Record<KnowledgeObserverFailure["step"], { instruction: string; advice: string }> = {
  observer: nextStop("observer"),
  rule_checks: nextStop("rule_checks"),
  session: nextStop("session"),
  delivery: {
    instruction: "The next delivery is left for the observer again",
    advice: "Leave the next delivery for the observer",
  },
};

/**
 * One item per part of the detached knowledge observer whose latest run failed (pli_85ab3e21,
 * owner rule rule_71ba2fb3), until that part succeeds again. The next `Stop` or delivery tries it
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
        `${AGAIN[failure.step].instruction}; a step that keeps failing is a defect of its module.`,
    })),
  );
}

/** Owner rule rule_71ba2fb3: the next `Stop` or delivery tries again; nobody waits on the item. */
export function knowledgeObserverStep(item: KnowledgeObserverFailedAttentionItemV1) {
  return {
    actor: "knowledge observer",
    waitingSince: item.firstAt,
    recommendation: `${AGAIN[item.step].advice}; if it keeps failing, fix the cause in its module`,
  };
}
