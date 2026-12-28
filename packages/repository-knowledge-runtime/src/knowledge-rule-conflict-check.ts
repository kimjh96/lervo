// The conflict check of a statement's held replacements (rule lifecycle, "The later statement").
// Planning keeps every rule a classifier listed but the statement did not name, since a list alone
// never decides anything (issue #830). Owner words never carry a rule ID, so before this a newer
// owner rule left the older one it reversed in force beside it (pli_0db9a6e1). Each held rule is
// now judged with the statement by one independent no-capability call, and only a verified
// contradiction or repeat in a shared scope supersedes it, in the statement's own version. A rule
// with sentences left to follow stays in force, and only the replaced sentences are recorded.
import {
  decideFromConflictCheck,
  knowledgeRuleConflictInstruction,
  knowledgeRuleConflictRequest,
  knowledgeRuleDeliveredText,
  parseKnowledgeRuleConflictResponse,
  sha256,
  type DurableInstructionCheckedReplacedPart,
  type DurableInstructionCheckedSupersede,
  type KnowledgeRuleConflictVerdict,
  type KnowledgeRuleHeldKeptReason,
} from "@lervo/repository-knowledge";

import { generatedRuleIdOf } from "./instruction-store-planning.js";
import type { KnowledgeRuleScopeAsk } from "./knowledge-rule-scope-derive.js";

/** Why the check left a held rule in force beside the statement; see `KnowledgeRuleHeldKeptReason`. */
export type HeldReplacementKeptReason = Extract<
  KnowledgeRuleHeldKeptReason,
  "unrelated" | "scope_not_shared" | "citation_unverified" | "check_failed" | "rule_absent"
>;

export type HeldReplacementCheck =
  | {
      status: "checked";
      supersedes: DurableInstructionCheckedSupersede[];
      /** The rules that stay in force with some sentences replaced by the statement. */
      replacedParts: DurableInstructionCheckedReplacedPart[];
      kept: { ruleId: string; reason: HeldReplacementKeptReason }[];
    }
  /** A call could not run now; the caller keeps the statement queued and checks again. */
  | { status: "deferred" };

function keptReason(verdict: KnowledgeRuleConflictVerdict): HeldReplacementKeptReason {
  if (verdict.relation === "unrelated") return "unrelated";
  if (!verdict.sharedScope) return "scope_not_shared";
  return "citation_unverified";
}

/**
 * Judges each held rule against the statement's rule, one call per pair. A pair the check cannot
 * judge keeps its rule and says why, so a kept rule is never a silent pass.
 */
export async function checkHeldReplacements(input: {
  newer: { ruleId: string; text: string };
  heldPaths: readonly string[];
  readRule: (path: string) => Promise<string | null>;
  ask: KnowledgeRuleScopeAsk;
}): Promise<HeldReplacementCheck> {
  const newer = {
    ruleId: input.newer.ruleId,
    text: knowledgeRuleDeliveredText(input.newer.text),
    kind: "standing_rule_statement" as const,
  };
  const supersedes: DurableInstructionCheckedSupersede[] = [];
  const replacedParts: DurableInstructionCheckedReplacedPart[] = [];
  const kept: { ruleId: string; reason: HeldReplacementKeptReason }[] = [];
  for (const path of [...new Set(input.heldPaths)].sort()) {
    const ruleId = generatedRuleIdOf(path);
    if (ruleId === undefined || ruleId === newer.ruleId) continue;
    const stored = await input.readRule(path);
    if (stored === null) {
      kept.push({ ruleId, reason: "rule_absent" });
      continue;
    }
    const older = { ruleId, text: knowledgeRuleDeliveredText(stored) };
    const answer = await input.ask({
      stage: "check",
      systemPrompt: knowledgeRuleConflictInstruction,
      request: knowledgeRuleConflictRequest({
        older: { text: older.text },
        newer: { text: newer.text },
      }),
    });
    if (answer.status === "deferred") return { status: "deferred" };
    if (answer.status === "failed") {
      kept.push({ ruleId, reason: "check_failed" });
      continue;
    }
    let verdict: KnowledgeRuleConflictVerdict;
    try {
      verdict = parseKnowledgeRuleConflictResponse(answer.value, {
        older: ruleId,
        newer: newer.ruleId,
      });
    } catch {
      kept.push({ ruleId, reason: "check_failed" });
      continue;
    }
    const decision = decideFromConflictCheck({ older, newer, verdict });
    if (decision === null) {
      kept.push({ ruleId, reason: keptReason(verdict) });
      continue;
    }
    if (decision.kind === "replaced_part") {
      replacedParts.push({
        ruleId,
        olderContentHash: sha256(stored),
        sentences: decision.part.sentences,
        checkRef: decision.part.checkRef,
      });
      continue;
    }
    supersedes.push({
      ruleId,
      olderContentHash: sha256(stored),
      // A standing statement supersedes as `newer_statement`, or as `merged` when it repeats.
      reason: decision.reason === "merged" ? "merged" : "newer_statement",
      evidenceRefs: [...decision.evidenceRefs],
    });
  }
  return { status: "checked", supersedes, replacedParts, kept };
}
