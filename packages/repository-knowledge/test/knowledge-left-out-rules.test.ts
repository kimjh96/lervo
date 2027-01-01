import { describe, expect, it } from "vitest";

import {
  deliverLeftOutRules,
  knowledgeRuleDeliveredToken,
  knowledgeRuleProfile,
  type KnowledgeRuleProfile,
} from "../src/index.js";

const SCOPE = "scope:\n      paths: [apps/**]";

function rule(id: string, body: string, fields = SCOPE): KnowledgeRuleProfile {
  const ruleId = `rule_${id.padEnd(24, "0")}`;
  const text = `---\nlervo:\n  durableInstruction:\n    ruleId: ${ruleId}\n    ${fields}\n---\n\n# Rule ${id}\n\n${body}\n`;
  return knowledgeRuleProfile(ruleId, text, `sha256:${id}`)!;
}

const first = rule("a1", "A".repeat(600));
const long = rule("b1", "B".repeat(3_000));
const last = rule("c1", "C".repeat(600));
const all = [last, long, first];
const waiting = [first.ruleId, long.ruleId, last.ruleId];
const bring = (
  room: number,
  over: Partial<Parameters<typeof deliverLeftOutRules>[0]> = {},
): ReturnType<typeof deliverLeftOutRules> =>
  deliverLeftOutRules({ rules: all, leftOut: waiting, delivered: {}, room, ...over });

describe("rules a read left out (ADR-1196)", () => {
  it("brings them whole in the order they were left out, and keeps what does not fit waiting", () => {
    const given = bring(2_000);
    expect(given.loadedRuleIds).toEqual([first.ruleId, last.ruleId]);
    expect(given.leftOut).toEqual([long.ruleId]);
    expect(given.text).toContain("A".repeat(600));
    expect(given.text).not.toContain("B".repeat(10));
    expect(given.text.length).toBeLessThanOrEqual(2_000);
    expect(given.delivered).toEqual({
      [first.ruleId]: knowledgeRuleDeliveredToken(first),
      [last.ruleId]: knowledgeRuleDeliveredToken(last),
    });
    // The answer is as long as the room it was given, and no longer.
    expect(bring(given.text.length).loadedRuleIds).toEqual(given.loadedRuleIds);
    expect(bring(given.text.length - 1).loadedRuleIds).toEqual([first.ruleId]);
  });

  it("says nothing when none fits, and forgets none", () => {
    expect(bring(300)).toMatchObject({ text: "", loadedRuleIds: [], leftOut: waiting });
  });

  it("waits no longer for a rule received since, out of force, or now for every action", () => {
    const ended = { ...last, state: "retired" as const };
    const everywhere = rule("d1", "D", "weight: normal");
    const given = bring(9_000, {
      rules: [first, long, ended, everywhere],
      leftOut: [...waiting, everywhere.ruleId, "rule_gone"],
      delivered: { [first.ruleId]: knowledgeRuleDeliveredToken(first) },
    });
    expect(given.loadedRuleIds).toEqual([long.ruleId]);
    expect(given.leftOut).toEqual([]);
  });

  it("brings a rule named by ID, or held in an older text, since neither is its text", () => {
    const token = knowledgeRuleDeliveredToken(first);
    for (const held of [`named:${token}`, "sha256:older"])
      expect(bring(900, { delivered: { [first.ruleId]: held } }).loadedRuleIds).toEqual([
        first.ruleId,
      ]);
  });

  it("shows a reference rule by its title, as any other delivery does", () => {
    const reference = rule("e1", "E".repeat(50), `weight: reference\n    ${SCOPE}`);
    const given = bring(900, { rules: [reference], leftOut: [reference.ruleId] });
    expect(given).toMatchObject({ loadedRuleIds: [], titleRuleIds: [reference.ruleId] });
    expect(given.text).not.toContain("EEEE");
  });
});
