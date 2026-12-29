// ADR-0719: the rules that apply to every action are built once into a set and delivered in full,
// in whole-rule parts that each fit one provider hook answer.
import { describe, expect, it } from "vitest";

import {
  buildRepositoryRuleSet,
  knowledgeRuleDeliveredToken,
  knowledgeRuleProfile,
  knowledgeRuleRepositoryWide,
  REPOSITORY_RULE_PART_HANDLERS,
  REPOSITORY_RULE_SET_SCHEMA_VERSION,
  repositoryRulePartCharacters,
  repositoryRuleSetParts,
  type KnowledgeRuleProfile,
} from "../src/index.js";

/** Claude Code's per-handler limit as the Claude adapter declares it. */
const CLAUDE_CONTEXT_CHARACTER_LIMIT = 9000;

/**
 * The 22 owner rules in force on 2026-12-04, as their IDs and the length of the Markdown each is
 * delivered as. A session that day received two of them after a hook ran out of time; the room
 * rule `rule_177a0e8b58c8af7e0286aebc` was one of those left out.
 */
const RECORDED: readonly (readonly [string, number])[] = [
  ["rule_0336b0ee4538fd7f38960406", 323],
  ["rule_045d5b41b390201d382413d9", 265],
  ["rule_177a0e8b58c8af7e0286aebc", 301],
  ["rule_2996940dd8a3686d13f553ee", 641],
  ["rule_3b62d85bafe2540aa3698853", 251],
  ["rule_4506ba89347d1c01582d2042", 292],
  ["rule_47f86f8d8b624c4f7a7a3fc8", 441],
  ["rule_5185fc208521479a029d1200", 524],
  ["rule_53ad90c706c3bb565c226236", 1057],
  ["rule_55bb7dadb2f08c7790da4fb8", 218],
  ["rule_5793ebf6ffa6982e41f8f85b", 692],
  ["rule_5a63f6742d2f8d6e96164197", 387],
  ["rule_63008abb99fe1426811605cb", 405],
  ["rule_63422dba20862ac6ceb883ae", 1067],
  ["rule_71ba2fb394f82b0827829cd2", 448],
  ["rule_73ebb907f72f2ffa9e369aae", 789],
  ["rule_7f11dd72b08f5960b6cf9233", 377],
  ["rule_8180771a54e835cb613c5e2e", 199],
  ["rule_99b09a6c93b6c1f4caf174d9", 379],
  ["rule_9e8793dd03de606e27251917", 589],
  ["rule_d7e163ddf1f4f9191f103bc3", 484],
  ["rule_f6e52295867557027b02aa7c", 438],
];

function rule(ruleId: string, fields: string, body: string): KnowledgeRuleProfile {
  const text = `---\nlervo:\n  durableInstruction:\n    ruleId: ${ruleId}\n${fields
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => `    ${line}`)
    .join("\n")}\n---\n\n# Rule ${ruleId}\n\n${body}\n`;
  return knowledgeRuleProfile(ruleId, text, `sha256:${ruleId}`)!;
}

const source = {
  authority: "store" as const,
  emptyHost: false,
  version: 303,
  ruleSetDigest: "sha256:rules",
  deliverySetDigest: "sha256:delivery",
  unreadable: [],
};

describe("the set of rules that apply to every action", () => {
  it("holds every rule in force with no narrower scope, in full and in rule ID order", () => {
    const rules = [
      rule("rule_b", "weight: reference", "Reference body."),
      rule("rule_a", "state: dormant\ndormantBecause: unused", "Dormant body."),
      rule("rule_c", "scope:\n  paths: [apps/**]", "Path body."),
      rule("rule_d", "state: retired", "Retired body."),
      rule("rule_e", "scope:\n  roles: [reviewer]", "Role body."),
    ];
    expect(rules.map(knowledgeRuleRepositoryWide)).toEqual([true, true, false, false, false]);
    const set = buildRepositoryRuleSet(source, rules);
    expect(set.rules.map((entry) => entry.ruleId)).toEqual(["rule_a", "rule_b"]);
    expect(set.rules[0]!.block).toBe("Owner rule rule_a:\n# Rule rule_a\n\nDormant body.");
    expect(set).toMatchObject({
      schemaVersion: REPOSITORY_RULE_SET_SCHEMA_VERSION,
      version: 303,
      unreadable: [],
    });
  });

  it("names the sentences a later rule took the place of, after the rule's own text", () => {
    const partly = {
      ...rule("rule_a", "", "Ask first. Keep the log."),
      replacedParts: [{ by: "rule_b", sentences: ["Ask first."], checkRef: "sha256:c" }],
    };
    const { block, contentHash } = buildRepositoryRuleSet(source, [partly]).rules[0]!;
    // The set says what a session holds by the parts as well as the text.
    expect(contentHash).toBe(knowledgeRuleDeliveredToken(partly));
    expect(contentHash).not.toBe(partly.contentHash);
    expect(block.startsWith("Owner rule rule_a:\n# Rule rule_a\n\nAsk first. Keep the log.")).toBe(
      true,
    );
    expect(block.slice(block.indexOf("Keep the log."))).toMatch(/rule_b[\s\S]*Ask first\./u);
  });

  it("holds a narrower rule judged in the agent's words, and no other narrower rule (ADR-1050)", () => {
    const judgedAt = (
      profile: KnowledgeRuleProfile,
      ...points: ("turn_words" | "tool_call")[]
    ): KnowledgeRuleProfile => ({
      ...profile,
      enforcement: {
        basedOn: "sha256:r",
        points: points.map((point) => ({ point, check: "a check" })),
        none: null,
        noMechanism: [],
        by: "lervo",
        evidenceRefs: [],
        decidedAt: "2026-12-27T00:00:00.000Z",
      },
    });
    const review = "scope:\n  actions: [review]";
    const rules = [
      judgedAt(rule("rule_words", review, "Say this."), "turn_words"),
      judgedAt(rule("rule_both", review, "Do and say this."), "tool_call", "turn_words"),
      judgedAt(rule("rule_acts", review, "Do this."), "tool_call"),
      rule("rule_unplaced", review, "Not placed yet."),
      judgedAt(rule("rule_gone", `${review}\nstate: retired`, "Gone."), "turn_words"),
    ];
    const set = buildRepositoryRuleSet(source, rules);
    expect(set.rules.map((entry) => entry.ruleId)).toEqual(["rule_both", "rule_words"]);
    expect(set.rules[1]!.block).toContain("Say this.");
  });

  it("splits into parts of whole rules, each within the limit, and never cuts a rule", () => {
    const rules = Array.from({ length: 9 }, (_, index) => ({ block: `${index}`.repeat(1000) }));
    const parts = repositoryRuleSetParts(rules, 2500);
    expect(parts.map((part) => part.length)).toEqual([2, 2, 2, 2, 1]);
    for (const part of parts)
      expect(part.map((entry) => entry.block).join("\n\n").length).toBeLessThanOrEqual(2500);
    expect(parts.flat()).toEqual(rules);
    // A rule longer than a part fills one alone, whole.
    const long = repositoryRuleSetParts([{ block: "a" }, { block: "b".repeat(3000) }], 2500);
    expect(long).toEqual([[{ block: "a" }], [{ block: "b".repeat(3000) }]]);
  });

  it("replays the rules of 2026-12-04: every rule, the room rule included, in two parts", () => {
    const rules = RECORDED.map(([ruleId, length]) =>
      rule(ruleId, "", "x".repeat(Math.max(1, length - `# Rule ${ruleId}\n\n`.length))),
    );
    const set = buildRepositoryRuleSet(source, rules);
    const parts = repositoryRuleSetParts(
      set.rules,
      repositoryRulePartCharacters(CLAUDE_CONTEXT_CHARACTER_LIMIT),
    );
    expect(parts.length).toBe(2);
    expect(parts.length).toBeLessThanOrEqual(REPOSITORY_RULE_PART_HANDLERS);
    const delivered = parts.flat().map((entry) => entry.ruleId);
    expect(delivered).toEqual(RECORDED.map(([ruleId]) => ruleId));
    expect(delivered).toContain("rule_177a0e8b58c8af7e0286aebc");
    for (const part of parts)
      expect(part.map((entry) => entry.block).join("\n\n").length).toBeLessThanOrEqual(
        repositoryRulePartCharacters(CLAUDE_CONTEXT_CHARACTER_LIMIT),
      );
  });
});
