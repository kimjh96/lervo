import { describe, expect, it } from "vitest";

import {
  countRepeatOutcomes,
  judgeAgentMemoryTargets,
  measureRepeatedMistakes,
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
    ...overrides,
  };
}

const use = (loaded: number, used: number, loadedUnacknowledged = 0): KnowledgeUseCount => ({
  loaded,
  used,
  usedShare: loaded === 0 ? null : used / loaded,
  loadedUnacknowledged,
});

/** A window whose judge said `repeats` and `different` so often and left `unjudged` open. */
const mistakes = (repeats: number, different: number, unjudged = 0) =>
  measureRepeatedMistakes({ ...countRepeatOutcomes([]), repeats, different, unjudged });

const baselineRepeated = mistakes(40, 60);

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
      repeated: mistakes(0, 0),
      baselineRepeated,
      ...deliveries,
      byReceiver: {},
    });
    expect(targets.withLesson.verdict).toBe("too_few");
    expect(targets.repeated.verdict).toBe("too_few");
    expect(targets.used).toEqual({ used: 0, delivered: 0, share: null, verdict: "too_few" });
    expect(targets.unusedAgents).toEqual({ received: 0, agents: [], verdict: "too_few" });
  });

  it("judges repeated mistakes against half the baseline, and only when the open ones cannot turn it", () => {
    const judge = (repeated = mistakes(0, 0), baseline = baselineRepeated) =>
      judgeAgentMemoryTargets({
        corrections: corrections(),
        repeated,
        baselineRepeated: baseline,
        ...deliveries,
        byReceiver: {},
      }).repeated;
    expect(judge(mistakes(6, 24))).toEqual({
      share: 0.2,
      baselineShare: 0.4,
      target: 0.2,
      verdict: "met",
    });
    expect(judge(mistakes(7, 24)).verdict).toBe("missed");
    // 5 of 30 meets it, but two more without an answer could make it 7 of 32.
    expect(judge(mistakes(5, 25, 2)).verdict).toBe("undecided");
    expect(judge(mistakes(5, 25, 1)).verdict).toBe("met");
    // 9 of 30 misses it, though 20 more without an answer could still make it 9 of 50.
    expect(judge(mistakes(9, 21, 20)).verdict).toBe("undecided");
    expect(judge(mistakes(9, 21, 10)).verdict).toBe("missed");
    expect(judge(mistakes(0, 29)).verdict).toBe("too_few");
    expect(judge(mistakes(0, 29, 500)).verdict).toBe("too_few");
    expect(judge(mistakes(6, 24), mistakes(12, 17)).verdict).toBe("no_baseline");
  });

  it("judges corrections with a lesson only over enough works and against a rate before", () => {
    const judge = (withLesson: CorrectionRate, beforeLesson: CorrectionRate) =>
      judgeAgentMemoryTargets({
        corrections: corrections({ withLesson, beforeLesson }),
        repeated: mistakes(0, 0),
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
      repeated: mistakes(0, 0),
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
      repeated: mistakes(0, 0),
      baselineRepeated,
      ...deliveries,
      byReceiver: { agt_juno: use(1, 1) },
    });
    expect(targets.used).toMatchObject({ share: 1, verdict: "too_few" });
    expect(targets.unusedAgents.verdict).toBe("too_few");
    const enough = judgeAgentMemoryTargets({
      corrections: corrections(),
      repeated: mistakes(0, 0),
      baselineRepeated,
      ...deliveries,
      byReceiver: { agt_juno: use(30, 8), agt_noel: use(5, 1) },
    });
    expect(enough.used.verdict).toBe("met");
    expect(enough.unusedAgents).toEqual({ received: 2, agents: [], verdict: "met" });
  });
});
