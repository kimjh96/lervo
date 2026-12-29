// The intake outcomes that put no rule in force (ADR-0561): a rule the owner's words do not
// confirm is held, visible; a request with no words of the owner's is refused; and words grounding
// or the check could not finish wait in the background capture queue until they are stored.
import type {
  CitedSectionText,
  DurableInstructionCandidateInspection,
  KnowledgeRuleReturnedPart,
  LaterRuleConflict,
} from "@lervo/repository-knowledge";
import {
  contradictedLaterRules,
  enqueueInstructionCapture,
  heldOwnerRuleClosure,
  holdOwnerRule,
  laterRulesById,
  proposedOwnerRule,
  requestKnowledgeResidentCycle,
  rulesSaidLater,
  type KnowledgeRuleScopePlacementReport,
  type NamedLaterRule,
  type ProposedOwnerRule,
} from "@lervo/repository-knowledge-runtime";

import type { CorrectionStop } from "./durable-instruction-correction.js";
import type { IntakeEnforcementReport } from "./durable-instruction-enforcement.js";
import type { HeldReplacementKept } from "./durable-instruction-held-check.js";
import { ownerSaidAt } from "./durable-instruction-fidelity.js";
import type { OwnerRuleWords, OwnerWordsRefusal } from "./durable-instruction-owner-words.js";

/**
 * ADR-0561 intake outcomes. `applied` and `current`: the rule is in place. `stored`: the rule is
 * stored and the resident (or the Hub convergence owner) applies it. `queued`: grounding or the
 * fidelity check could not finish, so the owner's words wait in the private capture queue and are
 * retried in the background until stored. `held`: the owner's words do not confirm the rule, so it is
 * not in force and stays visible. `ignored` and `workstream`: the request states no
 * repository-long rule. `not_stored`: the background queue refused the request, or it names no words
 * the owner said.
 */
export interface DurableInstructionIntakeResult {
  schemaVersion: 1;
  status:
    "applied" | "current" | "stored" | "held" | "queued" | "ignored" | "workstream" | "not_stored";
  planId: string | null;
  reasonIds: string[];
  ruleId: string | null;
  targetPath: string | null;
  replacedPaths: string[];
  /**
   * Rules the check found this one replaces only in part. They stay in force, and delivery names
   * the replaced sentences under their text. Empty until the store applies the rule.
   */
  partlyReplacedPaths: string[];
  /** Rules the classifier called replaced that this rule neither declares nor names; they stay. */
  heldReplacementPaths: string[];
  /**
   * Why each held rule stays beside this one after the conflict check (ADR-0782). A held rule the
   * check found contradicted or repeated moves to `replacedPaths` once the store applies the rule.
   */
  heldReplacementKept: HeldReplacementKept[];
  /**
   * Sentences of older rules that hold again, since this rule ended the one that had replaced them
   * and the check did not find them replaced by this one (ADR-1063). Empty until the store applies.
   */
  returnedParts: KnowledgeRuleReturnedPart[];
  /**
   * ADR-1084: the owner's later rules that kept this one out of force, and the text that conflicts.
   * Empty beside `later_owner_words_kept`: the check named none, so which rule is unknown.
   */
  laterRules: NamedLaterRule[];
  /** How the stored text was shown to match the owner's words. */
  fidelity: "cross_checked" | null;
  commitHash: string | null;
  captureId: string | null;
  candidate: DurableInstructionCandidateInspection | null;
  /**
   * Where the stored rule's scope stands once intake returns (ADR-0732);
   * null when intake stored no rule or could not place one here.
   */
  scope: KnowledgeRuleScopePlacementReport | null;
  /**
   * Where the stored rule's enforcement profile stands once intake returns (ADR-0743); null when
   * intake stored no rule or could not place one here.
   */
  enforcement: IntakeEnforcementReport | null;
}

/** The rule is in force, but the outcome of its `placement_mark` step could not be recorded. */
export const PLACEMENT_MARK_UNKEPT_REASON = "placement_mark_unkept";

/** ADR-0979: nothing was stored, because the named rule from the same words already states this one. */
export const ALREADY_STATED_FROM_SAME_WORDS = "already_stated_from_same_words";

export const EMPTY_INTAKE_RESULT = {
  schemaVersion: 1 as const,
  planId: null,
  ruleId: null,
  targetPath: null,
  replacedPaths: [],
  partlyReplacedPaths: [],
  heldReplacementPaths: [],
  heldReplacementKept: [],
  returnedParts: [],
  laterRules: [],
  fidelity: null,
  commitHash: null,
  captureId: null,
  candidate: null,
  scope: null,
  enforcement: null,
};

/** Keeps a rule the owner's words do not confirm visible; nothing is stored or in force. */
export async function holdUnconfirmed(input: {
  repositoryRoot: string;
  proposed: ProposedOwnerRule;
  reasonIds: string[];
  /** ADR-1084: the owner's later rules it conflicts with, when that is why. */
  laterRules?: NamedLaterRule[];
  now: Date;
}): Promise<DurableInstructionIntakeResult> {
  const captureId = await holdOwnerRule(input.repositoryRoot, input);
  const reasonIds = [...new Set(input.reasonIds)].sort();
  const laterRules = input.laterRules ?? [];
  if (captureId === null)
    return {
      ...EMPTY_INTAKE_RESULT,
      status: "not_stored",
      reasonIds: [...reasonIds, "held_rules_full"],
      laterRules,
    };
  // ADR-0710: a review closed this rule before, such as one a stored rule covers; it is not held again.
  const closed = await heldOwnerRuleClosure(input.repositoryRoot, input.proposed);
  return closed === null
    ? { ...EMPTY_INTAKE_RESULT, status: "held", reasonIds, laterRules, captureId }
    : {
        ...EMPTY_INTAKE_RESULT,
        status: "not_stored",
        reasonIds: [...reasonIds, closed.reasonId],
        laterRules,
        captureId,
      };
}

/** Holds a rule the check refused; `conflicts` are the later rules it named, when they are why. */
export async function holdRefused(
  input: {
    repositoryRoot: string;
    proposed: ProposedOwnerRule;
    reasonIds: string[];
    now: Date;
  },
  conflicts: readonly LaterRuleConflict[] | undefined,
): Promise<DurableInstructionIntakeResult> {
  if (conflicts === undefined) return holdUnconfirmed(input);
  return holdUnconfirmed({
    ...input,
    laterRules: await contradictedLaterRules(input.repositoryRoot, conflicts),
  });
}

/**
 * Later words win by when the owner said them: a rule from older words never replaces a rule the
 * owner stated since, nor stays in force beside it. It is held instead.
 */
export async function laterWordsKept(
  input: { repositoryRoot: string; owner: OwnerRuleWords; proposed: ProposedOwnerRule; now: Date },
  plan: { reasonIds: string[]; replacedPaths: string[]; heldReplacementPaths: string[] },
): Promise<DurableInstructionIntakeResult | null> {
  const replaces = [...plan.replacedPaths, ...plan.heldReplacementPaths];
  const later = await rulesSaidLater(input.repositoryRoot, replaces, ownerSaidAt(input.owner));
  if (later.length === 0) return null;
  return holdUnconfirmed({
    ...input,
    reasonIds: [...plan.reasonIds, "later_owner_words_kept"],
    laterRules: await laterRulesById(input.repositoryRoot, later, "would_be_replaced"),
  });
}

/**
 * ADR-0938: a correction that would not replace the rule it names. The same rule again changes
 * nothing, so nothing is held; any other stop is held, and the rule it names stays in force.
 */
export async function stoppedCorrection(
  input: { repositoryRoot: string; proposed: ProposedOwnerRule; now: Date },
  plan: { reasonIds: string[] },
  stop: CorrectionStop,
): Promise<DurableInstructionIntakeResult> {
  const reasonIds = [...plan.reasonIds, stop];
  return stop === "restatement_unchanged"
    ? { ...EMPTY_INTAKE_RESULT, status: "not_stored", reasonIds: [...new Set(reasonIds)].sort() }
    : holdUnconfirmed({ ...input, reasonIds });
}

/**
 * The request names no words of the owner's, so it is no owner rule. Without quotes the agent only
 * has to add them; a quote no kept turn holds, or holds only in part, may be a rule the owner did
 * state, so it stays held. A correction of a rule that is not in force has nothing to correct, and
 * one that quotes only words the owner has since stated again has to quote the newest.
 */
export async function refusedDurableInstruction(input: {
  repositoryRoot: string;
  request: string;
  reasonId: OwnerWordsRefusal;
  now: Date;
}): Promise<DurableInstructionIntakeResult> {
  return input.reasonId === "owner_words_missing" ||
    input.reasonId === "corrected_rule_not_in_force" ||
    input.reasonId === "newest_owner_words_not_quoted"
    ? { ...EMPTY_INTAKE_RESULT, status: "not_stored", reasonIds: [input.reasonId] }
    : holdUnconfirmed({
        ...input,
        proposed: proposedOwnerRule(input.request),
        reasonIds: [input.reasonId],
      });
}

/**
 * What the background queue cannot keep, by the reason a request that needs it is not queued: it
 * holds the owner's words, not the sections they cite (ADR-0809) nor the rule they correct
 * (ADR-0938). A retry without them would state another rule, so the agent submits it again.
 */
function notQueuedReasons(input: {
  owner: OwnerRuleWords;
  cited?: readonly CitedSectionText[];
}): string[] {
  return [
    ...((input.cited ?? []).length === 0 ? [] : ["cited_sections_not_queued"]),
    ...(input.owner.corrects === undefined ? [] : ["correction_not_queued"]),
  ];
}

/** Keeps the owner's words for the background capture path, which retries until it stores them. */
export async function queueForBackground(input: {
  repositoryRoot: string;
  provider: "codex" | "claude";
  owner: OwnerRuleWords;
  cited?: readonly CitedSectionText[];
  proposed: ProposedOwnerRule;
  now: Date;
  reasonIds: string[];
}): Promise<DurableInstructionIntakeResult> {
  const notQueued = notQueuedReasons(input);
  if (notQueued.length > 0)
    return {
      ...EMPTY_INTAKE_RESULT,
      status: "not_stored",
      reasonIds: [...new Set([...input.reasonIds, ...notQueued])].sort(),
    };
  const queued = await enqueueInstructionCapture({
    repositoryRoot: input.repositoryRoot,
    source: "terminal_prompt",
    provider: input.provider,
    ownerTurn: input.owner.text,
    precedingAgentTurn: input.owner.precedingAgentTurn,
    retained: true,
    // Its quotes were found in the owner's kept turns, so the text is the owner's own.
    ownerVerified: true,
    messageIds: input.owner.turns.flatMap(({ messageId }) =>
      messageId === null ? [] : [messageId],
    ),
    proposedRule: input.proposed,
    now: input.now,
  });
  // ADR-0606: the queue appends no event, so the resident is asked to look at it.
  if (queued.status !== "skipped") await requestKnowledgeResidentCycle(input.repositoryRoot);
  if (queued.status === "skipped")
    return {
      ...EMPTY_INTAKE_RESULT,
      status: "not_stored",
      reasonIds: [...input.reasonIds, queued.reason],
    };
  const waits = queued.status === "already_queued" && queued.waitsForRoom === true;
  return {
    ...EMPTY_INTAKE_RESULT,
    status: "queued",
    reasonIds: waits ? [...input.reasonIds, "held_rules_full"] : input.reasonIds,
    captureId: queued.captureId,
  };
}
