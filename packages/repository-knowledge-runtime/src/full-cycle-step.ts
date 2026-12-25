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
 * change far more often than anybody reads them, so a change arms one deadline and only the step
 * the cycle is in by then is written. A step that lasts wakes nothing (ADR-0602).
 */
export async function recordingFullCycleSteps<T>(
  admission: Pick<FullCycleAdmission, "recordStep">,
  run: () => Promise<T>,
  clock: { now: () => number; writeAfterMilliseconds?: number },
): Promise<T> {
  let current: CycleStep | null = null;
  let written: CycleStep | null = null;
  let pending: NodeJS.Timeout | undefined;
  let ended = false;
  const arm = () => {
    if (ended || pending !== undefined || current === written) return;
    pending = setTimeout(write, clock.writeAfterMilliseconds ?? STEP_WRITE_MILLISECONDS);
    pending.unref();
  };
  const write = () => {
    const step = current;
    if (step === null) return;
    // `pending` stays set until the write settles, so writes never overlap. A write that fails
    // leaves `written` behind and is tried again, as is a step that changed meanwhile.
    void admission
      .recordStep(step.name, step.since)
      .then(
        () => (written = step),
        () => undefined,
      )
      .then(() => {
        pending = undefined;
        arm();
      });
  };
  try {
    return await followProcessCostScopes((scope) => {
      const name = scope.split("/").slice(0, STEP_DEPTH).join("/");
      if (name === current?.name) return;
      current = { name, since: clock.now() };
      arm();
    }, run);
  } finally {
    ended = true;
    clearTimeout(pending);
  }
}
