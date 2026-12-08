import { sha256 } from "./integrity.js";
import type { KnowledgeRuleChangeRequest } from "./knowledge-rule-lifecycle.js";

/**
 * The conflict check (rule lifecycle, "Evidence a decision needs"): an independent judgment of one
 * pair of rules, made with both rules' full text. It says whether they share a scope and whether
 * they contradict, repeat, or are unrelated, citing the sentences that show it. A classifier's
 * list of rules a statement replaces never decides anything; issue #830 deleted three unrelated
 * rules that way. Only a pair this check judged, with citations found in the two texts, can
 * supersede or merge a rule, a rule kept in the owner's own words included.
 */
export interface KnowledgeRuleConflictVerdict {
  /** The two rules judged; order does not matter. */
  ruleIds: readonly [string, string];
  sharedScope: boolean;
  relation: "contradict" | "repeat" | "unrelated";
  /** The sentences that show the relation, each quoted from the rule it names. */
  citations: readonly { ruleId: string; sentence: string }[];
  /**
   * The check that produced this verdict: an event ID (`evt_…`) or the sha256 digest of the check's
   * answer. It becomes the change's first evidence reference, which takes only an event ID or a
   * sha256 digest, so a model run ID is refused.
   */
  checkRef: string;
}

export interface KnowledgeRuleForCheck {
  ruleId: string;
  text: string;
}

function normalized(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/**
 * The verdict's evidence, or null when it cannot decide anything: it does not judge exactly these
 * two rules, or a contradiction or repeat cites no sentence from each rule, or a cited sentence is
 * not in the text of the rule it names. Evidence is the check's reference and the digest of each
 * cited sentence, never the sentence itself.
 */
export function verifiedConflictEvidence(
  verdict: KnowledgeRuleConflictVerdict,
  left: KnowledgeRuleForCheck,
  right: KnowledgeRuleForCheck,
): string[] | null {
  const judged = new Set(verdict.ruleIds);
  if (judged.size !== 2 || !judged.has(left.ruleId) || !judged.has(right.ruleId)) return null;
  if (verdict.relation === "unrelated") return [verdict.checkRef];
  const texts = new Map([
    [left.ruleId, normalized(left.text)],
    [right.ruleId, normalized(right.text)],
  ]);
  const cited = new Set<string>();
  const digests: string[] = [];
  for (const { ruleId, sentence } of verdict.citations) {
    const text = texts.get(ruleId);
    const quoted = normalized(sentence);
    if (text === undefined || quoted === "" || !text.includes(quoted)) return null;
    cited.add(ruleId);
    digests.push(sha256(quoted));
  }
  if (cited.size !== 2) return null;
  return [verdict.checkRef, ...new Set(digests)];
}

/**
 * What one checked pair decides for the older rule, or null for nothing:
 *
 * - rules that repeat each other in a shared scope merge: the older is superseded by the newer
 *   with reason `merged`, and the newer lists it among its sources;
 * - rules that contradict in a shared scope: the older is superseded only when the newer is a
 *   standing rule the owner stated (`newer_statement`) or another active rule
 *   (`conflict_check`); a passing remark, a task instruction, or a decision supersedes nothing;
 * - unrelated rules, rules in different scopes, or an unverified verdict change nothing.
 */
export function decideFromConflictCheck(input: {
  older: KnowledgeRuleForCheck;
  newer: KnowledgeRuleForCheck & {
    kind: "standing_rule_statement" | "active_rule" | "task_instruction" | "decision";
  };
  verdict: KnowledgeRuleConflictVerdict;
}): (KnowledgeRuleChangeRequest & { kind: "state" }) | null {
  const evidence = verifiedConflictEvidence(input.verdict, input.older, input.newer);
  if (evidence === null || !input.verdict.sharedScope) return null;
  if (input.newer.kind === "task_instruction" || input.newer.kind === "decision") return null;
  if (input.verdict.relation === "unrelated") return null;
  return {
    kind: "state",
    toState: "superseded",
    reason:
      input.verdict.relation === "repeat"
        ? "merged"
        : input.newer.kind === "standing_rule_statement"
          ? "newer_statement"
          : "conflict_check",
    by: "lervo",
    supersededBy: input.newer.ruleId,
    evidenceRefs: evidence,
  };
}

/**
 * The pairs a statement's classifier listed that the conflict check must judge before anything
 * changes. Every listed rule is a pair to check, whatever the classifier said about it.
 */
export function conflictPairsToCheck(
  newerRuleId: string,
  listedRuleIds: readonly string[],
): [string, string][] {
  return [...new Set(listedRuleIds)]
    .filter((ruleId) => ruleId !== newerRuleId)
    .map((ruleId) => [ruleId, newerRuleId]);
}
