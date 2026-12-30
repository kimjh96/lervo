// The owner-turn work of a resident cycle runs in steps, and a step that fails must not stop the
// steps after it. Before this record a failed step ended as `unavailable`, which nobody reads, so
// one that failed every cycle looked like one with nothing to do (Nari's review of pli_3f687473,
// owner rule rule_71ba2fb3). Each step now keeps its latest failure here until it next succeeds,
// and the attention report shows it as `owner_turn_step_failed`.
import { lervoRelativePaths } from "@lervo/project";

import {
  DetachedRunFailures,
  detachedRunFailureCode,
  type DetachedRunFailure,
} from "./detached-run-failures.js";

/**
 * The steps in the order a cycle runs them. `terminal_skills` reads the skills of the turns that
 * ended, on every host, before the owner check and the owner-turn work. `agent_turn_cleanup` and
 * `private_write_cleanup` remove private files whose time has passed; no other step waits for them.
 * `apply_rules` applies the stored owner rules, and `placement_mark` is the mark that a rule applied
 * without a scope is placed outside the foreground share (ADR-0733); the resident and
 * `lervo knowledge instruction intake` both leave it. Agent memory keeps its own record, one failure
 * per part of its upkeep.
 */
export const OWNER_TURN_STEPS = [
  "terminal_skills",
  "instruction_capture",
  "agent_turn_cleanup",
  "private_write_cleanup",
  "apply_rules",
  "placement_mark",
  "rule_scope",
  "rule_enforcement",
  "rule_review",
  "turn_judgment",
  "rule_report",
  "rule_repeats",
  "denial_effects",
] as const;
export type OwnerTurnStep = (typeof OWNER_TURN_STEPS)[number];

/** What applying the stored owner rules says to the cycle that ran it. */
export interface OwnerRuleApplyReport {
  /** Why the outcome of a rule's `placement_mark` step could not be kept; absent when each was. */
  placementMarkUnkept?: string;
}

/** Applies every stored owner rule; one with nothing to say of it reports nothing. */
export type OwnerRuleApply = () => Promise<OwnerRuleApplyReport | void>;

export type OwnerTurnStepFailure = DetachedRunFailure<OwnerTurnStep>;

/** Where a checkout keeps the steps that fail. */
export const OWNER_TURN_STEP_FAILURES_PATH = `${lervoRelativePaths.knowledgeState}/owner-turn-steps.json`;

const failures = new DetachedRunFailures(OWNER_TURN_STEP_FAILURES_PATH, OWNER_TURN_STEPS);

/** The failing steps of the checkout at `root`, or why its record does not read. */
export const readOwnerTurnStepFailures = (root: string) => failures.read(root);

/**
 * Runs one step and keeps how it ended. It fails when it throws, or when `failed` names a failure
 * in what it returned. A step that threw returns `undefined`, so the steps after it still run. A
 * throw that `stopped` takes for the end of a run told to stop is no failure of the step, and keeps
 * nothing. An outcome that cannot be written does not end the step's work: `unkept` gets why, with
 * the outcome it was, so the caller says it where it reports what it did.
 */
export async function runOwnerTurnStep<T>(input: {
  /** Read inside the run: a storage without a repository root has nowhere to keep an outcome. */
  readonly root: () => string;
  readonly step: OwnerTurnStep;
  readonly now: Date;
  readonly stopped?: ((error: unknown) => boolean) | undefined;
  readonly run: () => Promise<T>;
  readonly failed?: ((value: T) => string | null) | undefined;
  readonly unkept: (why: string) => void;
}): Promise<T | undefined> {
  const keep = async (code: string | null) => {
    try {
      await failures.keep(input.root(), input.step, code, input.now);
    } catch (error) {
      input.unkept(`${detachedRunFailureCode(error)} (step ${code ?? "succeeded"})`);
    }
  };
  let value: T;
  try {
    value = await input.run();
  } catch (error) {
    if (input.stopped?.(error) !== true) await keep(detachedRunFailureCode(error));
    return undefined;
  }
  await keep(input.failed?.(value) ?? null);
  return value;
}
