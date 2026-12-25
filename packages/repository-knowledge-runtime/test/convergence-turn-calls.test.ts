import { expect, it } from "vitest";

import { withConvergenceCalls } from "../src/convergence-turn-calls.js";

const spend = (count: number) => async (calls: { remaining: number }) => {
  const offered = calls.remaining;
  calls.remaining -= count;
  return offered;
};

it("gives convergence its calls while the shared call is left, and takes what it spent (ADR-0978)", async () => {
  const shared = { remaining: 1 };
  expect(await withConvergenceCalls(shared, 3, spend(2))).toBe(3);
  expect(shared.remaining).toBe(0);
});

it("leaves the shared call to document upkeep when convergence made none", async () => {
  const shared = { remaining: 1 };
  expect(await withConvergenceCalls(shared, 3, spend(0))).toBe(3);
  expect(shared.remaining).toBe(1);
});

it("gives convergence no call when earlier work spent the shared one", async () => {
  const shared = { remaining: 0 };
  expect(await withConvergenceCalls(shared, 3, spend(0))).toBe(0);
  expect(shared.remaining).toBe(0);
});

it("takes what convergence spent before it failed", async () => {
  const shared = { remaining: 1 };
  const failed = withConvergenceCalls(shared, 3, async (calls) => {
    calls.remaining -= 1;
    throw new Error("stage failed");
  });
  await expect(failed).rejects.toThrow("stage failed");
  expect(shared.remaining).toBe(0);
});
