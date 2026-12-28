// What the conflict check decided about the older rules a statement holds, as the statement's
// candidate carries it to the apply (rule lifecycle, "The later statement").
import { MAXIMUM_REPLACED_RULES } from "./durable-instruction-replacement.js";
import { hasExactKeys } from "./exact-object-keys.js";
import {
  validKnowledgeRuleHeldKept,
  type KnowledgeRuleHeldKept,
} from "./knowledge-rule-held-kept.js";
import {
  validReplacedPartCheckRef,
  validReplacedSentences,
} from "./knowledge-rule-replaced-parts.js";

/**
 * A rule the statement's classifier listed but did not name, which the conflict check found the
 * statement supersedes (rule lifecycle, "The later statement"). The apply supersedes it in the
 * rule's version only while the rule still has the text the check judged.
 */
export interface DurableInstructionCheckedSupersede {
  ruleId: string;
  /** The sha256 digest of the older rule's text the check judged. */
  olderContentHash: string;
  reason: "newer_statement" | "merged";
  /** The check's reference and the digests of the sentences it cited, never the sentences. */
  evidenceRefs: string[];
}

/**
 * A rule the conflict check found the statement replaces only in part (rule lifecycle, "The later
 * statement"). The apply keeps the rule in force and records these sentences in its profile, only
 * while the rule still has the text the check judged.
 */
export interface DurableInstructionCheckedReplacedPart {
  ruleId: string;
  /** The sha256 digest of the older rule's text the check judged. */
  olderContentHash: string;
  /** The replaced sentences, quoted from the older rule, which its profile shows with it. */
  sentences: string[];
  checkRef: string;
}

/** The candidate's lists, each absent when the check decided nothing of its kind. */
interface CheckedRules {
  ruleId: string;
  checkedSupersedes?: DurableInstructionCheckedSupersede[];
  checkedReplacedParts?: DurableInstructionCheckedReplacedPart[];
  checkedKept?: KnowledgeRuleHeldKept[];
}

const HASH = /^sha256:[a-f0-9]{64}$/u;
const RULE_ID = /^rule_[a-f0-9]{24}$/u;
const EVIDENCE_REF = /^(?:evt_[A-Za-z0-9_]{1,64}|sha256:[a-f0-9]{64})$/u;

function validCheckedSupersedes(candidate: CheckedRules): boolean {
  const entries = candidate.checkedSupersedes;
  if (entries === undefined) return true;
  return (
    Array.isArray(entries) &&
    entries.length > 0 &&
    entries.length <= 16 &&
    new Set(entries.map((entry) => entry?.ruleId)).size === entries.length &&
    entries.every(
      (entry) =>
        entry !== null &&
        typeof entry === "object" &&
        hasExactKeys(entry, ["ruleId", "olderContentHash", "reason", "evidenceRefs"]) &&
        RULE_ID.test(entry.ruleId) &&
        entry.ruleId !== candidate.ruleId &&
        HASH.test(entry.olderContentHash) &&
        (entry.reason === "newer_statement" || entry.reason === "merged") &&
        Array.isArray(entry.evidenceRefs) &&
        entry.evidenceRefs.length > 0 &&
        entry.evidenceRefs.length <= 16 &&
        entry.evidenceRefs.every((ref) => typeof ref === "string" && EVIDENCE_REF.test(ref)),
    )
  );
}

/** A kept list is never empty, and names no rule the check also found superseded. */
function validCheckedKept(candidate: CheckedRules): boolean {
  const kept = candidate.checkedKept;
  if (kept === undefined) return true;
  const decided = new Set(
    [...(candidate.checkedSupersedes ?? []), ...(candidate.checkedReplacedParts ?? [])].map(
      (entry) => entry.ruleId,
    ),
  );
  return (
    validKnowledgeRuleHeldKept(kept, candidate.ruleId) &&
    kept.length > 0 &&
    kept.every((entry) => !decided.has(entry.ruleId))
  );
}

/** Each partly replaced rule once, none of them the statement's own or one it supersedes whole. */
function validCheckedReplacedParts(candidate: CheckedRules): boolean {
  const entries = candidate.checkedReplacedParts;
  if (entries === undefined) return true;
  if (!Array.isArray(entries) || entries.length === 0 || entries.length > MAXIMUM_REPLACED_RULES)
    return false;
  const seen = new Set((candidate.checkedSupersedes ?? []).map((entry) => entry.ruleId));
  return entries.every((entry) => {
    const valid =
      entry !== null &&
      typeof entry === "object" &&
      hasExactKeys(entry, ["ruleId", "olderContentHash", "sentences", "checkRef"]) &&
      RULE_ID.test(entry.ruleId) &&
      entry.ruleId !== candidate.ruleId &&
      !seen.has(entry.ruleId) &&
      HASH.test(entry.olderContentHash) &&
      validReplacedSentences(entry.sentences) &&
      validReplacedPartCheckRef(entry.checkRef);
    if (valid) seen.add(entry.ruleId);
    return valid;
  });
}

/** Whether every list is well formed, and no rule is decided two ways. */
export function validDurableInstructionCheckedRules(candidate: CheckedRules): boolean {
  return (
    validCheckedSupersedes(candidate) &&
    validCheckedReplacedParts(candidate) &&
    validCheckedKept(candidate)
  );
}
