// Intake places the scope of the rule it stores (ADR-0732): the derivation runs in the command,
// before the candidate is stored, so its calls never run while the candidate waits, and the
// rule's text and scope publish in one version. A resident cycle that applies the candidate in the
// moment before intake does publishes the rule without it, and intake reports that.
import type { DurableInstructionPlan } from "@lervo/repository-knowledge";
import {
  knowledgeRuleScopePlacementReport,
  placeKnowledgeRuleScopeAtWrite,
  type KnowledgeRuleScopePlacement,
  type KnowledgeRuleScopePlacementReport,
} from "@lervo/repository-knowledge-runtime";

import type { AskKnowledgeRuleScope } from "./knowledge-rule-scope-ask.js";

/**
 * The placement of a ready plan's rule, or null when nothing can be placed here: another host
 * applies the rule, no scope call is available, the plan writes no rule text, or the repository
 * still holds its owner rules.
 */
export async function placeIntakeRuleScope(input: {
  repositoryRoot: string;
  provider: "codex" | "claude";
  plan: DurableInstructionPlan;
  now: Date;
  ask: AskKnowledgeRuleScope | undefined;
  /** Whether this command applies the rule: a scope it cannot store with it is not derived. */
  applies: boolean;
}): Promise<KnowledgeRuleScopePlacement | null> {
  const operation = input.plan.operations[0];
  if (
    !input.applies ||
    input.ask === undefined ||
    input.plan.ruleId === null ||
    operation === undefined ||
    !("content" in operation) ||
    typeof operation.content !== "string"
  )
    return null;
  return placeKnowledgeRuleScopeAtWrite({
    repositoryRoot: input.repositoryRoot,
    ruleId: input.plan.ruleId,
    text: operation.content,
    ask: input.ask(input.provider),
    now: input.now,
  });
}

/**
 * What intake reports: the placement, except a decision no store version carried. `carried` is
 * whether the apply stored the decision with the rule, `scope_taken_back` when a take-back made
 * meanwhile stands instead, or null when intake did not apply the rule itself. A rule not placed is
 * derived by the resident, except one whose scope was taken back.
 */
export function intakeScopeReport(
  placement: KnowledgeRuleScopePlacement | null,
  carried: boolean | "scope_taken_back" | null,
): KnowledgeRuleScopePlacementReport | null {
  if (placement === null) return null;
  if (placement.status === "placed" && carried !== true)
    return knowledgeRuleScopePlacementReport({
      status: "not_placed",
      reason:
        carried === null
          ? "not_applied"
          : carried === "scope_taken_back"
            ? carried
            : "rule_changed",
    });
  return knowledgeRuleScopePlacementReport(placement);
}

/** One line of the intake output; never silent about a scope it did not place. */
export function formatIntakeScope(scope: KnowledgeRuleScopePlacementReport | null): string {
  if (scope === null) return "";
  const reasons = scope.reasonIds?.length ? ` (${scope.reasonIds.join(", ")})` : "";
  switch (scope.status) {
    case "placed":
      if (scope.outcome === "unsure")
        return `scope: unsure${reasons}; the rule applies to every action, is not placed in every_reply, and the knowledge resident derives it again later\n`;
      return scope.reach === "every_reply"
        ? "scope: placed in every_reply\n"
        : "scope: narrowed to what it governs (see lervo knowledge rules show)\n";
    case "stated":
      return "scope: as the rule's text states it\n";
    case "kept":
      return "scope: kept from the decision this text already has\n";
    case "not_placed":
      if (scope.reasonIds?.includes("scope_taken_back"))
        return `scope: not placed${reasons}; the scope was taken back while it was derived, so the rule applies where its text says\n`;
      return `scope: not placed${reasons}; no decision is stored, so the rule applies to every action until the knowledge resident derives it\n`;
    default:
      return scope.status satisfies never;
  }
}
