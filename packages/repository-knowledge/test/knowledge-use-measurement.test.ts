import { describe, expect, it } from "vitest";

import { measureKnowledgeUse } from "../src/index.js";

const ruleA = `rule_${"a".repeat(24)}`;
const ruleB = `rule_${"b".repeat(24)}`;

describe("owner rule used share (ADR-0687, invariant 3)", () => {
  it("counts rule loads in acknowledged sessions, and of those the ones named", () => {
    const use = measureKnowledgeUse({
      deliveries: [
        { sessionDigest: "s1", adapter: "claude", loadedRuleIds: [ruleA, ruleB] },
        // A second load in the same session, after a compaction, counts once.
        { sessionDigest: "s1", adapter: "claude", loadedRuleIds: [ruleA] },
        { sessionDigest: "s2", adapter: "codex", loadedRuleIds: [ruleA] },
        { sessionDigest: "s3", adapter: "claude", loadedRuleIds: [] },
      ],
      acknowledgements: [
        { sessionDigest: "s1", appliedRuleIds: [ruleA] },
        { sessionDigest: "s1", appliedRuleIds: [ruleA] },
        // Named where it was never loaded: not used, counted apart.
        { sessionDigest: "s2", appliedRuleIds: [ruleB] },
        { sessionDigest: "s3", appliedRuleIds: [ruleA] },
      ],
    });
    // Three rule loads: s1 loaded A and B, s2 loaded A.
    expect(use.repository).toEqual({
      loaded: 3,
      used: 1,
      usedShare: 1 / 3,
      loadedUnacknowledged: 0,
    });
    expect(use.byAdapter).toEqual({
      claude: { loaded: 2, used: 1, usedShare: 0.5, loadedUnacknowledged: 0 },
      codex: { loaded: 1, used: 0, usedShare: 0, loadedUnacknowledged: 0 },
    });
    expect(use.byRule[ruleA]).toEqual({
      loaded: 2,
      used: 1,
      usedShare: 0.5,
      loadedUnacknowledged: 0,
      byAdapter: {
        claude: { loaded: 1, used: 1, usedShare: 1, loadedUnacknowledged: 0 },
        codex: { loaded: 1, used: 0, usedShare: 0, loadedUnacknowledged: 0 },
      },
    });
    expect(use.byRule[ruleB]).toMatchObject({ loaded: 1, used: 0, usedShare: 0 });
    expect(use.namedWithoutDelivery).toEqual({ [ruleA]: 1, [ruleB]: 1 });
  });

  it("leaves a share unknown, never zero, while the session that loaded the rule never acknowledged", () => {
    const use = measureKnowledgeUse({
      deliveries: [{ sessionDigest: "s1", adapter: "claude", loadedRuleIds: [ruleA] }],
      acknowledgements: [],
    });
    expect(use.byRule[ruleA]).toMatchObject({
      loaded: 0,
      used: 0,
      usedShare: null,
      loadedUnacknowledged: 1,
    });
    expect(use.repository).toEqual({
      loaded: 0,
      used: 0,
      usedShare: null,
      loadedUnacknowledged: 1,
    });
  });

  it("counts a session whose acknowledgement applied none as not using what it loaded", () => {
    const use = measureKnowledgeUse({
      deliveries: [{ sessionDigest: "s1", adapter: "claude", loadedRuleIds: [ruleA] }],
      acknowledgements: [{ sessionDigest: "s1", appliedRuleIds: [] }],
    });
    expect(use.byRule[ruleA]).toMatchObject({ loaded: 1, used: 0, usedShare: 0 });
  });

  it("reports no share where nothing was loaded, never zero", () => {
    expect(measureKnowledgeUse({ deliveries: [], acknowledgements: [] })).toEqual({
      repository: { loaded: 0, used: 0, usedShare: null, loadedUnacknowledged: 0 },
      byAdapter: {},
      byRule: {},
      namedWithoutDelivery: {},
    });
  });
});
