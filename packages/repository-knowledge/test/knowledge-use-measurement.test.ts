import { describe, expect, it } from "vitest";

import { measureKnowledgeUse } from "../src/index.js";

const ruleA = `rule_${"a".repeat(24)}`;
const ruleB = `rule_${"b".repeat(24)}`;

describe("owner rule used share (ADR-0687, invariant 3)", () => {
  it("counts sessions that loaded a rule, and of those the ones that named it", () => {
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
    expect(use.repository).toEqual({ loaded: 3, used: 1, usedShare: 1 / 3 });
    expect(use.byAdapter).toEqual({
      claude: { loaded: 2, used: 1, usedShare: 0.5 },
      codex: { loaded: 1, used: 0, usedShare: 0 },
    });
    expect(use.byRule[ruleA]).toEqual({
      loaded: 2,
      used: 1,
      usedShare: 0.5,
      byAdapter: {
        claude: { loaded: 1, used: 1, usedShare: 1 },
        codex: { loaded: 1, used: 0, usedShare: 0 },
      },
    });
    expect(use.byRule[ruleB]).toMatchObject({ loaded: 1, used: 0, usedShare: 0 });
    expect(use.namedWithoutDelivery).toEqual({ [ruleA]: 1, [ruleB]: 1 });
  });

  it("reports no share where nothing was loaded, never zero", () => {
    expect(measureKnowledgeUse({ deliveries: [], acknowledgements: [] })).toEqual({
      repository: { loaded: 0, used: 0, usedShare: null },
      byAdapter: {},
      byRule: {},
      namedWithoutDelivery: {},
    });
  });
});
