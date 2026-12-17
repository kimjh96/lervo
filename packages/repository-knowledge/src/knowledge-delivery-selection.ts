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
import type { KnowledgeRuleProfile } from "./knowledge-rule-profile.js";

/**
 * Budgets in characters for rules with a narrower scope (delivery, "Session start" and "Before an
 * action"). Rules that apply to every action have no such budget (ADR-0719). A write or an action
 * that is denied for its rules fills the provider's answer instead (ADR-0823).
 */
export const KNOWLEDGE_SESSION_START_CHARACTERS = 2000;
export const KNOWLEDGE_ACTION_CHARACTERS = 1500;

/** What a session has received, which the next delivery leaves out (delivery, "Once per session"). */
export interface KnowledgeDeliverySessionState {
  /**
   * Rule ID to the content hash the session received, full text or title line, or to
   * `named:<hash>` for a rule too long for any delivery, which is named by ID once.
   */
  delivered: Readonly<Record<string, string>>;
  /**
   * Scopes whose call was denied once already. A write or action is denied again while a rule it
   * selects is undelivered (ADR-0729); this list keeps only the rules for every action, which deny
   * once per scope, from denying again.
   */
  deniedScopes: readonly string[];
}

export interface KnowledgeOmittedRule {
  itemId: string;
  reason: "character_limit" | "not_applicable";
}

export interface KnowledgeDeliverySelection {
  /** `deny` refuses the call with `text` as its reason; `context` adds `text`; `none` says nothing. */
  decision: "context" | "deny" | "none";
  text: string;
  /** Every rule chosen for this delivery: full text, title line, or omitted for space. */
  selectedRuleIds: string[];
  /** The rules whose full text is in `text`. */
  loadedRuleIds: string[];
  /** The rules shown only by a title line: dormant or `reference` rules (delivery, "Before an action"). */
  titleRuleIds: string[];
  omittedRules: KnowledgeOmittedRule[];
  /**
   * Rules this session has not received that the next delivery carries in full: rules that apply
   * to every action beyond what one provider answer holds (ADR-0719), and rules a write or action
   * selects beyond its 1,500 characters, which the retried call brings (ADR-0729). Neither is named in
   * place of its text.
   */
  deferredRuleIds: string[];
  /** Applicable rules this session received already, so they are left out. */
  alreadyDelivered: number;
  /** The state after this delivery. */
  session: KnowledgeDeliverySessionState;
}

const WEIGHT_ORDER = { required: 0, normal: 1, reference: 2 } as const;
/** What a session's delivered set holds for a rule named by ID in place of its text. */
export const KNOWLEDGE_NAMED_DELIVERY = "named:";
const NAMED = KNOWLEDGE_NAMED_DELIVERY;
const MAXIMUM_DELIVERED = 256;
const MAXIMUM_DENIED_SCOPES = 64;

interface Candidate {
  rule: KnowledgeRuleProfile;
  narrowness: number;
  changed: boolean;
}

/** Relevance (delivery, "Before an action"): weight, how narrowly the scope matches, used share. */
function byRelevance(usedShare: ReadonlyMap<string, number>) {
  return (left: Candidate, right: Candidate) =>
    WEIGHT_ORDER[left.rule.weight] - WEIGHT_ORDER[right.rule.weight] ||
    right.narrowness - left.narrowness ||
    (usedShare.get(right.rule.ruleId) ?? 0) - (usedShare.get(left.rule.ruleId) ?? 0) ||
    (left.rule.ruleId < right.rule.ruleId ? -1 : left.rule.ruleId > right.rule.ruleId ? 1 : 0);
}

const showCommand = (ruleId: string) => `\`lervo knowledge rules show ${ruleId}\``;

const fullBlock = (candidate: Candidate) => knowledgeRuleBlock(candidate.rule, candidate.changed);

function titleLine(rule: KnowledgeRuleProfile): string {
  const state =
    rule.state === "dormant" ? `dormant, ${rule.dormantBecause ?? "scope_unmatched"}` : rule.weight;
  return `- ${rule.title} (${state}) · ${showCommand(rule.ruleId)}`;
}

function omittedLine(ruleIds: readonly string[], room: number): string {
  if (ruleIds.length === 0) return "";
  const head =
    "Also applies, not shown for space; read each with `lervo knowledge rules show <rule-id>`: ";
  let listed = ruleIds.length;
  for (; listed > 0; listed -= 1) {
    const rest = ruleIds.length - listed;
    const line = `${head}${ruleIds.slice(0, listed).join(", ")}${rest > 0 ? `, +${rest} more` : ""}.`;
    if (line.length <= room) return line;
  }
  return `${head}+${ruleIds.length} more (\`lervo knowledge rules\`).`;
}

/**
 * The scopes a write or action delivered rules for: the action itself, or each path pattern of the
 * delivered rules (`*` for a rule with no paths). A scope is denied at most once per session.
 */
function scopeKeys(trigger: KnowledgeDeliveryTrigger, loaded: readonly Candidate[]): string[] {
  if (trigger.kind === "action") return [`action:${trigger.action}`];
  const keys = new Set<string>();
  for (const { rule } of loaded)
    for (const pattern of rule.scope.paths.length === 0 ? ["*"] : rule.scope.paths)
      keys.add(`path:${pattern}`);
  return [...keys].sort();
}

/**
 * Whether the trigger's rules arrive whole (ADR-0729): an action, and a write, which the hook
 * holds until the session has every rule its scope selects. A read never holds anything, so its
 * left-out rules are named and come with the next call their scope matches.
 */
function wholeTrigger(trigger: KnowledgeDeliveryTrigger): boolean {
  return trigger.kind === "action" || trigger.kind === "write";
}

/** Says how many more rules the call selects, without naming them in place of their text. */
function actionDeferredLine(count: number): string {
  const rules = count === 1 ? "rule this call selects comes" : "rules this call selects come";
  return `${count} more owner ${rules} in full when you repeat it; the call runs once you hold them all.`;
}

function deferredLine(count: number): string {
  const rules =
    count === 1
      ? "rule that applies to every action comes"
      : "rules that apply to every action come";
  return `${count} more owner ${rules} in full with the next answer; read all now with \`lervo knowledge rules\`.`;
}

/** Names the rules for every action that no hook answer can carry whole (ADR-0719). */
export function repositoryRuleTooLongLine(ruleIds: readonly string[]): string {
  if (ruleIds.length === 0) return "";
  return `Owner rules that apply to every action but are too long for one hook answer; read each in full now with \`lervo knowledge rules show <rule-id>\`: ${ruleIds.join(", ")}.`;
}

const byRuleId = (left: Candidate, right: Candidate) =>
  left.rule.ruleId < right.rule.ruleId ? -1 : left.rule.ruleId > right.rule.ruleId ? 1 : 0;

/**
 * The rules that apply to every action and the session has not received, in full, as many as fit
 * in `limit` and at least one. The rest come with the next delivery, so none is ever left out.
 */
function packRepositoryWide(
  wide: readonly Candidate[],
  limit: number,
): { loaded: Candidate[]; deferred: Candidate[] } {
  const loaded: Candidate[] = [];
  let length = 0;
  for (const [index, candidate] of [...wide].sort(byRuleId).entries()) {
    const added = fullBlock(candidate).length + (loaded.length === 0 ? 0 : 2);
    if (loaded.length > 0 && length + added > limit)
      return { loaded, deferred: [...wide].sort(byRuleId).slice(index) };
    loaded.push(candidate);
    length += added;
  }
  return { loaded, deferred: [] };
}

function sessionCountLine(remaining: number): string {
  return `${remaining} more owner rule${remaining === 1 ? "" : "s"} reach you before the reads and actions they cover. Read any now with \`lervo knowledge rules show <rule-id>\` (all: \`lervo knowledge rules\`) and learned skills with \`lervo knowledge skills show <name>\`.`;
}

/**
 * The rules a delivery chooses from, by kind: narrower rules sent in full or as a title line, in
 * relevance order; rules for every action, and those too long for one answer part; and the counts
 * of rules already received and of narrower rules later actions bring.
 */
function deliveryCandidates(input: {
  rules: readonly KnowledgeRuleProfile[];
  trigger: KnowledgeDeliveryTrigger;
  actor: KnowledgeDeliveryActor;
  session: KnowledgeDeliverySessionState;
  answerCharacterLimit?: number;
  usedShare?: ReadonlyMap<string, number>;
}) {
  const { trigger, session } = input;
  const full: Candidate[] = [];
  const titles: Candidate[] = [];
  const wide: Candidate[] = [];
  const tooLong: Candidate[] = [];
  const longest =
    input.answerCharacterLimit === undefined
      ? Number.POSITIVE_INFINITY
      : repositoryRulePartCharacters(input.answerCharacterLimit);
  let alreadyDelivered = 0;
  let remaining = 0;
  for (const rule of input.rules) {
    if (rule.state === "superseded" || rule.state === "retired") continue;
    if (knowledgeRuleRepositoryWide(rule)) {
      // Only the full text counts as received: such a rule is never named in place of its text.
      const held = session.delivered[rule.ruleId];
      const candidate = { rule, narrowness: 0, changed: held !== undefined };
      const long = fullBlock(candidate).length > longest;
      if (held === (long ? `${NAMED}${rule.contentHash}` : rule.contentHash)) alreadyDelivered += 1;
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
    const named = received === `${NAMED}${rule.contentHash}`;
    if (received === rule.contentHash || (named && !wholeTrigger(trigger))) {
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

/**
 * The line for rules left out for space: named by ID, shortening itself to fit `room`, or at an
 * action or write only counted, since its rules arrive whole with its retry (ADR-0729).
 */
function leftOutLine(action: boolean, left: readonly Candidate[], room: number): string {
  if (action) return left.length === 0 ? "" : actionDeferredLine(left.length);
  return omittedLine(
    left.map((candidate) => candidate.rule.ruleId),
    room,
  );
}

/**
 * Chooses what one delivery carries (delivery, "What is delivered"). It starts with `header`, the
 * version line. Rules with a narrower scope that the session has not received follow by
 * relevance while they fit in `characterLimit`, or at a write or action in what the rules for
 * every action leave of `wholeCharacterLimit`; dormant and `reference` ones get one title line.
 * At a read, those that do not fit are named by ID; at a write or action, at least one comes whole
 * and the rest are counted, never named. Then every rule that applies to every action and the
 * session has not received, in full whatever its weight, within `repositoryWideCharacterLimit`;
 * the rest are deferred to the next delivery, never left out (ADR-0719). A write or action is
 * denied, with the rules as the reason, while a `required` or `normal` rule it selects is
 * undelivered (ADR-0729), and once per scope for the rules that apply to every action.
 */
export function selectKnowledgeDelivery(input: {
  header: string;
  rules: readonly KnowledgeRuleProfile[];
  trigger: KnowledgeDeliveryTrigger;
  actor: KnowledgeDeliveryActor;
  session: KnowledgeDeliverySessionState;
  characterLimit: number;
  /** Room for the rules that apply to every action; defaults to `characterLimit`. */
  repositoryWideCharacterLimit?: number;
  /**
   * Room of the whole answer at a write or an action, which its narrower rules deny until each
   * arrived (ADR-0729): they fill what the rules for every action leave of it, never less than
   * `characterLimit`, so one denial carries as many as the provider takes (ADR-0823). Defaults to
   * `characterLimit`.
   */
  wholeCharacterLimit?: number;
  /**
   * The largest answer the provider takes into the model's context whole. A rule for every action
   * longer than one part of such an answer is named by ID once, never sent cut off (ADR-0719).
   */
  answerCharacterLimit?: number;
  usedShare?: ReadonlyMap<string, number>;
}): KnowledgeDeliverySelection {
  const { trigger, session } = input;
  const { full, titles, wide, tooLong, alreadyDelivered, remaining } = deliveryCandidates(input);

  const parts = [input.header];
  const loaded: Candidate[] = [];
  const shown: Candidate[] = [];
  const omitted: Candidate[] = [];
  const countLine = trigger.kind === "session_start" ? sessionCountLine(remaining) : "";
  const length = (extra: readonly string[]) =>
    [...parts, ...extra].filter((part) => part !== "").join("\n\n").length;
  // The line naming omitted rules shortens itself to fit, down to a count, so packing reserves
  // only that count's line and a rule that fits beside it is never left out for the IDs.
  // ADR-0729: the rules of an action or a write arrive whole. What does not fit is never named by
  // ID: the call is denied with as many as fit, at least one, and each retry brings the next.
  const action = wholeTrigger(trigger);
  const everywhere = packRepositoryWide(
    wide,
    input.repositoryWideCharacterLimit ?? input.characterLimit,
  );
  const wideParts = [
    ...everywhere.loaded.map(fullBlock),
    everywhere.deferred.length === 0 ? "" : deferredLine(everywhere.deferred.length),
    repositoryRuleTooLongLine(tooLong.map((candidate) => candidate.rule.ruleId)),
  ].filter((part) => part !== "");
  // ADR-0823: the call is denied while any of its rules is undelivered, so splitting them across
  // denials adds only retries, each resending the call; they fill what one answer holds.
  const limit =
    action && input.wholeCharacterLimit !== undefined
      ? Math.max(
          input.characterLimit,
          input.wholeCharacterLimit - wideParts.join("\n\n").length - "\n\n".length,
        )
      : input.characterLimit;
  const reserve = (left: readonly Candidate[]) => [leftOutLine(action, left, 0), countLine];
  for (const [index, candidate] of full.entries()) {
    const block = fullBlock(candidate);
    const rest = [...omitted, ...full.slice(index + 1), ...titles];
    const first = action && loaded.length === 0;
    if (first || length([block, ...reserve(rest)]) <= limit) {
      parts.push(block);
      loaded.push(candidate);
    } else omitted.push(candidate);
  }
  const lines: string[] = [];
  for (const [index, candidate] of titles.entries()) {
    const line = titleLine(candidate.rule);
    const rest = [...omitted, ...titles.slice(index + 1)];
    const first = action && loaded.length + lines.length === 0;
    if (first || length([[...lines, line].join("\n"), ...reserve(rest)]) <= limit) {
      lines.push(line);
      shown.push(candidate);
    } else omitted.push(candidate);
  }
  if (lines.length > 0) parts.push(`Also applies; read before relying on it:\n${lines.join("\n")}`);
  const room = limit - length([countLine]) - 2 * "\n\n".length;
  const actionDeferred = action ? [...omitted] : [];
  parts.push(leftOutLine(action, omitted, room));
  parts.push(...wideParts, countLine);
  loaded.push(...everywhere.loaded);
  omitted.push(...tooLong);

  // Only a rule whose full text the reason carries is a cause to deny. An action or a write is
  // denied again while a rule it selects is undelivered (ADR-0729): each denial brings at least one
  // more whole rule, so the retries end, and the call runs once the session holds them all.
  const keys =
    (trigger.kind === "write" || trigger.kind === "action") && loaded.length > 0
      ? scopeKeys(trigger, loaded)
      : [];
  // A `reference` or dormant rule, shown by its title, never denies (delivery, "Before an action").
  const fullRule = (candidate: Candidate) => full.includes(candidate);
  const deny =
    keys.some((key) => !session.deniedScopes.includes(key)) ||
    (action && (loaded.some(fullRule) || actionDeferred.some(fullRule)));
  const delivered = { ...session.delivered };
  for (const candidate of [...loaded, ...shown])
    delivered[candidate.rule.ruleId] = candidate.rule.contentHash;
  // A rule too long for any delivery is named once; one left out beside others comes next time.
  // An action's or write's rule is never named: it comes whole with the retried call.
  for (const candidate of omitted)
    if (
      tooLong.includes(candidate) ||
      (!action && `${input.header}\n\n${fullBlock(candidate)}`.length > input.characterLimit)
    )
      delivered[candidate.rule.ruleId] = `${NAMED}${candidate.rule.contentHash}`;
  const nothing = loaded.length + shown.length + omitted.length === 0;
  const text = parts.filter((part) => part !== "").join("\n\n");
  return {
    decision: deny ? "deny" : nothing && trigger.kind !== "session_start" ? "none" : "context",
    text: nothing && trigger.kind !== "session_start" ? "" : text,
    selectedRuleIds: [...loaded, ...shown, ...omitted].map((candidate) => candidate.rule.ruleId),
    loadedRuleIds: loaded.map((candidate) => candidate.rule.ruleId),
    titleRuleIds: shown.map((candidate) => candidate.rule.ruleId),
    omittedRules: omitted.map((candidate) => ({
      itemId: candidate.rule.ruleId,
      reason: "character_limit",
    })),
    deferredRuleIds: [...actionDeferred, ...everywhere.deferred].map(
      (candidate) => candidate.rule.ruleId,
    ),
    alreadyDelivered,
    session: {
      delivered: boundedDelivered(delivered),
      deniedScopes: deny
        ? [...new Set([...session.deniedScopes, ...keys])].slice(-MAXIMUM_DENIED_SCOPES)
        : [...session.deniedScopes],
    },
  };
}

/** Keeps the newest entries, so a long session's state stays bounded. */
function boundedDelivered(delivered: Record<string, string>): Record<string, string> {
  const entries = Object.entries(delivered);
  return entries.length <= MAXIMUM_DELIVERED
    ? delivered
    : Object.fromEntries(entries.slice(entries.length - MAXIMUM_DELIVERED));
}

/** The empty state of a session that has received nothing, or whose context was compacted. */
export const EMPTY_KNOWLEDGE_DELIVERY_SESSION: KnowledgeDeliverySessionState = {
  delivered: {},
  deniedScopes: [],
};
