// ADR-0782: the statement's profile records each held rule it left in force, with a closed reason,
// and the held rules it merged as its sources; a malformed record is never read as one.
import { describe, expect, it } from "vitest";

import {
  knowledgeRuleHeldKept,
  knowledgeRuleLinks,
  parseKnowledgeRuleProfile,
  serializeKnowledgeRuleProfile,
  validKnowledgeRuleHeldKept,
  type StoredKnowledgeRuleProfile,
} from "../src/index.js";

const own = `rule_${"0".repeat(24)}`;
const rule = (digit: string) => `rule_${digit.repeat(24)}`;

describe("the held rules a statement keeps", () => {
  it("keeps each held rule its version did not supersede, sorted, with why", () => {
    expect(
      knowledgeRuleHeldKept({
        ownRuleId: own,
        heldRuleIds: [rule("c"), rule("a"), rule("b"), rule("a"), own, rule("d")],
        checkedKept: [{ ruleId: rule("a"), reason: "scope_not_shared" }],
        checkedReplacedRuleIds: [rule("b"), rule("d")],
        replacedRuleIds: [rule("d")],
      }),
    ).toEqual([
      { ruleId: rule("a"), reason: "scope_not_shared" },
      // Found superseded by the check, left in force by the version: its text changed.
      { ruleId: rule("b"), reason: "rule_changed" },
      // Held, never judged.
      { ruleId: rule("c"), reason: "check_not_run" },
    ]);
  });

  it("records at most the classifier's bound", () => {
    const held = Array.from(
      { length: 20 },
      (_, index) => `rule_${index.toString(16).padStart(24, "0")}`,
    );
    const kept = knowledgeRuleHeldKept({
      ownRuleId: own,
      heldRuleIds: held,
      checkedKept: [],
      checkedReplacedRuleIds: [],
      replacedRuleIds: [],
    });
    expect(kept).toHaveLength(16);
    expect(validKnowledgeRuleHeldKept(kept, own)).toBe(true);
  });

  it("leaves out the rules given last past the bound, whatever their IDs", () => {
    const held = Array.from(
      { length: 18 },
      (_, index) => `rule_${(100 - index).toString(16).padStart(24, "0")}`,
    );
    const kept = knowledgeRuleHeldKept({
      ownRuleId: own,
      heldRuleIds: held,
      checkedKept: [],
      checkedReplacedRuleIds: [],
      replacedRuleIds: [],
    });
    expect(kept.map((entry) => entry.ruleId)).toEqual(held.slice(0, 16).reverse());
  });

  it("refuses a record that is not a list of distinct rules with a closed reason", () => {
    const kept = { ruleId: rule("a"), reason: "unrelated" };
    expect(validKnowledgeRuleHeldKept([kept], own)).toBe(true);
    expect(validKnowledgeRuleHeldKept([], own)).toBe(true);
    for (const invalid of [
      null,
      {},
      [kept, kept],
      [{ ...kept, ruleId: own }],
      [{ ...kept, ruleId: "rule_short" }],
      [{ ...kept, reason: "conflict_check" }],
      [{ ...kept, text: "the rule's words" }],
      [{ ruleId: rule("a") }],
    ])
      expect(validKnowledgeRuleHeldKept(invalid, own)).toBe(false);
  });
});

describe("the sources a rule lists", () => {
  it("adds each rule after the ones it listed, once, and leaves none out", () => {
    expect(knowledgeRuleLinks(undefined, [])).toBeUndefined();
    expect(knowledgeRuleLinks(undefined, [rule("b"), rule("a")])).toEqual([rule("a"), rule("b")]);
    expect(knowledgeRuleLinks([rule("c")], [rule("a"), rule("c")])).toEqual([rule("c"), rule("a")]);
    const listed = Array.from(
      { length: 64 },
      (_, index) => `rule_${index.toString(16).padStart(24, "0")}`,
    );
    expect(knowledgeRuleLinks(listed, [rule("f")])).toEqual([...listed, rule("f")]);
  });
});

describe("the profile that records them", () => {
  const profile: StoredKnowledgeRuleProfile = {
    schemaVersion: 1,
    ruleId: own,
    basedOn: `sha256:${"e".repeat(64)}`,
    state: "active",
    weight: "normal",
    raisedByLervo: false,
    scope: { paths: [], roles: [], phases: [], actions: [] },
    dormantBecause: null,
    supersededBy: null,
    retiredBecause: null,
  } as StoredKnowledgeRuleProfile;
  const parsed = (value: unknown) =>
    parseKnowledgeRuleProfile(new TextEncoder().encode(JSON.stringify(value)));

  it("reads both records back, and a profile without them as recording none", () => {
    expect(parsed(profile)).toEqual(profile);
    const recorded = {
      ...profile,
      heldKept: [{ ruleId: rule("a"), reason: "check_failed" as const }],
      mergedFrom: [rule("b")],
    };
    expect(parseKnowledgeRuleProfile(serializeKnowledgeRuleProfile(recorded))).toEqual(recorded);
  });

  it("never reads a malformed record as one", () => {
    expect(parsed({ ...profile, heldKept: [{ ruleId: own, reason: "unrelated" }] })).toBeNull();
    expect(parsed({ ...profile, heldKept: [{ ruleId: rule("a"), reason: "maybe" }] })).toBeNull();
    expect(parsed({ ...profile, partlyReplaces: [rule("c")] })).not.toBeNull();
    expect(parsed({ ...profile, partlyReplaces: [own] })).toBeNull();
    const many = Array.from(
      { length: 65 },
      (_, index) => `rule_${(index + 1).toString(16).padStart(24, "0")}`,
    );
    expect(parsed({ ...profile, partlyReplaces: many })).not.toBeNull();
    expect(parsed({ ...profile, mergedFrom: many })).toBeNull();
    expect(parsed({ ...profile, mergedFrom: many.slice(1) })).not.toBeNull();
    expect(parsed({ ...profile, mergedFrom: [] })).toBeNull();
    expect(parsed({ ...profile, mergedFrom: [own] })).toBeNull();
    expect(parsed({ ...profile, mergedFrom: [rule("a"), rule("a")] })).toBeNull();
  });
});
