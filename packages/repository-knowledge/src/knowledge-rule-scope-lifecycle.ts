import { knowledgeGlobMatch } from "./knowledge-delivery-scope.js";
import type {
  KnowledgeRuleChangeRequest,
  KnowledgeRuleLifecycle,
} from "./knowledge-rule-lifecycle.js";
import { knowledgeRuleUnscoped, type KnowledgeRuleScope } from "./knowledge-rule-profile.js";

/** A rule whose scope matched no action for this long goes dormant (rule lifecycle, "States"). */
export const KNOWLEDGE_RULE_SCOPE_DORMANCY_MS = 60 * 24 * 60 * 60 * 1000;

export interface KnowledgeRuleScopeState extends KnowledgeRuleLifecycle {
  scope: KnowledgeRuleScope;
}

/**
 * Rules that go dormant because their scope stopped matching: active, not `required`, with a
 * narrower scope, and with no match in 60 days. A rule with no narrower scope matches every action,
 * so it never goes dormant this way. The evidence is the event of the rule's last match, or of
 * its activation when it never matched. Dormancy for a rule that matches but goes unused stays off
 * until citations can be measured.
 */
export function scopeDormancyRequests(input: {
  rules: readonly KnowledgeRuleScopeState[];
  /** Each rule's last scope match, or its activation when it never matched. */
  lastMatch: ReadonlyMap<string, { at: string; eventRef: string }>;
  now: Date;
}): { ruleId: string; request: KnowledgeRuleChangeRequest }[] {
  const requests: { ruleId: string; request: KnowledgeRuleChangeRequest }[] = [];
  for (const rule of input.rules) {
    if (rule.state !== "active" || rule.weight === "required" || knowledgeRuleUnscoped(rule.scope))
      continue;
    const last = input.lastMatch.get(rule.ruleId);
    if (last === undefined) continue;
    const since = input.now.getTime() - Date.parse(last.at);
    if (!(since >= KNOWLEDGE_RULE_SCOPE_DORMANCY_MS)) continue;
    requests.push({
      ruleId: rule.ruleId,
      request: {
        kind: "state",
        toState: "dormant",
        reason: "scope_unmatched",
        by: "lervo",
        evidenceRefs: [last.eventRef],
      },
    });
  }
  return requests;
}

/**
 * Rules retired because every path their scope names is gone from the repository. A rule whose
 * scope names no path is never retired this way. The evidence is the revision whose file list
 * showed it.
 */
export function scopeGoneRequests(input: {
  rules: readonly KnowledgeRuleScopeState[];
  /** The repository's file paths at `revisionRef`, relative with forward slashes. */
  repositoryPaths: readonly string[];
  revisionRef: string;
}): { ruleId: string; request: KnowledgeRuleChangeRequest }[] {
  return input.rules
    .filter(
      (rule) =>
        (rule.state === "active" || rule.state === "dormant") &&
        rule.scope.paths.length > 0 &&
        rule.scope.paths.every((glob) =>
          input.repositoryPaths.every((path) => knowledgeGlobMatch(glob, path) === null),
        ),
    )
    .map((rule) => ({
      ruleId: rule.ruleId,
      request: {
        kind: "state",
        toState: "retired",
        reason: "scope_gone",
        by: "lervo",
        evidenceRefs: [input.revisionRef],
      },
    }));
}
