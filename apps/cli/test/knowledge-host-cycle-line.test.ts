import { describe, expect, it } from "vitest";

import { knowledgeHostCycleLine } from "../src/knowledge-host-cycle-line.js";

const conditions = { loadAverage: 3.5, cycles: { running: 1, waiting: 0 } };
const stamp = { at: "2026-12-19T00:00:00.000Z", pid: 4242, cliVersion: "0.103.0" };

describe("host-resident cycle line (cycle-cost.md)", () => {
  it("leads with the stamp and adds the process heap and resident set size to the cycle's result and cost", () => {
    const cost = { gitProcesses: 2, scopes: {}, wallMilliseconds: 10, cpuMicroseconds: 900 };
    const line = knowledgeHostCycleLine({
      stamp,
      conditions,
      repositoryRoot: "/repository",
      result: { status: "processed" },
      cost,
      readMemory: () => ({ heapUsed: 125_829_120, rss: 512_000_000 }),
    });
    expect(line.endsWith("\n")).toBe(true);
    expect(line.split("\n")).toHaveLength(2);
    expect(JSON.parse(line)).toEqual({
      ...stamp,
      repositoryRoot: "/repository",
      result: { status: "processed" },
      cost,
      memory: { heapUsedBytes: 125_829_120, rssBytes: 512_000_000 },
      conditions,
    });
  });

  it("writes the line with memory null when the memory read throws, so the cycle still ends", () => {
    const line = knowledgeHostCycleLine({
      stamp,
      conditions,
      repositoryRoot: "/repository",
      result: { status: "processed" },
      cost: { gitProcesses: 0, scopes: {}, wallMilliseconds: 1, cpuMicroseconds: 1 },
      readMemory: () => {
        throw new Error("memory unavailable");
      },
    });
    expect(JSON.parse(line)).toMatchObject({ result: { status: "processed" }, memory: null });
  });
});
