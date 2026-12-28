import { expect, it } from "vitest";

import { residentMemoryCheckLine } from "../src/resident-memory-check-line.js";

it("writes one line a reader can tell from a cycle's, with what the pass did and why it ended", () => {
  const result = {
    ...{ checked: 4, held: 1, released: 0, failed: 1, calls: 9, noGap: 2, due: 12, waiting: 7 },
    ...{ oneRuleCalls: 3, oneRuleEntries: 41, unanswered: 1 },
    ...{ suspected: 2, confirmed: 1, cleared: 1 },
    ended: "deferred" as const,
    deferral: "knowledge_provider_paused" as const,
  };
  const stamp = { at: "2026-12-26T00:00:00.000Z", pid: 7, cliVersion: "1.2.3" };
  const conditions = { load: 2, cycles: 1 } as never;
  const line = residentMemoryCheckLine({ stamp, repositoryRoot: "/repo", result, conditions });
  expect(line.endsWith("}\n")).toBe(true);
  const read = JSON.parse(line) as object;
  expect(read).toEqual({ ...stamp, repositoryRoot: "/repo", memoryCheck: result, conditions });
  expect(read).not.toHaveProperty("result");
});
