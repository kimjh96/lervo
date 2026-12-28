// The conflict check of a statement's held replacements (rule lifecycle, "The later statement").
// Planning keeps every rule a classifier listed but the statement did not name, since a list alone
// never decides anything (issue #830). Owner words never carry a rule ID, so before this a newer
// owner rule left the older one it reversed in force beside it (pli_0db9a6e1). Each held rule is
// now judged with the statement by one independent no-capability call, and only a verified
// contradiction or repeat in a shared scope supersedes it, in the statement's own version. A rule
// with sentences left to follow stays in force, and only the replaced sentences are recorded. A rule
// the statement ends or replaces in part may itself have replaced a part of a still older rule: those
// sentences would hold again beside the statement, so the older rule is judged with it too (ADR-1063).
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

import { generatedRuleIdOf, type StoreInstructionPlanning } from "./instruction-store-planning.js";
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
 * One statement's calls: the classifier's `replaces` bound. A rule past it is not judged, and the
 * version that stores the statement names each sentence that holds again (`returnedParts`).
 */
export const MAXIMUM_RULES_CHECKED = 16;

/** The rules a plan has its statement judged with, and the store they are read from. */
export interface HeldReplacementSubjects {
  heldPaths: readonly string[];
  /**
   * The rules the owner named as replaced: they end without a check, but what they had replaced in
   * part is judged. A rule the statement says again passes that on, so it is not one of them.
   */
  endingPaths: readonly string[];
  store: Pick<StoreInstructionPlanning, "readRule" | "partlyReplacedBy">;
}

/** The first rules to judge: the held ones, then those the ending rules had replaced in part. */
export function heldReplacementPathsToCheck(subjects: HeldReplacementSubjects): string[] {
  const ending = new Set(subjects.endingPaths);
  const linked = subjects.endingPaths.flatMap((path) => [
    ...subjects.store.partlyReplacedBy(generatedRuleIdOf(path) ?? ""),
  ]);
  return [...new Set([...[...subjects.heldPaths].sort(), ...linked.sort()])].filter(
    (path) => !ending.has(path),
  );
}

/**
 * Judges each held rule against the statement's rule, one call per pair, and each rule that one of
 * them had replaced in part when the statement contradicts it. A rule merged into the statement
 * passes those parts on instead. A pair the check cannot judge keeps its rule and says why, so a
 * kept rule is never a silent pass.
 */
export async function checkHeldReplacements(input: {
  newer: { ruleId: string; text: string };
  subjects: HeldReplacementSubjects;
  ask: KnowledgeRuleScopeAsk;
}): Promise<HeldReplacementCheck> {
  const { store, endingPaths } = input.subjects;
  const newer = {
    ruleId: input.newer.ruleId,
    text: knowledgeRuleDeliveredText(input.newer.text),
    kind: "standing_rule_statement" as const,
  };
  const supersedes: DurableInstructionCheckedSupersede[] = [];
  const replacedParts: DurableInstructionCheckedReplacedPart[] = [];
  const kept: { ruleId: string; reason: HeldReplacementKeptReason }[] = [];
  const queue = heldReplacementPathsToCheck(input.subjects).filter(
    (path) => generatedRuleIdOf(path) !== newer.ruleId,
  );
  const queueReplacedBy = (ruleId: string) => {
    for (const path of store.partlyReplacedBy(ruleId))
      if (
        !queue.includes(path) &&
        !endingPaths.includes(path) &&
        generatedRuleIdOf(path) !== newer.ruleId
      )
        queue.push(path);
  };
  // The queue grows while it is read, so its length is looked at again before each rule.
  for (let at = 0; at < Math.min(queue.length, MAXIMUM_RULES_CHECKED); at += 1) {
    const path = queue[at]!;
    const ruleId = generatedRuleIdOf(path);
    if (ruleId === undefined) continue;
    const stored = await store.readRule(path);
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
      queueReplacedBy(ruleId);
      continue;
    }
    // A standing statement supersedes as `newer_statement`, or as `merged` when it repeats.
    const reason = decision.reason === "merged" ? "merged" : "newer_statement";
    supersedes.push({
      ruleId,
      olderContentHash: sha256(stored),
      reason,
      evidenceRefs: [...decision.evidenceRefs],
    });
    if (reason === "newer_statement") queueReplacedBy(ruleId);
  }
  return { status: "checked", supersedes, replacedParts, kept };
}
