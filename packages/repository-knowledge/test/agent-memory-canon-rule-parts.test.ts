import { PROVIDER_JSON_SHARED_CONTEXT_CHARACTERS } from "@lervo/schemas";
import { describe, expect, it } from "vitest";

import {
  AGENT_MEMORY_CANON_RULE_CHARACTERS,
  agentMemoryCanonRuleParts,
  agentMemoryCanonSharedRules,
} from "../src/agent-memory-canon-contract.js";

const rule = (at: number, text: string) => ({
  ruleId: `rule_${String(at).padStart(24, "0")}`,
  title: "",
  text,
});
const rules = (count: number, text: string) =>
  Array.from({ length: count }, (_, at) => rule(at, text));
const sent = (parts: ReturnType<typeof agentMemoryCanonRuleParts>) =>
  parts.map((part) => agentMemoryCanonSharedRules(part).length);

describe("the parts of the owner rules a lesson check sends (ADR-0852, ADR-1092)", () => {
  it.each([
    ["one-line rules", rules(900, "Never squash.")],
    ["rules full of quotes and new lines", rules(60, '"No"\n'.repeat(100))],
    ["rules of no text", rules(1_200, "")],
  ])("keeps %s within what a call may share, each rule whole and in order", (_name, all) => {
    const parts = agentMemoryCanonRuleParts(all);
    expect(parts.flat()).toEqual(all);
    expect(parts.length).toBeGreaterThan(1);
    const longest = Math.max(...sent(parts));
    expect(longest).toBeLessThanOrEqual(PROVIDER_JSON_SHARED_CONTEXT_CHARACTERS);
    // Full, too: one more rule would not have fitted, so no call is spent on half a part.
    const one = JSON.stringify(all[0]).length + 1;
    expect(sent(parts)[0]! + one).toBeGreaterThan(PROVIDER_JSON_SHARED_CONTEXT_CHARACTERS);
  });

  it("cuts longer rules by their words, as before", () => {
    const half = "x".repeat(AGENT_MEMORY_CANON_RULE_CHARACTERS / 2);
    expect(agentMemoryCanonRuleParts(rules(4, half)).map((part) => part.length)).toEqual([2, 2]);
    expect(agentMemoryCanonRuleParts(rules(2, `${half}x`)).map((part) => part.length)).toEqual([
      1, 1,
    ]);
  });

  it("leaves out only a rule past a bound on its own", () => {
    const [first, last] = [rule(1, "Keep."), rule(4, "Keep too.")];
    const long = rule(2, "x".repeat(AGENT_MEMORY_CANON_RULE_CHARACTERS + 1));
    const marks = rule(3, '"'.repeat(PROVIDER_JSON_SHARED_CONTEXT_CHARACTERS / 2));
    expect(agentMemoryCanonRuleParts([first, long, marks, last])).toEqual([[first, last]]);
  });
});
