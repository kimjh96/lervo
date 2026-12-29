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
  type DurableInstructionPlan,
  type KnowledgeRuleConflictDecision,
  type KnowledgeRuleConflictVerdict,
  type KnowledgeRuleForCheck,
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

/** A rule another one supersedes whole, as a check of the two decided it. */
export type CheckedRuleSupersede = Omit<DurableInstructionCheckedSupersede, "reason"> & {
  reason: "newer_statement" | "merged" | "conflict_check";
};

/** What the checks of one newer rule against older ones decided; `Kept` names why one stays. */
export type OlderRulesCheck<Kept extends string> =
  | {
      status: "checked";
      supersedes: CheckedRuleSupersede[];
      replacedParts: DurableInstructionCheckedReplacedPart[];
      kept: { ruleId: string; reason: Kept | "check_failed" | "rule_absent" }[];
    }
  | { status: "deferred" };

/** What a verdict on one pair decides: the older rule's change, or why it stays whole. */
export type RulePairDecision<Kept extends string> = (pair: {
  older: KnowledgeRuleForCheck;
  newer: KnowledgeRuleForCheck;
  verdict: KnowledgeRuleConflictVerdict;
}) => KnowledgeRuleConflictDecision | { kind: "kept"; reason: Kept };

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
  store: Pick<StoreInstructionPlanning, "readRule" | "partlyReplacedBy" | "partsNote">;
}

/**
 * What a plan has its statement judged with. The owner's own words (`restates` absent) bring every
 * sentence of their rule back, so the rules that replaced some of them are judged too. Words read
 * again from a stored rule leave those as they are, and what `restates` had replaced passes on.
 */
export function heldReplacementSubjects(input: {
  plan: Pick<DurableInstructionPlan, "targetPath" | "heldReplacementPaths" | "replacedPaths">;
  store: HeldReplacementSubjects["store"] & Pick<StoreInstructionPlanning, "replacedPartsBy">;
  restates?: string | undefined;
}): HeldReplacementSubjects {
  const { plan, store, restates } = input;
  const returning =
    restates === undefined && plan.targetPath !== null
      ? store.replacedPartsBy(plan.targetPath)
      : [];
  return {
    heldPaths: [...plan.heldReplacementPaths, ...returning],
    endingPaths: plan.replacedPaths.filter((path) => path !== restates),
    store,
  };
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
  const checked = await checkOlderRules<HeldReplacementKeptReason>({
    ...input,
    // A statement that is new in this version has no sentence that no longer holds.
    newer: { ...input.newer, partsNote: "" },
    decide: ({ older, newer, verdict }) =>
      decideFromConflictCheck({
        older,
        newer: { ...newer, kind: "standing_rule_statement" },
        verdict,
      }) ?? { kind: "kept", reason: keptReason(verdict) },
  });
  if (checked.status === "deferred") return checked;
  return {
    ...checked,
    // A standing statement supersedes as `newer_statement`, or as `merged` when it repeats.
    supersedes: checked.supersedes.map((entry) => ({
      ...entry,
      reason: entry.reason === "merged" ? "merged" : "newer_statement",
    })),
  };
}

/**
 * Judges the subjects, one call per pair, and lets `decide` say what each verdict changes. A
 * statement being stored and the rule review share it: they differ only in what a repeat decides.
 */
export async function checkOlderRules<Kept extends string>(input: {
  newer: { ruleId: string; text: string; partsNote: string };
  subjects: HeldReplacementSubjects;
  ask: KnowledgeRuleScopeAsk;
  decide: RulePairDecision<Kept>;
}): Promise<OlderRulesCheck<Kept>> {
  const { store, endingPaths } = input.subjects;
  const newer = {
    ruleId: input.newer.ruleId,
    text: knowledgeRuleDeliveredText(input.newer.text),
  };
  const supersedes: CheckedRuleSupersede[] = [];
  const replacedParts: DurableInstructionCheckedReplacedPart[] = [];
  const kept: { ruleId: string; reason: Kept | "check_failed" | "rule_absent" }[] = [];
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
        older: { text: `${older.text}${store.partsNote(path)}` },
        newer: { text: `${newer.text}${input.newer.partsNote}` },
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
    const decision = input.decide({ older, newer, verdict });
    if (decision.kind === "kept") {
      kept.push({ ruleId, reason: decision.reason });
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
    const reason = decision.reason === "merged" ? "merged" : "conflict_check";
    supersedes.push({
      ruleId,
      olderContentHash: sha256(stored),
      reason,
      evidenceRefs: [...decision.evidenceRefs],
    });
    if (reason !== "merged") queueReplacedBy(ruleId);
  }
  return { status: "checked", supersedes, replacedParts, kept };
}
