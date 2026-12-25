import { followProcessCostScopes } from "@lervo/repository-knowledge";

import type { FullCycleAdmission } from "./full-cycle-admission.js";

/** How often a changed step is written: a reader sees a step at most this much late. */
const STEP_WRITE_MILLISECONDS = 5_000;
/** A step is named to this depth, such as `owner_turns/rule_report`; deeper scopes are its work. */
const STEP_DEPTH = 2;

interface CycleStep {
  name: string;
  since: number;
}

/**
 * ADR-0960: runs a cycle under a held admission and records the step it is in, named by the
 * cycle's cost scopes, so the slot's reader and the cycle's cost line use the same names. Steps
 * change far more often than anybody reads them, so only the current one is written, on a timer.
 */
export async function recordingFullCycleSteps<T>(
  admission: Pick<FullCycleAdmission, "recordStep">,
  run: () => Promise<T>,
  clock: { now: () => number; everyMilliseconds?: number },
): Promise<T> {
  let current: CycleStep | null = null;
  let written: CycleStep | null = null;
  const write = () => {
    const step = current;
    if (step === null || step === written) return;
    // A write that fails is tried again on the next tick, because `written` stays behind.
    void admission.recordStep(step.name, step.since).then(
      () => (written = step),
      () => undefined,
    );
  };
  const timer = setInterval(write, clock.everyMilliseconds ?? STEP_WRITE_MILLISECONDS);
  timer.unref();
  try {
    return await followProcessCostScopes((scope) => {
      const name = scope.split("/").slice(0, STEP_DEPTH).join("/");
      if (name !== current?.name) current = { name, since: clock.now() };
    }, run);
  } finally {
    clearInterval(timer);
  }
}
