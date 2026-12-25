// The owner-turn work of a resident cycle runs in steps, and a step that fails must not stop the
// steps after it. Before this record a failed step ended as `unavailable`, which nobody reads, so
// one that failed every cycle looked like one with nothing to do (Nari's review of pli_3f687473,
// owner rule rule_71ba2fb3). Each step now keeps its latest failure here until it next succeeds,
// and the attention report shows it as `owner_turn_step_failed`.
import {
  DetachedRunFailures,
  detachedRunFailureCode,
  type DetachedRunFailure,
} from "./detached-run-failures.js";

/**
 * The steps in the order a cycle runs them. `apply_rules` applies the stored owner rules, and
 * `placement_mark` is the mark that a rule applied without a scope is placed outside the foreground
 * share (ADR-0733); the resident and `lervo knowledge instruction intake` both leave it. Agent
 * memory keeps its own record, one failure per part of its upkeep.
 */
export const OWNER_TURN_STEPS = [
  "instruction_capture",
  "apply_rules",
  "placement_mark",
  "rule_scope",
  "rule_enforcement",
  "turn_judgment",
  "rule_report",
  "rule_repeats",
  "denial_effects",
] as const;
export type OwnerTurnStep = (typeof OWNER_TURN_STEPS)[number];

export type OwnerTurnStepFailure = DetachedRunFailure<OwnerTurnStep>;

const failures = new DetachedRunFailures(
  ".lervo/state/knowledge/owner-turn-steps.json",
  OWNER_TURN_STEPS,
);

/** The failing steps of the checkout at `root`, or why its record does not read. */
export const readOwnerTurnStepFailures = (root: string) => failures.read(root);

/**
 * Runs one step and keeps how it ended. It fails when it throws, or when `failed` names a failure
 * in what it returned. A step that threw returns `undefined`, so the steps after it still run. A
 * throw of a run that was told to stop is no failure of the step, and keeps nothing. An outcome that
 * cannot be written is lost to this run alone: the step's next run keeps its own.
 */
export async function runOwnerTurnStep<T>(input: {
  /** Read inside the run: a storage without a repository root has nowhere to keep an outcome. */
  readonly root: () => string;
  readonly step: OwnerTurnStep;
  readonly now: Date;
  readonly signal?: AbortSignal | undefined;
  readonly run: () => Promise<T>;
  readonly failed?: ((value: T) => string | null) | undefined;
}): Promise<T | undefined> {
  const keep = async (code: string | null) =>
    failures.keep(input.root(), input.step, code, input.now);
  let value: T;
  try {
    value = await input.run();
  } catch (error) {
    if (input.signal?.aborted !== true)
      await keep(detachedRunFailureCode(error)).catch(() => undefined);
    return undefined;
  }
  await keep(input.failed?.(value) ?? null).catch(() => undefined);
  return value;
}
