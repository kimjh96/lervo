import { describe, expect, it } from "vitest";

import { knowledgeHostCycleLine } from "../src/knowledge-host-cycle-line.js";

describe("host-resident cycle line (cycle-cost.md)", () => {
  it("adds the process heap and resident set size to the cycle's result and cost", () => {
    const cost = { gitProcesses: 2, scopes: {}, wallMilliseconds: 10, cpuMicroseconds: 900 };
    const line = knowledgeHostCycleLine({
      repositoryRoot: "/repository",
      result: { status: "processed" },
      cost,
      memory: { heapUsed: 125_829_120, rss: 512_000_000 },
    });
    expect(line.endsWith("\n")).toBe(true);
    expect(line.split("\n")).toHaveLength(2);
    expect(JSON.parse(line)).toEqual({
      repositoryRoot: "/repository",
      result: { status: "processed" },
      cost,
      memory: { heapUsedBytes: 125_829_120, rssBytes: 512_000_000 },
    });
  });
});
