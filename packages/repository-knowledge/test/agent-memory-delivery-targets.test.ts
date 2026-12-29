import { describe, expect, it } from "vitest";

import {
  agentMemoryWeekEnds,
  judgeAgentMemoryDeliveryTargets,
  percentile95,
  type AgentMemoryDeliveryMeasure,
  type AgentMemoryStoreSize,
} from "../src/index.js";

const since = "2026-12-01T00:00:00.000Z";
const DAY = 86_400_000;
const day = (days: number) => new Date(Date.parse(since) + days * DAY).toISOString();

let hooks = 0;

/** `count` deliveries on day `on`, each its own hook unless `hook` names one. */
function deliveries(
  count: number,
  measure: {
    trigger?: string;
    characters?: number | null;
    wall?: number;
    cpu?: number;
    on?: number;
    hook?: string;
  } = {},
): AgentMemoryDeliveryMeasure[] {
  const { trigger = "tool_call", characters = 100, wall, cpu, on = 0 } = measure;
  return Array.from({ length: count }, (_, index) => ({
    trigger,
    hook: measure.hook ?? `hook ${(hooks += 1)}`,
    occurredAt: day(on + index / (count * 2)),
    memoryCharacters: characters,
    memorySelection:
      wall === undefined ? null : { wallMicroseconds: wall, cpuMicroseconds: cpu ?? wall },
  }));
}

const judge = (input: {
  deliveries?: AgentMemoryDeliveryMeasure[];
  sizes?: AgentMemoryStoreSize[];
  notices?: number;
  until?: string;
}) =>
  judgeAgentMemoryDeliveryTargets({
    since,
    until: input.until ?? day(28),
    deliveries: input.deliveries ?? [],
    sizes: input.sizes ?? [],
    notices: input.notices ?? 0,
  });

const size = (at: string, bytes: number): AgentMemoryStoreSize => ({
  at,
  entries: bytes / 100,
  bytes,
  byAgent: { agt_juno: { entries: bytes / 100, bytes } },
});

describe("agent memory delivery and store targets (ADR-0726)", () => {
  it("takes the nearest-rank p95 and ends weeks only where a full one fits", () => {
    expect(percentile95([])).toBeNull();
    expect(percentile95([5])).toBe(5);
    // Of 20 values, the 19th: one value above it is the 5% left out.
    expect(percentile95(Array.from({ length: 20 }, (_, index) => index + 1))).toBe(19);
    expect(agentMemoryWeekEnds(since, day(13))).toEqual([day(7)]);
    expect(agentMemoryWeekEnds(since, day(14))).toEqual([day(7), day(14)]);
  });

  it("misses delivery size on one delivery over its budget, however few, and judges within budget only on 30", () => {
    expect(judge({ deliveries: deliveries(1, { characters: 3_001 }) }).size).toMatchObject({
      deliveries: 1,
      over: 1,
      verdict: "missed",
    });
    // A session start keeps the smaller budget.
    expect(
      judge({ deliveries: deliveries(1, { characters: 1_501, trigger: "session_start" }) }).size,
    ).toMatchObject({ over: 1, verdict: "missed" });
    expect(judge({ deliveries: deliveries(29, { characters: 3_000 }) }).size.verdict).toBe(
      "too_few",
    );
    const met = judge({
      deliveries: [
        ...deliveries(20, { characters: 1_500, trigger: "session_start" }),
        ...deliveries(10, { characters: 900, trigger: "prompt" }),
        // A delivery without memory, and a trigger with no memory budget, are not sized.
        ...deliveries(5, { characters: null }),
        ...deliveries(5, { characters: 9_000, trigger: "recall" }),
      ],
    }).size;
    expect(met).toMatchObject({ deliveries: 30, over: 0, verdict: "met" });
    expect(met.triggers).toEqual([
      { trigger: "session_start", budget: 1_500, deliveries: 20, over: 0, max: 1_500, p95: 1_500 },
      { trigger: "tool_call", budget: 3_000, deliveries: 0, over: 0, max: null, p95: null },
      { trigger: "prompt", budget: 1_500, deliveries: 10, over: 0, max: 900, p95: 900 },
    ]);
  });

  it("sums a hook's selection time over its deliveries and judges wall and CPU p95 over 30 hooks", () => {
    // Two deliveries of one hook, 12 ms and 9 ms: 21 ms for the hook, over the 20 ms target.
    const split = [
      ...deliveries(1, { wall: 12_000, cpu: 1_000, hook: "one" }),
      ...deliveries(1, { wall: 9_000, cpu: 1_000, hook: "one" }),
    ];
    // Of 10 hooks, p95 is the slowest: the hook's sum, not either delivery's share of it.
    expect(judge({ deliveries: [...split, ...deliveries(9, { wall: 5_000 })] }).cost).toEqual({
      hooks: 10,
      wallP95: 21_000,
      cpuP95: 5_000,
      verdict: "too_few",
    });
    // Of 40 hooks, the two slowest are the 5% p95 leaves out.
    expect(
      judge({
        deliveries: [
          ...split,
          ...deliveries(1, { wall: 21_000 }),
          ...deliveries(38, { wall: 5_000 }),
        ],
      }).cost,
    ).toMatchObject({ hooks: 40, wallP95: 5_000, verdict: "met" });
    expect(
      judge({
        deliveries: [...deliveries(28, { wall: 5_000 }), ...deliveries(2, { wall: 21_000 })],
      }).cost.verdict,
    ).toBe("missed");
    // CPU alone over the target misses as well.
    expect(judge({ deliveries: deliveries(30, { wall: 5_000, cpu: 20_001 }) }).cost.verdict).toBe(
      "missed",
    );
    // A delivery with no time is no hook in the count.
    expect(judge({ deliveries: deliveries(40) }).cost).toMatchObject({
      hooks: 0,
      verdict: "too_few",
    });
  });

  it("judges week 4's growth against a quarter of week 1's, and misses on any growth notice", () => {
    const weeks = (growth: number[]) => {
      const sizes = [size(since, 0)];
      for (const [at, grown] of growth.entries())
        sizes.push(size(day((at + 1) * 7), sizes.at(-1)!.bytes + grown));
      return sizes;
    };
    const met = judge({ sizes: weeks([8_000, 4_000, 3_000, 2_000]) }).store;
    expect(met).toMatchObject({ target: 2_000, notices: 0, verdict: "met" });
    expect(met.weeks[3]).toMatchObject({
      since: day(21),
      until: day(28),
      bytes: 17_000,
      growthBytes: 2_000,
      growthEntries: 20,
    });
    expect(judge({ sizes: weeks([8_000, 4_000, 3_000, 2_100]) }).store.verdict).toBe("missed");
    expect(judge({ sizes: weeks([8_000, 4_000, 3_000]) }).store.verdict).toBe("too_few");
    expect(judge({ sizes: weeks([8_000]), notices: 1 }).store.verdict).toBe("missed");
    expect(judge({ sizes: weeks([8_000, 4_000, 3_000, 2_000]), notices: 1 }).store.verdict).toBe(
      "missed",
    );
    // A store that shrank in week 1 lets week 4 grow by nothing.
    const shrank = judge({ sizes: [size(since, 5_000), ...weeks([0, 0, 0, 0]).slice(1)] }).store;
    expect(shrank).toMatchObject({ target: 0, verdict: "met" });
    expect(judge({ sizes: [] }).store).toMatchObject({
      weeks: [],
      target: null,
      verdict: "too_few",
    });
  });

  it("judges flatness on week 4's p95 at most 10% above week 1's, each week with 30 samples", () => {
    const flat = (week4: { characters: number; wall: number }, count = 30) =>
      judge({
        deliveries: [
          ...deliveries(30, { characters: 1_000, wall: 10_000, on: 0 }),
          ...deliveries(count, { ...week4, on: 21 }),
        ],
      }).flatness;
    expect(flat({ characters: 1_100, wall: 11_000 }).verdict).toBe("met");
    const missed = flat({ characters: 1_101, wall: 11_000 });
    expect(missed.verdict).toBe("missed");
    expect(missed.measures.map(({ measure, verdict }) => [measure, verdict])).toEqual([
      ["characters", "missed"],
      ["wall", "met"],
      ["cpu", "met"],
    ]);
    expect(flat({ characters: 1_000, wall: 11_001 }).verdict).toBe("missed");
    expect(flat({ characters: 1_000, wall: 10_000 }, 29).verdict).toBe("too_few");
    // Under four weeks nothing is judged, whatever the samples say.
    expect(
      judge({
        until: day(27),
        deliveries: [
          ...deliveries(30, { characters: 1_000, wall: 10_000, on: 0 }),
          ...deliveries(30, { characters: 9_000, wall: 90_000, on: 21 }),
        ],
      }).flatness.verdict,
    ).toBe("too_few");
  });
});
