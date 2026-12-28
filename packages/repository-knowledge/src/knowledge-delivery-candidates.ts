// Which rules one delivery chooses from (delivery, "What is delivered"): those its trigger and actor
// select that the session has not received, in relevance order. How they fit an answer, and whether
// the call is held for them, is the selection's.
import {
  knowledgeScopeMatch,
  type KnowledgeDeliveryActor,
  type KnowledgeDeliveryTrigger,
} from "./knowledge-delivery-scope.js";
import {
  knowledgeRuleBlock,
  knowledgeRuleRepositoryWide,
  repositoryRulePartCharacters,
} from "./knowledge-repository-rule-set.js";
import { knowledgeRuleUnscoped, type KnowledgeRuleProfile } from "./knowledge-rule-profile.js";
import { knowledgeRuleDeliveredToken } from "./knowledge-rule-replaced-parts.js";

const WEIGHT_ORDER = { required: 0, normal: 1, reference: 2 } as const;
/** What a session's delivered set holds for a rule named by ID in place of its text. */
export const KNOWLEDGE_NAMED_DELIVERY = "named:";

/** A rule a delivery may carry. */
export interface DeliveryCandidate {
  rule: KnowledgeRuleProfile;
  narrowness: number;
  changed: boolean;
}

/** Relevance (delivery, "Before an action"): weight, how narrowly the scope matches, used share. */
function byRelevance(usedShare: ReadonlyMap<string, number>) {
  return (left: DeliveryCandidate, right: DeliveryCandidate) =>
    WEIGHT_ORDER[left.rule.weight] - WEIGHT_ORDER[right.rule.weight] ||
    right.narrowness - left.narrowness ||
    (usedShare.get(right.rule.ruleId) ?? 0) - (usedShare.get(left.rule.ruleId) ?? 0) ||
    (left.rule.ruleId < right.rule.ruleId ? -1 : left.rule.ruleId > right.rule.ruleId ? 1 : 0);
}

/** The rule whole, as an answer carries it. */
export const fullBlock = (candidate: DeliveryCandidate) =>
  knowledgeRuleBlock(candidate.rule, candidate.changed);

/**
 * Whether the trigger's rules arrive whole (ADR-0729): an action, and a write, which the hook
 * holds until the session has every rule its scope selects. Files already written bring theirs
 * whole too, a call at a time, and hold nothing (ADR-0886). A read never holds anything, so its
 * left-out rules are named and come with the next call their scope matches.
 */
export function wholeTrigger(trigger: KnowledgeDeliveryTrigger): boolean {
  return trigger.kind === "action" || trigger.kind === "write" || trigger.kind === "written";
}

/**
 * Whether an action or a write selects `rule` by the scope it names, and so is held until the
 * session has it, also when the rule belongs to every session for its words (ADR-1050).
 */
function holdsByScope(
  rule: KnowledgeRuleProfile,
  trigger: KnowledgeDeliveryTrigger,
  actor: KnowledgeDeliveryActor,
): boolean {
  return (
    wholeTrigger(trigger) &&
    rule.state === "active" &&
    rule.weight !== "reference" &&
    !knowledgeRuleUnscoped(rule.scope) &&
    knowledgeScopeMatch(rule, trigger, actor) !== null
  );
}

/**
 * The rules a delivery chooses from, by kind: narrower rules sent in full or as a title line, in
 * relevance order; rules for every action, and those too long for one answer part; and the counts
 * of rules already received and of narrower rules later actions bring.
 */
export function deliveryCandidates(input: {
  rules: readonly KnowledgeRuleProfile[];
  trigger: KnowledgeDeliveryTrigger;
  actor: KnowledgeDeliveryActor;
  session: { delivered: Readonly<Record<string, string>> };
  answerCharacterLimit?: number;
  usedShare?: ReadonlyMap<string, number>;
}) {
  const { trigger, session } = input;
  const full: DeliveryCandidate[] = [];
  const titles: DeliveryCandidate[] = [];
  const wide: DeliveryCandidate[] = [];
  const tooLong: DeliveryCandidate[] = [];
  const longest =
    input.answerCharacterLimit === undefined
      ? Number.POSITIVE_INFINITY
      : repositoryRulePartCharacters(input.answerCharacterLimit);
  let alreadyDelivered = 0;
  let remaining = 0;
  for (const rule of input.rules) {
    if (rule.state === "superseded" || rule.state === "retired") continue;
    if (knowledgeRuleRepositoryWide(rule) && !holdsByScope(rule, trigger, input.actor)) {
      // Only the full text counts as received: such a rule is never named in place of its text.
      const held = session.delivered[rule.ruleId];
      const candidate = { rule, narrowness: 0, changed: held !== undefined };
      const token = knowledgeRuleDeliveredToken(rule);
      const long = fullBlock(candidate).length > longest;
      if (held === (long ? `${KNOWLEDGE_NAMED_DELIVERY}${token}` : token)) alreadyDelivered += 1;
      else (long ? tooLong : wide).push(candidate);
      continue;
    }
    const narrowness = knowledgeScopeMatch(rule, trigger, input.actor);
    const received = session.delivered[rule.ruleId];
    if (narrowness === null) {
      if (trigger.kind === "session_start" && rule.state === "active" && received === undefined)
        remaining += 1;
      continue;
    }
    // A rule a read named by ID is not received: a write or action brings it whole (ADR-0729).
    const token = knowledgeRuleDeliveredToken(rule);
    const named = received === `${KNOWLEDGE_NAMED_DELIVERY}${token}`;
    if (received === token || (named && !wholeTrigger(trigger))) {
      alreadyDelivered += 1;
      continue;
    }
    const candidate = { rule, narrowness, changed: received !== undefined };
    if (rule.state === "dormant" || rule.weight === "reference") titles.push(candidate);
    else full.push(candidate);
  }
  const order = byRelevance(input.usedShare ?? new Map());
  full.sort(order);
  titles.sort(order);
  return { full, titles, wide, tooLong, alreadyDelivered, remaining };
}
