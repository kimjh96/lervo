import { expect, it, vi } from "vitest";

import { TERMINAL_HOOK_LIMITS } from "../src/terminal-hook-limits.js";

// pli_203e3eab: a test that needs more time must not get it from the product.
it("keeps the product's limits, and gives every other test ample ones", async () => {
  const product = await vi.importActual<typeof import("../src/terminal-hook-limits.js")>(
    "../src/terminal-hook-limits.js",
  );
  expect(product.TERMINAL_HOOK_LIMITS).toEqual({
    knowledge: 3_000,
    sendBack: 500,
    writtenSendBack: 500,
    writtenAsk: 2_000,
    stopReconciliation: 6_000,
    textHandoff: 3_000,
    nextSteps: 3_000,
    workChange: 500,
    dutyCheck: 300,
    recordLock: 200,
    takeBackLock: 5_000,
    ruleStanding: 200,
    writtenHeadGit: 200,
    writtenBranchGit: 400,
    repositoryHooks: 1_000,
    everyReplyEnding: 1_500,
    proposals: 3_000,
    commitFreshness: 1_500,
    commitPaths: 1_000,
    decisionRequest: 1_000,
    decisionRead: 500,
    decisionStatus: 500,
    decisionStatusKeep: 1_000,
    decisionStatusLater: 5_000,
    refusalRecord: 1_000,
    missRecord: 1_000,
  });
  expect(Object.keys(TERMINAL_HOOK_LIMITS)).toEqual(Object.keys(product.TERMINAL_HOOK_LIMITS));
  expect(Math.min(...Object.values(TERMINAL_HOOK_LIMITS))).toBeGreaterThanOrEqual(60_000);
});
