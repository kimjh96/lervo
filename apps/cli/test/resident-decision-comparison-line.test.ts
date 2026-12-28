import { expect, it } from "vitest";

import { residentDecisionComparisonLine } from "../src/resident-decision-comparison-line.js";

it("writes one line a reader can tell from the others, with what the pass did and what is left", () => {
  const result = {
    ...{ calls: 4, backlogCalls: 1, failed: 1, noGap: 2, openRequested: 3, openBacklog: 40 },
    ended: "deferred" as const,
    deferral: "knowledge_provider_paused" as const,
    resumeAt: null,
  };
  const stamp = { at: "2026-12-28T00:00:00.000Z", pid: 7, cliVersion: "1.2.3" };
  const conditions = { load: 2, cycles: 1 } as never;
  const line = residentDecisionComparisonLine({ stamp, repositoryRoot: "/r", result, conditions });
  expect(line.endsWith("}\n")).toBe(true);
  expect(JSON.parse(line)).toEqual({
    ...stamp,
    repositoryRoot: "/r",
    decisionComparison: result,
    conditions,
  });
});
