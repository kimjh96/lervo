import { describe, expect, it } from "vitest";

import { KNOWLEDGE_RULE_ACTIONS } from "../src/knowledge-rule-profile.js";
import {
  knowledgeRuleReviewPoints,
  knowledgeRulesReviewReaches,
  type KnowledgeRuleReviewRule,
} from "../src/knowledge-rule-review.js";

const rule = (
  ruleId: string,
  scope: Partial<KnowledgeRuleReviewRule["scope"]>,
  points: { point: string; check: string }[] | null = [{ point: "review", check: ruleId }],
): KnowledgeRuleReviewRule => ({
  ruleId,
  title: null,
  scope: { paths: [], roles: [], phases: [], actions: [], ...scope },
  enforcement: points === null ? null : { points },
});

const reached = (rules: KnowledgeRuleReviewRule[], paths: string[]) =>
  knowledgeRulesReviewReaches(knowledgeRuleReviewPoints(rules), paths).map(({ ruleId }) => ruleId);

describe("which owner rules a review judges (ADR-0890)", () => {
  it("takes only a rule with a review point, with that point's check", () => {
    const rules = [
      rule("none", {}, null),
      rule("words", {}, [{ point: "turn_words", check: "x" }]),
      rule("both", {}, [
        { point: "ci", check: "x" },
        { point: "review", check: "" },
      ]),
    ];
    expect(knowledgeRuleReviewPoints(rules).map(({ ruleId, check }) => [ruleId, check])).toEqual([
      ["both", ""],
    ]);
  });

  it("reaches by any changed path, and by no path when nothing changed", () => {
    const rules = [rule("all", {}), rule("ade", { paths: ["apps/ade/**"] })];
    expect(reached(rules, ["docs/a.md"])).toEqual(["all"]);
    expect(reached(rules, ["docs/a.md", "apps/ade/src/a.ts"])).toEqual(["all", "ade"]);
    expect(reached(rules, [])).toEqual([]);
  });

  it("keeps a rule scoped to a role or phase, since a change's author is not known", () => {
    expect(reached([rule("role", { roles: ["developer"] })], ["a.ts"])).toEqual(["role"]);
    expect(reached([rule("phase", { phases: ["implementation"] })], ["a.ts"])).toEqual(["phase"]);
  });

  it.each(KNOWLEDGE_RULE_ACTIONS)("keeps a rule scoped to %s, within its paths", (action) => {
    const rules = [
      rule("anywhere", { actions: [action] }),
      rule("ade", { actions: [action], paths: ["apps/ade/**"] }),
    ];
    expect(reached(rules, ["docs/a.md"])).toEqual(["anywhere"]);
    expect(reached(rules, ["apps/ade/src/a.ts"])).toEqual(["anywhere", "ade"]);
  });
});
