// What `lervo knowledge rules derive` says when it stored no decision (ADR-0729, ADR-1010): the
// fixed code first, then what happened, then what follows. One sentence for each reason, so no
// failure is told as another.
import type { KnowledgeRuleScopeNotPlacedReason } from "@lervo/repository-knowledge-runtime";

import { SCOPE_TAKEN_BACK } from "./knowledge-rule-scope-taken-back.js";

const RESIDENT_DERIVES_IT = "Nothing changed; the knowledge resident derives it.\n";

const SCOPE_NOT_PLACED: Readonly<
  Record<KnowledgeRuleScopeNotPlacedReason, (ruleId: string) => string>
> = {
  no_answer: (ruleId) =>
    `The derivation of owner rule ${ruleId} gave no answer. ${RESIDENT_DERIVES_IT}`,
  search_failed: (ruleId) =>
    `Lervo could not search the repository for what the scope of owner rule ${ruleId} leaves out. ${RESIDENT_DERIVES_IT}`,
  repository_unreadable: (ruleId) =>
    `Lervo could not list the repository for the scope of owner rule ${ruleId}. ${RESIDENT_DERIVES_IT}`,
  rule_changed: (ruleId) =>
    `Owner rule ${ruleId} changed or left the store while it was derived, so its decision was not stored. Nothing changed; the knowledge resident derives its current text.\n`,
  scope_taken_back: SCOPE_TAKEN_BACK.duringDerivation,
  not_applied: (ruleId) =>
    `Lervo could not store the decision on the scope of owner rule ${ruleId}. ${RESIDENT_DERIVES_IT}`,
};

export function describeKnowledgeRuleScopeNotPlaced(
  reason: KnowledgeRuleScopeNotPlacedReason,
  ruleId: string,
): string {
  return `${reason}: ${SCOPE_NOT_PLACED[reason](ruleId)}`;
}
