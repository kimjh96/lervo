import type { TerminalStepFailedAttentionItemV1 } from "@lervo/application-contract";

import type { TerminalStepFailure } from "./terminal-step-failures.js";

const AFTERMATH: Record<TerminalStepFailedAttentionItemV1["step"], string> = {
  observe_knowledge: "its deliveries stay waiting and their injection stays unknown",
  settle_turns: "turns that ended without a Stop hook may stay unrecorded",
};

/**
 * One item per detached terminal hook step whose latest run failed (owner rule rule_71ba2fb3),
 * until the step succeeds again. The next `Stop` starts the step again, so no one waits on the
 * item; it is there so a failure that repeats every turn is seen.
 */
export function terminalStepAttentionItems(
  failures: readonly TerminalStepFailure[] | null | undefined,
  observedAt: Date,
): TerminalStepFailedAttentionItemV1[] {
  return (failures ?? []).map((failure) => ({
    schemaVersion: 1,
    kind: "terminal_step_failed",
    itemId: `terminal_step_failed:${failure.step}`,
    state: "observed",
    step: failure.step,
    errorKind: failure.errorKind,
    message: failure.message,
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
      `The terminal hook step ${failure.step} failed ${failure.failures === 1 ? "once" : `${failure.failures} times`} ` +
      `since ${failure.firstAt}, last with ${failure.errorKind}: ${failure.message}. Until it succeeds, ` +
      `${AFTERMATH[failure.step]}. The next Stop runs it again; a step that keeps failing is a defect of its module.`,
  }));
}

/** Owner rule rule_71ba2fb3: the next `Stop` runs the step again; nobody waits on the item. */
export function terminalStepStep(item: TerminalStepFailedAttentionItemV1) {
  return {
    actor: "terminal hook",
    waitingSince: item.firstAt,
    recommendation: `Let the next Stop run ${item.step} again; until it succeeds, ${AFTERMATH[item.step]}. If it keeps failing with ${item.errorKind}, fix the cause in its module`,
  };
}
