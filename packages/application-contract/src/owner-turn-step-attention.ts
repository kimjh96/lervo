// pli_3f687473: what the attention report shows when a step of the owner-turn work failed.
import type { OperatingAttentionItemBaseV1 } from "./operating-attention.js";

/**
 * A step of the resident's owner-turn work that failed in its latest run (owner rule
 * rule_71ba2fb3), which ended as `unavailable` with nothing kept before. The steps after it still
 * ran, and the next cycle runs it again. `terminal_skills` is the reading of the skills of ended
 * turns, which every cycle does before that work (pli_eab4a2b1); `placement_mark` runs again when a
 * later owner rule is applied without a scope. One item per step, gone once that step succeeds.
 */
export interface OwnerTurnStepFailedAttentionItemV1 extends OperatingAttentionItemBaseV1 {
  kind: "owner_turn_step_failed";
  state: "observed";
  step:
    | "terminal_skills"
    | "instruction_capture"
    | "agent_turn_cleanup"
    | "private_write_cleanup"
    | "apply_rules"
    | "placement_mark"
    | "rule_scope"
    | "rule_enforcement"
    | "rule_review"
    | "turn_judgment"
    | "rule_report"
    | "rule_repeats"
    | "denial_effects";
  /** Why the latest run failed, at most 200 characters. */
  code: string;
  /** The first failed run since the step last succeeded, and the newest. */
  firstAt: string;
  since: string;
  ageSeconds: number;
  /** Failed runs since the step last succeeded. */
  failures: number;
}
