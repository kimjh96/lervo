// ADR-0890: which owner rules a reviewer must judge before approving a change. A rule asks for it
// with a `review` point in its enforcement profile, and the paths of its own scope say which changes
// it reaches, by the same match that delivers it to a write. Nothing here reads files, Git, or the
// store.
import { knowledgeScopeMatch } from "./knowledge-delivery-scope.js";
import type { KnowledgeRuleScope } from "./knowledge-rule-profile.js";

/** A rule in force as a review reads it. */
export interface KnowledgeRuleReviewRule {
  ruleId: string;
  title: string | null;
  scope: KnowledgeRuleScope;
  enforcement?: { points: readonly { point: string; check: string }[] } | null;
}

/** A rule with a `review` point, and that point's exact check text, which may be empty. */
export interface KnowledgeRuleReviewPoint {
  ruleId: string;
  title: string | null;
  scope: KnowledgeRuleScope;
  check: string;
}

export function knowledgeRuleReviewPoints(
  rules: readonly KnowledgeRuleReviewRule[],
): KnowledgeRuleReviewPoint[] {
  return rules.flatMap(({ ruleId, title, scope, enforcement }) => {
    const point = enforcement?.points.find((each) => each.point === "review");
    return point === undefined ? [] : [{ ruleId, title, scope, check: point.check }];
  });
}

/**
 * The points whose rule reaches a change of these repository-relative paths, in the order given.
 * The change's author role and phase are unknown, and unknown never excludes a rule. Nor do the
 * actions a scope names: they say when the rule is delivered, and a rule for a commit, a merge, or
 * a claim still has a `review` point that only this verdict answers. A change of no path reaches none.
 */
export function knowledgeRulesReviewReaches(
  points: readonly KnowledgeRuleReviewPoint[],
  paths: readonly string[],
): KnowledgeRuleReviewPoint[] {
  if (paths.length === 0) return [];
  return points.filter(
    ({ scope }) =>
      knowledgeScopeMatch(
        { scope: { ...scope, actions: [] } },
        { kind: "write", paths },
        { role: null, phase: null },
      ) !== null,
  );
}
