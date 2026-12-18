// What the attention report shows when a terminal hook's detached step failed after a `Stop`.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * The detached steps a terminal hook starts after a `Stop`: `observe_knowledge` records which
 * delivered rules reached the model, and `settle_turns` records the turns that ended without a
 * `Stop` hook.
 */
export const TERMINAL_STEPS = ["observe_knowledge", "settle_turns"] as const;
export type TerminalStep = (typeof TERMINAL_STEPS)[number];

/**
 * A detached terminal hook step whose latest run failed (owner rule rule_71ba2fb3). Nobody waits
 * on it: the next `Stop` starts the step again, and an `observe_knowledge` failure leaves its
 * deliveries waiting with injection `unknown`. One item per step, gone once the step succeeds.
 */
export interface TerminalStepFailedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "terminal_step_failed";
  state: "observed";
  step: TerminalStep;
  /** The error's code, such as `EACCES`, or its name when it has no code. */
  errorKind: string;
  /** The latest failure's message, at most 200 characters. */
  message: string;
  /** The first failed run since the step last succeeded, and the newest. */
  firstAt: string;
  since: string;
  ageSeconds: number;
  /** Failed runs since the step last succeeded. */
  failures: number;
}
