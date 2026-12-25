import type { AgentMemoryStepFailedAttentionItemV1 } from "@lervo/application-contract";
import type { AgentMemoryStepFailure } from "@lervo/repository-knowledge-runtime";
import { KNOWLEDGE_RESIDENT_ACTOR } from "./knowledge-resident-actor.js";

/**
 * One item per memory upkeep step whose latest run failed (owner rule rule_71ba2fb3), until the
 * step succeeds again. The knowledge resident runs the step again when it is next due, so no one
 * waits on the item; it is there so a failure that repeats every cycle is seen.
 */
export function agentMemoryStepAttentionItems(
  failures: readonly AgentMemoryStepFailure[] | null | undefined,
  observedAt: Date,
): AgentMemoryStepFailedAttentionItemV1[] {
  return (failures ?? []).map((failure) => ({
    schemaVersion: 1,
    kind: "agent_memory_step_failed",
    itemId: `agent_memory_step_failed:${failure.step}`,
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
      `The agent memory step ${failure.step} failed ${failure.failures === 1 ? "once" : `${failure.failures} times`} ` +
      `since ${failure.firstAt}, last with ${failure.code}. The knowledge resident runs it again ` +
      (failure.step === "cycle"
        ? `in its next cycle; no step of the failed cycle ran after the throw. A cycle that keeps `
        : `when it is next due and the steps after it still ran; a step that keeps `) +
      `failing is a defect of its module, unless its code names a cause outside it.`,
  }));
}

/** Owner rule rule_71ba2fb3: the resident runs the step again; nobody waits on the item. */
export function agentMemoryStepStep(item: AgentMemoryStepFailedAttentionItemV1) {
  return {
    actor: KNOWLEDGE_RESIDENT_ACTOR,
    waitingSince: item.firstAt,
    recommendation: `Run ${item.step} again when it is next due; if it keeps failing, fix the cause its code names`,
  };
}
