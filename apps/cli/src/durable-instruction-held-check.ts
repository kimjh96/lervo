// Intake's conflict check of the rules a statement holds (rule lifecycle, "The later statement"):
// a rule the classifier listed as replaced, which the owner's words could not name by ID, is judged
// with the statement before the candidate is stored, so a verified contradiction supersedes it in
// the statement's own version (pli_36da0b0b). Only the store route carries the decisions.
import type {
  DurableInstructionCheckedReplacedPart,
  DurableInstructionCheckedSupersede,
  DurableInstructionPlan,
  KnowledgeRuleHeldKept,
} from "@lervo/repository-knowledge";
import {
  checkHeldReplacements,
  generatedRuleIdOf,
  heldReplacementPathsToCheck,
  heldReplacementSubjects,
  MAXIMUM_RULES_CHECKED,
  type StoreInstructionPlanning,
} from "@lervo/repository-knowledge-runtime";

import type { AskKnowledgeRuleScope } from "./knowledge-rule-scope-ask.js";

/**
 * Why a held rule stays beside the stored rule: the check's reason, `check_deferred` or
 * `check_not_run` when no check could run here, or `rule_changed` when the check found it
 * superseded but its text changed before the apply, so the store left it in force.
 */
export type HeldReplacementKept = KnowledgeRuleHeldKept;

export interface IntakeHeldCheck {
  supersedes: DurableInstructionCheckedSupersede[];
  replacedParts: DurableInstructionCheckedReplacedPart[];
  kept: HeldReplacementKept[];
}

const NO_HELD: IntakeHeldCheck = { supersedes: [], replacedParts: [], kept: [] };

/** What the repository's rule files say of parts: nothing, since only the store records them. */
const NO_STORE: Parameters<typeof heldReplacementSubjects>[0]["store"] = {
  readRule: async () => null,
  partlyReplacedBy: () => [],
  partsNote: () => "",
  replacedPartsBy: () => [],
};

export async function checkIntakeHeldReplacements(input: {
  provider: "codex" | "claude";
  plan: DurableInstructionPlan;
  store: StoreInstructionPlanning | null;
  /** The rule this statement says again: what it had replaced in part passes on unjudged. */
  restates?: string;
  ask: AskKnowledgeRuleScope | undefined;
}): Promise<IntakeHeldCheck> {
  const { plan, store } = input;
  const subjects = heldReplacementSubjects({
    plan,
    store: store ?? NO_STORE,
    restates: input.restates,
  });
  const paths = heldReplacementPathsToCheck(subjects);
  if (paths.length === 0) return NO_HELD;
  const operation = plan.operations[0];
  const text =
    operation !== undefined && "content" in operation && typeof operation.content === "string"
      ? operation.content
      : null;
  const notRun = (reason: HeldReplacementKept["reason"]): IntakeHeldCheck => ({
    supersedes: [],
    replacedParts: [],
    kept: paths.slice(0, MAXIMUM_RULES_CHECKED).flatMap((path) => {
      const ruleId = generatedRuleIdOf(path);
      return ruleId === undefined ? [] : [{ ruleId, reason }];
    }),
  });
  if (store === null || input.ask === undefined || plan.ruleId === null || text === null)
    return notRun("check_not_run");
  const checked = await checkHeldReplacements({
    newer: { ruleId: plan.ruleId, text },
    subjects,
    ask: input.ask(input.provider),
  });
  if (checked.status === "deferred") return notRun("check_deferred");
  const { supersedes, replacedParts, kept } = checked;
  return { supersedes, replacedParts, kept };
}

/**
 * The rules the apply still holds, with why: as the store recorded them in the rule's version, or
 * on the repository route, which runs no check and records none, the reasons intake found.
 */
export function heldAfterApply(
  kept: readonly HeldReplacementKept[],
  applied: { heldReplacementPaths: readonly string[]; heldReplacementKept?: HeldReplacementKept[] },
): HeldReplacementKept[] {
  if (applied.heldReplacementKept !== undefined) return applied.heldReplacementKept;
  const reasons = new Map(kept.map((entry) => [entry.ruleId, entry.reason]));
  return applied.heldReplacementPaths.flatMap((path) => {
    const ruleId = generatedRuleIdOf(path);
    return ruleId === undefined ? [] : [{ ruleId, reason: reasons.get(ruleId) ?? "check_not_run" }];
  });
}
