import { describe, expect, it } from "vitest";

import {
  acknowledgedKnowledgeDigests,
  decideKnowledgeGate,
  knowledgeDeliverySetDigest,
  knowledgeGateBasis,
  knowledgeRuleSetDigest,
  type KnowledgeItem,
  type KnowledgeItemChange,
  type KnowledgeVersion,
} from "../src/index.js";

const hash = (digit: string) => `sha256:${digit.repeat(64)}`;
const ruleId = `rule_${"a".repeat(24)}`;
const profileId = `profile_${"a".repeat(24)}`;

function version(number: number, itemChanges: KnowledgeItemChange[]): KnowledgeVersion {
  return {
    version: number,
    manifestDigest: hash("0"),
    baseVersion: number - 1,
    requestId: `kwr_${String(number).repeat(24)}`,
    writer: "local",
    ruleSetDigest: hash("0"),
    itemChanges,
    publishedAt: "2026-12-01T00:00:00.000Z",
  };
}

const rule = (contentHash: string): KnowledgeItem => ({
  itemId: ruleId,
  kind: "owner_rule",
  contentHash,
});

// v1 states the rule, v2 adds a rebuildable skill, v3 gives the rule a lifecycle profile.
const versions = [
  version(1, [{ itemId: ruleId, kind: "owner_rule", change: "added", contentHash: hash("1") }]),
  version(2, [
    { itemId: "skill_review", kind: "learned_skill", change: "added", contentHash: hash("2") },
  ]),
  version(3, [
    { itemId: profileId, kind: "rule_profile", change: "added", contentHash: hash("3") },
  ]),
];
const textDigest = knowledgeRuleSetDigest([rule(hash("1"))]);
const profiled = knowledgeDeliverySetDigest([
  rule(hash("1")),
  { itemId: profileId, kind: "rule_profile", contentHash: hash("3") },
]);

describe("the acknowledged delivery set (rule lifecycle, Noel's conditions)", () => {
  it("restores the delivery set at the acknowledged version from the store's history", () => {
    expect(
      acknowledgedKnowledgeDigests({ versions }, "store", {
        version: 3,
        ruleSetDigest: textDigest,
      }),
    ).toEqual({ deliverySetDigest: profiled, ruleSetDigest: textDigest });
    // Without a profile, the delivery set is the rule text alone.
    expect(
      acknowledgedKnowledgeDigests({ versions }, "store", {
        version: 2,
        ruleSetDigest: textDigest,
      }),
    ).toEqual({ deliverySetDigest: textDigest, ruleSetDigest: textDigest });
  });

  it("is no basis when the restored rule text is not the text the acknowledgement recorded", () => {
    // Recorded while the repository held its rules: the checkout's digest beside a store version.
    expect(
      acknowledgedKnowledgeDigests({ versions }, "store", {
        version: 3,
        ruleSetDigest: hash("9"),
      }),
    ).toBeNull();
  });

  it("compares the checkout's digest as recorded while the repository holds its rules", () => {
    expect(
      acknowledgedKnowledgeDigests({ versions }, "repository", {
        version: 3,
        ruleSetDigest: hash("9"),
      }),
    ).toEqual({ deliverySetDigest: hash("9"), ruleSetDigest: hash("9") });
    expect(acknowledgedKnowledgeDigests({ versions }, "repository", undefined)).toBeNull();
  });
});

describe("the acknowledgement gate (delivery, Enforcement points)", () => {
  const current = { deliverySetDigest: profiled, ruleSetDigest: textDigest };
  const acknowledged = (deliverySetDigest: string, ruleSetDigest: string) =>
    knowledgeGateBasis({
      acknowledgement: { version: 2, digests: { deliverySetDigest, ruleSetDigest } },
      baselineDeliverySetDigest: hash("8"),
    });

  it("holds nothing for a version whose delivery set is unchanged", () => {
    // v2 changed only a rebuildable item: the digest the session acknowledged at v1 still holds.
    const atVersionOne = acknowledgedKnowledgeDigests({ versions }, "store", {
      version: 1,
      ruleSetDigest: textDigest,
    })!;
    const atVersionTwo = acknowledgedKnowledgeDigests({ versions }, "store", {
      version: 2,
      ruleSetDigest: textDigest,
    })!;
    expect(atVersionOne).toEqual(atVersionTwo);
    expect(
      decideKnowledgeGate({
        actor: "agent",
        basis: knowledgeGateBasis({
          acknowledgement: { version: 1, digests: atVersionOne },
          baselineDeliverySetDigest: null,
        }),
        current: atVersionTwo,
      }),
    ).toEqual({
      outcome: "allowed",
      acknowledgedRuleSetDigest: textDigest,
      currentRuleSetDigest: textDigest,
      basis: "acknowledgement",
    });
  });

  it("holds a profile change with equal rule-set digests, and a text change with different ones", () => {
    expect(
      decideKnowledgeGate({ actor: "agent", basis: acknowledged(textDigest, textDigest), current }),
    ).toMatchObject({
      outcome: "held",
      acknowledgedRuleSetDigest: textDigest,
      currentRuleSetDigest: textDigest,
    });
    expect(
      decideKnowledgeGate({ actor: "agent", basis: acknowledged(hash("7"), hash("7")), current }),
    ).toMatchObject({
      outcome: "held",
      acknowledgedRuleSetDigest: hash("7"),
      currentRuleSetDigest: textDigest,
    });
  });

  it("compares a session that never acknowledged from its baseline, recorded as no acknowledgement", () => {
    const baseline = (digest: string | null) =>
      knowledgeGateBasis({ acknowledgement: null, baselineDeliverySetDigest: digest });
    expect(decideKnowledgeGate({ actor: "agent", basis: baseline(profiled), current })).toEqual({
      outcome: "allowed",
      acknowledgedRuleSetDigest: null,
      currentRuleSetDigest: textDigest,
      basis: "baseline",
    });
    expect(
      decideKnowledgeGate({ actor: "agent", basis: baseline(hash("8")), current }),
    ).toMatchObject({ outcome: "held", acknowledgedRuleSetDigest: null, basis: "baseline" });
    // A session that never received rules has nothing to compare from.
    expect(decideKnowledgeGate({ actor: "agent", basis: baseline(null), current })).toMatchObject({
      outcome: "held",
      basis: "none",
    });
  });

  it("never holds an actor it does not identify as an agent session", () => {
    expect(
      decideKnowledgeGate({
        actor: "unmanaged",
        basis: acknowledged(hash("7"), hash("7")),
        current,
      }),
    ).toEqual({
      outcome: "allowed",
      acknowledgedRuleSetDigest: null,
      currentRuleSetDigest: textDigest,
      basis: "acknowledgement",
    });
  });
});
