import { CYCLE_STEPS, FRESHNESS_PREPARATION_EVERY_TURNS } from "../src/cycle-step-order.js";
import { beginMaintenanceTurn } from "../src/maintenance-schedule.js";

/** Leaves the repository as after the turns that come before a reserved preparation. */
export async function makePreparationDue(root: string): Promise<void> {
  const reserved = CYCLE_STEPS.filter((step) => step.everyTurns !== undefined);
  for (let turn = 1; turn < FRESHNESS_PREPARATION_EVERY_TURNS; turn += 1)
    await beginMaintenanceTurn(root, reserved, () => new Date());
}
