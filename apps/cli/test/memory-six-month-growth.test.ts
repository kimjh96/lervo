import { expect, it } from "vitest";

import { FULL, simulate, simulateTheClock } from "./memory-six-month-simulation.js";

simulateTheClock();

// ADR-0726, "Simulated long use": the same six months as `memory-six-month-simulation.test.ts`,
// without a delivery or a retirement.
it(
  "names a growing agent when the ways out are switched off",
  async () => {
    const { run } = await simulate(false);
    expect(run.refusals).toEqual([]);
    expect(run.growthNotices.size).toBeGreaterThan(0);
  },
  FULL ? 3_600_000 : 900_000,
);
