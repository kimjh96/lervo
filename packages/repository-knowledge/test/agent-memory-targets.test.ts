import { describe, expect, it } from "vitest";

import {
  judgeAgentMemoryTargets,
  type AgentMemoryCorrections,
  type CorrectionRate,
  type KnowledgeUseCount,
} from "../src/index.js";

const rate = (works: number, corrected: number): CorrectionRate => ({
  works,
  corrected,
  share: works === 0 ? null : corrected / works,
});

function corrections(overrides: Partial<AgentMemoryCorrections> = {}): AgentMemoryCorrections {
  return {
    all: rate(0, 0),
    pathsUnread: 0,
    withLesson: rate(0, 0),
    beforeLesson: rate(0, 0),
    withoutLesson: rate(0, 0),
    repeated: { corrected: 0, repeated: 0, fileShare: null },
    ...overrides,
  };
}

const use = (loaded: number, used: number, loadedUnacknowledged = 0): KnowledgeUseCount => ({
  loaded,
  used,
  usedShare: loaded === 0 ? null : used / loaded,
  loadedUnacknowledged,
});

const baselineRepeated = { corrected: 110, repeated: 53, fileShare: 0.2 };

// The delivery and store targets have their own tests; these windows carry none of their data.
const deliveries = {
  since: "2026-12-06T00:00:00.000Z",
  until: "2026-12-07T00:00:00.000Z",
  deliveries: [],
  sizes: [],
  notices: 0,
};

describe("agent memory report targets (ADR-0726)", () => {
  it("judges nothing on a window with no data", () => {
    const targets = judgeAgentMemoryTargets({
      corrections: corrections(),
      baselineRepeated,
      ...deliveries,
      byReceiver: {},
    });
    expect(targets.withLesson.verdict).toBe("too_few");
    expect(targets.repeated.verdict).toBe("too_few");
    expect(targets.used).toEqual({ used: 0, delivered: 0, share: null, verdict: "too_few" });
    expect(targets.unusedAgents).toEqual({ received: 0, agents: [], verdict: "too_few" });
  });

  it("judges repeated corrections against half the baseline window's file share", () => {
    const judge = (corrected: number, fileShare: number, baseline = baselineRepeated) =>
      judgeAgentMemoryTargets({
        corrections: corrections({ repeated: { corrected, repeated: corrected, fileShare } }),
        baselineRepeated: baseline,
        ...deliveries,
        byReceiver: {},
      }).repeated;
    // Every work repeats on some file here: only the share of files is judged.
    expect(judge(30, 0.1)).toMatchObject({ verdict: "met", share: 0.1, target: 0.1 });
    expect(judge(30, 0.11)).toMatchObject({ verdict: "missed", share: 0.11, baselineShare: 0.2 });
    expect(judge(29, 0).verdict).toBe("too_few");
    expect(judge(30, 0.1, { ...baselineRepeated, corrected: 29 }).verdict).toBe("no_baseline");
  });

  it("judges corrections with a lesson only over enough works and against a rate before", () => {
    const judge = (withLesson: CorrectionRate, beforeLesson: CorrectionRate) =>
      judgeAgentMemoryTargets({
        corrections: corrections({ withLesson, beforeLesson }),
        baselineRepeated,
        ...deliveries,
        byReceiver: {},
      }).withLesson;
    expect(judge(rate(75, 34), rate(618, 175)).verdict).toBe("missed");
    expect(judge(rate(30, 3), rate(100, 30)).verdict).toBe("met");
    expect(judge(rate(29, 0), rate(100, 30)).verdict).toBe("too_few");
    expect(judge(rate(30, 0), rate(0, 0)).verdict).toBe("no_baseline");
    // A rate before the lessons over fewer works than the minimum is no baseline (Bora, #1372).
    expect(judge(rate(30, 12), rate(1, 1)).verdict).toBe("no_baseline");
    expect(judge(rate(30, 0), rate(29, 0)).verdict).toBe("no_baseline");
    expect(judge(rate(30, 0), rate(30, 0)).verdict).toBe("met");
  });

  it("counts every delivered text in the used share, and names an agent that never acknowledged", () => {
    const targets = judgeAgentMemoryTargets({
      corrections: corrections(),
      baselineRepeated,
      ...deliveries,
      byReceiver: {
        // Used 8 of 10 in acknowledged sessions, with 30 more delivered to sessions that never were.
        agt_juno: use(10, 8, 30),
        // Five texts, never acknowledged: exactly the agent the target is for.
        agt_noel: use(0, 0, 5),
        agt_orin: use(2, 0, 2),
      },
    });
    expect(targets.used).toEqual({ used: 8, delivered: 49, share: 8 / 49, verdict: "missed" });
    expect(targets.unusedAgents).toEqual({
      received: 2,
      agents: [{ agentId: "agt_noel", delivered: 5 }],
      verdict: "missed",
    });
  });

  it("does not judge the used share from fewer texts than the minimum", () => {
    const targets = judgeAgentMemoryTargets({
      corrections: corrections(),
      baselineRepeated,
      ...deliveries,
      byReceiver: { agt_juno: use(1, 1) },
    });
    expect(targets.used).toMatchObject({ share: 1, verdict: "too_few" });
    expect(targets.unusedAgents.verdict).toBe("too_few");
    const enough = judgeAgentMemoryTargets({
      corrections: corrections(),
      baselineRepeated,
      ...deliveries,
      byReceiver: { agt_juno: use(30, 8), agt_noel: use(5, 1) },
    });
    expect(enough.used.verdict).toBe("met");
    expect(enough.unusedAgents).toEqual({ received: 2, agents: [], verdict: "met" });
  });
});
