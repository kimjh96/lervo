// ADR-0793: every convergence verification suite runs while the resident holds one of the host's
// check slots, the same slots the sessions' heavy checks wait for. The test setup points the slots
// at a private directory, so this test never waits in the host's line.
import { expect, it, vi } from "vitest";

import { defaultCheckSlotDirectory, openHostCheckSlots } from "@lervo/node-work-admission";

const holding: number[] = [];
vi.mock("@lervo/verification", () => ({
  runVerificationSuite: vi.fn(async () => {
    const store = openHostCheckSlots();
    try {
      holding.push(store.snapshot(Date.now()).holding);
    } finally {
      store.close();
    }
    return { result: "observed" };
  }),
}));

const { runConvergenceVerificationSuite } = await import("../src/verification-environment.js");

it("runs each convergence suite under one host check slot and gives it back", async () => {
  expect(defaultCheckSlotDirectory()).toBe(process.env.LERVO_CHECK_SLOT_DIRECTORY);
  const input = { suite: {}, repositoryRoot: "/repository" } as unknown as Parameters<
    typeof runConvergenceVerificationSuite
  >[0];
  await runConvergenceVerificationSuite(input, {}, {});
  await runConvergenceVerificationSuite(input, {}, {});
  expect(holding).toEqual([1, 1]);
  const store = openHostCheckSlots();
  try {
    expect(store.snapshot(Date.now())).toMatchObject({ holding: 0, waiting: 0 });
  } finally {
    store.close();
  }
});
