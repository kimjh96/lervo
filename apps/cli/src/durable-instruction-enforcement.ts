// Intake places the enforcement profile of the rule it stores (ADR-0743, "New rules get a profile
// at intake"), as it places its scope (ADR-0732): derived in the command before the candidate is
// stored, and published with the rule's text in one version, so a new rule never starts as
// `no_profile`. The owner is told the profile after the fact, with how to change it.
import type { DurableInstructionPlan, KnowledgeRuleAction } from "@lervo/repository-knowledge";
import { knowledgeRuleEnforcementLines } from "@lervo/repository-knowledge";
import {
  placeKnowledgeRuleEnforcementAtWrite,
  type KnowledgeRuleEnforcementPlacement,
} from "@lervo/repository-knowledge-runtime";

import type { AskKnowledgeRuleScope } from "./knowledge-rule-scope-ask.js";

/**
 * The placement of a ready plan's rule, or null when nothing can be placed here: another host
 * applies the rule, no provider call is available, the plan writes no rule text, or the repository
 * still holds its owner rules.
 */
export async function placeIntakeRuleEnforcement(input: {
  repositoryRoot: string;
  provider: "codex" | "claude";
  plan: DurableInstructionPlan;
  now: Date;
  ask: AskKnowledgeRuleScope | undefined;
  /** Whether this command applies the rule: a profile it cannot store with it is not derived. */
  applies: boolean;
  /** The scope actions intake derived for the rule, which the profile must cover (ADR-0852). */
  actions?: readonly KnowledgeRuleAction[];
}): Promise<KnowledgeRuleEnforcementPlacement | null> {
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
  return placeKnowledgeRuleEnforcementAtWrite({
    repositoryRoot: input.repositoryRoot,
    ruleId: input.plan.ruleId,
    text: operation.content,
    ask: input.ask(input.provider),
    now: input.now,
    ...(input.actions === undefined ? {} : { actions: input.actions }),
  });
}

/** What intake prints and returns about the profile; the points, never the provider answers. */
export interface IntakeEnforcementReport {
  status: KnowledgeRuleEnforcementPlacement["status"];
  /** The stored profile, one line per point or the reason no point checks the rule. */
  lines?: string[];
  reasonIds?: string[];
}

/**
 * The placement as reported, except a profile no store version carried. `carried` is whether the
 * apply stored the profile with the rule, or null when intake did not apply the rule itself.
 */
export function intakeEnforcementReport(
  placement: KnowledgeRuleEnforcementPlacement | null,
  carried: boolean | null,
): IntakeEnforcementReport | null {
  if (placement === null) return null;
  if (placement.status === "not_placed")
    return { status: "not_placed", reasonIds: [placement.reason] };
  if (placement.status === "kept") return { status: "kept" };
  if (carried !== true)
    return {
      status: "not_placed",
      reasonIds: [carried === null ? "not_applied" : "rule_changed"],
    };
  return { status: "placed", lines: knowledgeRuleEnforcementLines(placement.enforcement) };
}

/** One line of the intake output; never silent about a profile it did not store. */
export function formatIntakeEnforcement(
  report: IntakeEnforcementReport | null,
  ruleId: string | null,
): string {
  if (report === null) return "";
  const set = `lervo knowledge rules enforcement set ${ruleId ?? "<rule-id>"}`;
  switch (report.status) {
    case "placed":
      return `enforcement: ${(report.lines ?? []).join("; ")} (decided by Lervo; change it with ${set})\n`;
    case "kept":
      return "enforcement: kept from the profile this text already has\n";
    case "not_placed":
      return `enforcement: not decided (${(report.reasonIds ?? []).join(", ")}); the rule shows as no_profile in owner_rule_unenforced until one is set with ${set}\n`;
    default:
      return report.status satisfies never;
  }
}
