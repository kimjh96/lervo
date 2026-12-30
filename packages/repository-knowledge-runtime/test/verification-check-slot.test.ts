// ADR-0793: every convergence verification suite runs while the resident holds one of the host's
// check slots, the same slots the sessions' heavy checks wait for. The test setup points the slots
// at a private directory, so this test never waits in the host's line.
import { expect, it, vi } from "vitest";

import {
  defaultCheckSlotDirectory,
  hostInProcessCheckSlotPorts,
  openHostCheckSlots,
} from "@lervo/node-work-admission";

const holding: number[] = [];
const PASSED = { result: { status: "passed", commands: [] } };
const FAILED = {
  result: { status: "failed", commands: [{ status: "failed", exitCode: 1 }] },
  resultArtifact: { contentHash: "sha256:first" },
};
const answers: unknown[] = [];
vi.mock("@lervo/verification", () => ({
  runVerificationSuite: vi.fn(async () => {
    const store = openHostCheckSlots();
    try {
      holding.push(store.snapshot(Date.now()).holding);
    } finally {
      store.close();
    }
    return answers.shift() ?? PASSED;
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

it("judges a failed suite again under the same slot, and says so in the resident's log (ADR-1151)", async () => {
  holding.length = 0;
  answers.push(FAILED);
  const slots = { ...hostInProcessCheckSlotPorts(), report: vi.fn(), every: vi.fn(() => vi.fn()) };
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "darwin" });
  try {
    const input = { suite: { suiteId: "gate" }, repositoryRoot: "/repository" } as never;
    expect(await runConvergenceVerificationSuite(input, {}, {}, slots)).toBe(PASSED);
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
  expect(holding).toEqual([1, 1]);
  // One slot was taken and kept fresh for both runs.
  expect(slots.every).toHaveBeenCalledTimes(1);
  expect(slots.report).toHaveBeenCalledWith(expect.stringContaining("verification_judged_again"));
});
