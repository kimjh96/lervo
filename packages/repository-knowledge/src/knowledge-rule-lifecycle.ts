import type {
  KnowledgeRuleDormancy,
  KnowledgeRuleState,
  KnowledgeRuleWeight,
} from "./knowledge-rule-profile.js";
import type { KnowledgeRuleEndedPart } from "./knowledge-rule-ended-parts.js";
import type { KnowledgeRuleReplacedPart } from "./knowledge-rule-replaced-parts.js";

/**
 * The rule lifecycle (ADR-0687, rule lifecycle): which state and weight changes are allowed, and
 * on what evidence. Lervo decides on evidence and never waits for the owner; every change can be
 * undone with `lervo knowledge rules restore`, and the owner is told after the fact. These are the
 * decisions alone: storing a change as a version and telling the owner are the caller's.
 */
export type KnowledgeRuleStateReason =
  | "stated"
  | "used_again"
  | "unused"
  | "scope_unmatched"
  | "imported"
  | "newer_statement"
  | "conflict_check"
  | "merged"
  | "owner_said"
  | "scope_gone"
  | "ended"
  | "restored";

export type KnowledgeRuleWeightReason = "stated" | "violations" | "violations_stopped" | "unused";

/** Who decided: the owner by saying so, or Lervo on evidence. */
export type KnowledgeRuleDecider = "owner" | "lervo";

/** Why a rule was retired: the owner said so, or what it applied to or asked for is over. */
export type KnowledgeRuleRetirement = "owner_said" | "scope_gone" | "ended";

export interface KnowledgeRuleLifecycle {
  ruleId: string;
  state: KnowledgeRuleState;
  weight: KnowledgeRuleWeight;
  /** Whether Lervo raised the weight to `required` on violations, so it may lower it again. */
  raisedByLervo: boolean;
  dormantBecause: KnowledgeRuleDormancy | null;
  supersededBy: string | null;
  retiredBecause: KnowledgeRuleRetirement | null;
  /**
   * The sentences later rules took the place of, one entry per later rule (rule lifecycle, "The
   * later statement"). The rest of the rule stays in force; the owner stating the rule again, or
   * taking the replacement back, drops them. Absent when none was replaced.
   */
  replacedParts?: KnowledgeRuleReplacedPart[];
  /**
   * The sentences whose request has ended (rule lifecycle, "The rule review"). Dropped as the
   * replaced parts are. Absent when none ended.
   */
  endedParts?: KnowledgeRuleEndedPart[];
}

export type KnowledgeRuleChangeRequest =
  | {
      kind: "state";
      toState: KnowledgeRuleState;
      reason: KnowledgeRuleStateReason;
      by: KnowledgeRuleDecider;
      supersededBy?: string;
      evidenceRefs: readonly string[];
    }
  | {
      kind: "weight";
      toWeight: KnowledgeRuleWeight;
      reason: KnowledgeRuleWeightReason;
      by: KnowledgeRuleDecider;
      evidenceRefs: readonly string[];
    };

export type KnowledgeRuleChangeRefusal =
  /** `by: lervo` names no evidence; the event schema refuses such a change too. */
  | "evidence_required"
  /** Evidence is an event ID or the sha256 digest of what was matched, never free text. */
  | "evidence_invalid"
  /** Dormancy and lowered weight for disuse wait for a citation measure (rule lifecycle, "Measurement"). */
  | "disuse_measurement_off"
  /** A `required` rule never goes dormant by itself. */
  | "required_never_dormant_by_itself"
  /**
   * Only the owner retires a rule because the owner said so; Lervo never does it for them. `by` is
   * the caller's own word, so a caller passes `owner` only after confirming the owner's words.
   */
  | "owner_words_required"
  /** The reason does not lead from this state to that one. */
  | "transition_invalid"
  /** A superseded rule names the rule that supersedes it, and not itself. */
  | "successor_required"
  /** Lervo raises a weight to `required` only on three distinct observed violations. */
  | "violations_required"
  /** A violation reference is not a `knowledge.rule.violation_observed` of this rule in 30 days. */
  | "violations_unverified"
  /** Lervo lowers only a weight it raised itself. */
  | "not_raised_by_lervo"
  /** Nothing would change. */
  | "unchanged";

export type KnowledgeRuleChangeDecision =
  | {
      outcome: "change";
      next: KnowledgeRuleLifecycle;
      from: KnowledgeRuleState | KnowledgeRuleWeight;
      to: KnowledgeRuleState | KnowledgeRuleWeight;
    }
  | { outcome: "refused"; refusal: KnowledgeRuleChangeRefusal };

/** An event ID, or the sha256 digest of a matched sentence or file list, as the event schema takes. */
const EVIDENCE_REF = /^(?:evt_[A-Za-z0-9_]{1,64}|sha256:[a-f0-9]{64})$/u;

/** Three `knowledge.rule.violation_observed` events within 30 days raise `normal` to `required`. */
export const KNOWLEDGE_RULE_RAISE_VIOLATIONS = 3;
export const KNOWLEDGE_RULE_VIOLATION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

/** What the store holds under one event ID, as far as a violation check needs it. */
export interface KnowledgeRuleEvidenceEvent {
  type: string;
  payload: { ruleId?: unknown; source?: unknown; evidenceRef?: unknown; occurredAt?: unknown };
}

/**
 * The violation references that are not a `knowledge.rule.violation_observed` of this rule within
 * the 30 days before `now`, or that repeat an observation an earlier reference already counts: the
 * same source and evidence recorded again at another time. A raise to `required` names only
 * verified, distinct ones, because `required` is the weight that holds commits for an
 * acknowledgement.
 */
export function unverifiedKnowledgeRuleViolations(
  ruleId: string,
  evidenceRefs: readonly string[],
  lookup: (eventId: string) => KnowledgeRuleEvidenceEvent | null,
  now: Date,
): string[] {
  const observations = new Set<string>();
  return [...new Set(evidenceRefs)].filter((ref) => {
    const event = lookup(ref);
    if (event === null || event.type !== "knowledge.rule.violation_observed") return true;
    if (event.payload.ruleId !== ruleId) return true;
    const age = now.getTime() - Date.parse(String(event.payload.occurredAt));
    if (!(age >= 0 && age <= KNOWLEDGE_RULE_VIOLATION_WINDOW_MS)) return true;
    const observation = JSON.stringify([event.payload.source, event.payload.evidenceRef]);
    if (observations.has(observation)) return true;
    observations.add(observation);
    return false;
  });
}

/** The reasons that lead to each state, and the states each may leave. */
const STATE_REASONS: Readonly<
  Record<
    KnowledgeRuleState,
    readonly { reason: KnowledgeRuleStateReason; from: readonly KnowledgeRuleState[] }[]
  >
> = {
  active: [
    { reason: "used_again", from: ["dormant"] },
    { reason: "stated", from: ["dormant"] },
    { reason: "restored", from: ["dormant", "superseded", "retired"] },
  ],
  dormant: [
    { reason: "scope_unmatched", from: ["active"] },
    { reason: "imported", from: ["active"] },
    { reason: "unused", from: ["active"] },
  ],
  superseded: [
    { reason: "newer_statement", from: ["active", "dormant"] },
    { reason: "conflict_check", from: ["active", "dormant"] },
    { reason: "merged", from: ["active", "dormant"] },
  ],
  retired: [
    { reason: "owner_said", from: ["active", "dormant", "superseded"] },
    { reason: "scope_gone", from: ["active", "dormant"] },
    { reason: "ended", from: ["active", "dormant"] },
  ],
};

function refused(refusal: KnowledgeRuleChangeRefusal): KnowledgeRuleChangeDecision {
  return { outcome: "refused", refusal };
}

function decideState(
  rule: KnowledgeRuleLifecycle,
  request: Extract<KnowledgeRuleChangeRequest, { kind: "state" }>,
): KnowledgeRuleChangeDecision {
  if (request.reason === "unused") return refused("disuse_measurement_off");
  // An active rule is restored when sentences of it were replaced or ended: it applies whole again.
  if (request.reason === "restored" && rule.state === "active" && request.toState === "active") {
    if ((rule.replacedParts ?? []).length === 0 && (rule.endedParts ?? []).length === 0)
      return refused("unchanged");
    const whole = { ...rule };
    delete whole.replacedParts;
    delete whole.endedParts;
    return { outcome: "change", next: whole, from: rule.state, to: request.toState };
  }
  if (rule.state === request.toState) return refused("unchanged");
  const allowed = STATE_REASONS[request.toState].find((entry) => entry.reason === request.reason);
  if (allowed === undefined || !allowed.from.includes(rule.state))
    return refused("transition_invalid");
  if (request.toState === "dormant" && request.by === "lervo" && rule.weight === "required")
    return refused("required_never_dormant_by_itself");
  if (request.reason === "owner_said" && request.by !== "owner")
    return refused("owner_words_required");
  if (
    request.toState === "superseded" &&
    (request.supersededBy === undefined || request.supersededBy === rule.ruleId)
  )
    return refused("successor_required");
  const next: KnowledgeRuleLifecycle = {
    ...rule,
    state: request.toState,
    dormantBecause:
      request.toState === "dormant" ? (request.reason as KnowledgeRuleDormancy) : null,
    supersededBy: request.toState === "superseded" ? request.supersededBy! : null,
    retiredBecause:
      request.toState === "retired" ? (request.reason as KnowledgeRuleRetirement) : null,
  };
  // A rule taken back applies as the owner stated it, also where part of it had been read as ended.
  if (request.reason === "restored") delete next.endedParts;
  return { outcome: "change", next, from: rule.state, to: request.toState };
}

function decideWeight(
  rule: KnowledgeRuleLifecycle,
  request: Extract<KnowledgeRuleChangeRequest, { kind: "weight" }>,
): KnowledgeRuleChangeDecision {
  if (request.reason === "unused") return refused("disuse_measurement_off");
  if (rule.weight === request.toWeight) return refused("unchanged");
  if (request.by === "lervo") {
    if (request.reason === "violations") {
      if (rule.weight !== "normal" || request.toWeight !== "required")
        return refused("transition_invalid");
      if (request.evidenceRefs.length < KNOWLEDGE_RULE_RAISE_VIOLATIONS)
        return refused("violations_required");
    } else if (request.reason === "violations_stopped") {
      if (rule.weight !== "required" || request.toWeight !== "normal")
        return refused("transition_invalid");
      if (!rule.raisedByLervo) return refused("not_raised_by_lervo");
    } else return refused("transition_invalid");
  } else if (request.reason !== "stated") return refused("transition_invalid");
  return {
    outcome: "change",
    next: {
      ...rule,
      weight: request.toWeight,
      raisedByLervo: request.by === "lervo" && request.reason === "violations",
    },
    from: rule.weight,
    to: request.toWeight,
  };
}

/**
 * Whether a state or weight change may happen, and the rule after it. A change Lervo makes names
 * its evidence: event IDs, the conflict check's version, or the digests of the sentences it
 * matched. The owner's own change needs none; the owner statement is the evidence.
 */
export function decideKnowledgeRuleChange(
  rule: KnowledgeRuleLifecycle,
  input: KnowledgeRuleChangeRequest,
): KnowledgeRuleChangeDecision {
  // Each reference counts once.
  const request = { ...input, evidenceRefs: [...new Set(input.evidenceRefs)] };
  if (request.by === "lervo" && request.evidenceRefs.length === 0)
    return refused("evidence_required");
  if (!request.evidenceRefs.every((ref) => EVIDENCE_REF.test(ref)))
    return refused("evidence_invalid");
  return request.kind === "state" ? decideState(rule, request) : decideWeight(rule, request);
}
