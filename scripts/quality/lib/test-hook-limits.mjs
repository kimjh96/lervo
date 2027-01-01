import { vi } from "vitest";

import { ampleHookLimits } from "./test-hook-limits-table.mjs";

// Vitest setup: a hook's step past its limit is given up, so with the product's 200 to 6,000 ms a
// test of what the step does fails on a slow machine (ADR-1128). Every test gets time to spare
// instead. A test of a limit sets the limits it means with `limitedTo`, and
// terminal-hook-limits.test.ts reads the product's own.
vi.mock("../../../apps/cli/src/terminal-hook-limits.ts", async (original) => {
  const real = await original();
  return { ...real, TERMINAL_HOOK_LIMITS: ampleHookLimits(real.TERMINAL_HOOK_LIMITS) };
});
