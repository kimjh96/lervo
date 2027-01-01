import type { KnowledgeRuleForm } from "@lervo/schemas";

import {
  deliveryCandidates,
  fullBlock,
  KNOWLEDGE_NAMED_DELIVERY,
  wholeTrigger,
  type DeliveryCandidate as Candidate,
} from "./knowledge-delivery-candidates.js";
import {
  actionDeferredLine,
  deferredLine,
  omittedLine,
  repositoryRuleTooLongLine,
  sessionCountLine,
  titleLine,
  writtenDeferredLine,
  writtenFilesLine,
} from "./knowledge-delivery-lines.js";
import type {
  KnowledgeDeliveryActor,
  KnowledgeDeliveryTrigger,
} from "./knowledge-delivery-scope.js";
import type { KnowledgeRuleProfile } from "./knowledge-rule-profile.js";
import { knowledgeRuleDeliveredToken } from "./knowledge-rule-told-parts.js";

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

/** A rule an answer carried, and the form the model got it in (ADR-0853). */
export interface KnowledgeCarriedRule {
  ruleId: string;
  form: KnowledgeRuleForm;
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
  /**
   * Every rule `text` carries with its form (ADR-0853): whole, by title, by ID, or only counted.
   * It covers the selected rules and the deferred ones, each once.
   */
  ruleForms: KnowledgeCarriedRule[];
  /** Applicable rules this session received already, so they are left out. */
  alreadyDelivered: number;
  /** The state after this delivery. */
  session: KnowledgeDeliverySessionState;
}

/**
 * Marks one context keeps; past it the oldest go, and what they name is given again as if it never
 * came. A long context took 332 different rules and lessons on 2026-12-30, so this only bounds the
 * state's file and is not reached at work.
 */
export const MAXIMUM_DELIVERED = 1_024;
const MAXIMUM_DENIED_SCOPES = 64;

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

const byRuleId = (left: Candidate, right: Candidate) =>
  left.rule.ruleId < right.rule.ruleId ? -1 : left.rule.ruleId > right.rule.ruleId ? 1 : 0;

interface PackedRules {
  loaded: Candidate[];
  deferred: Candidate[];
}

/**
 * The rules that apply to every action and the session has not received, in full, as many as fit
 * in `limit` and at least one. The rest come with the next delivery, so none is ever left out.
 */
function packRepositoryWide(wide: readonly Candidate[], limit: number): PackedRules {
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

/** The parts of the text for the rules that apply to every action. */
function repositoryWideParts(packed: PackedRules, tooLong: readonly Candidate[]): string[] {
  return [
    ...packed.loaded.map(fullBlock),
    packed.deferred.length === 0 ? "" : deferredLine(packed.deferred.length),
    repositoryRuleTooLongLine(tooLong.map((candidate) => candidate.rule.ruleId)),
  ].filter((part) => part !== "");
}

/** Moves the last packed rules to the next delivery until the text `fits`, or none is left. */
function deferUntilFits(packed: PackedRules, fits: (each: PackedRules) => boolean): PackedRules {
  let { loaded, deferred } = packed;
  while (loaded.length > 0 && !fits({ loaded, deferred })) {
    deferred = [loaded.at(-1)!, ...deferred];
    loaded = loaded.slice(0, -1);
  }
  return { loaded, deferred };
}

/**
 * The line for rules left out for space: named by ID, shortening itself to fit `room`, or at an
 * action or write only counted, since its rules arrive whole with its retry (ADR-0729), or for
 * files already written with the next call.
 */
function leftOutLine(
  trigger: KnowledgeDeliveryTrigger,
  left: readonly Candidate[],
  room: number,
): { text: string; named: number } {
  if (wholeTrigger(trigger)) {
    const line = trigger.kind === "written" ? writtenDeferredLine : actionDeferredLine;
    return { text: left.length === 0 ? "" : line(left.length), named: 0 };
  }
  return omittedLine(
    left.map((candidate) => candidate.rule.ruleId),
    room,
    trigger.kind === "read",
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
 * undelivered (ADR-0729), and once per scope for the rules that apply to every action. Files an
 * earlier command wrote bring their rules the same way and deny nothing (ADR-0886).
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
  /**
   * The room this whole text has in an answer that carries more than knowledge (ADR-0919). A rule
   * for every action that passes it comes with the next delivery, even when that leaves none here.
   */
  textCharacterLimit?: number;
  usedShare?: ReadonlyMap<string, number>;
}): KnowledgeDeliverySelection {
  const { trigger, session } = input;
  const { full, titles, wide, tooLong, alreadyDelivered, remaining } = deliveryCandidates(input);

  const parts = [input.header];
  if (trigger.kind === "written" && full.length > 0) parts.push(writtenFilesLine(trigger));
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
  const packed = packRepositoryWide(
    wide,
    input.repositoryWideCharacterLimit ?? input.characterLimit,
  );
  const wideParts = (each: PackedRules) => repositoryWideParts(each, tooLong);
  // ADR-0823: the call is denied while any of its rules is undelivered, so splitting them across
  // denials adds only retries, each resending the call; they fill what one answer holds.
  const limit =
    action && input.wholeCharacterLimit !== undefined
      ? Math.max(
          input.characterLimit,
          input.wholeCharacterLimit - wideParts(packed).join("\n\n").length - "\n\n".length,
        )
      : input.characterLimit;
  const reserve = (left: readonly Candidate[]) => [leftOutLine(trigger, left, 0).text, countLine];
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
  const leftOut = leftOutLine(trigger, omitted, room);
  parts.push(leftOut.text);
  const everywhere = deferUntilFits(
    packed,
    (each) => length([...wideParts(each), countLine]) <= (input.textCharacterLimit ?? Infinity),
  );
  const ruleForms = [
    ...inForm([...loaded, ...everywhere.loaded], "full"),
    ...inForm(shown, "title"),
    ...inForm([...omitted.slice(0, leftOut.named), ...tooLong], "id"),
    ...inForm([...omitted.slice(leftOut.named), ...everywhere.deferred], "counted"),
  ];
  parts.push(...wideParts(everywhere), countLine);
  loaded.push(...everywhere.loaded);
  omitted.push(...tooLong);

  // Only a rule whose full text the reason carries is a cause to deny. An action or a write is
  // denied again while a rule it selects is undelivered (ADR-0729): each denial brings at least one
  // more whole rule, so the retries end, and the call runs once the session holds them all.
  // A possible write may write nothing, so the rules for every action ride on it as on a read and
  // only the rules for editing it selects hold it (ADR-0860).
  const scoped =
    trigger.kind === "action" || (trigger.kind === "write" && trigger.possible !== true);
  const keys = scoped && loaded.length > 0 ? scopeKeys(trigger, loaded) : [];
  // A `reference` or dormant rule, shown by its title, never denies (delivery, "Before an action").
  const fullRule = (candidate: Candidate) => full.includes(candidate);
  const deny =
    keys.some((key) => !session.deniedScopes.includes(key)) ||
    (action &&
      trigger.kind !== "written" &&
      (loaded.some(fullRule) || actionDeferred.some(fullRule)));
  const delivered = { ...session.delivered };
  for (const candidate of [...loaded, ...shown])
    delivered[candidate.rule.ruleId] = knowledgeRuleDeliveredToken(candidate.rule);
  // A rule too long for any delivery is named once; one left out beside others comes next time.
  // An action's or write's rule is never named: it comes whole with the retried call.
  for (const candidate of omitted)
    if (
      tooLong.includes(candidate) ||
      (!action && `${input.header}\n\n${fullBlock(candidate)}`.length > input.characterLimit)
    )
      delivered[candidate.rule.ruleId] =
        `${KNOWLEDGE_NAMED_DELIVERY}${knowledgeRuleDeliveredToken(candidate.rule)}`;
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
    ruleForms,
    alreadyDelivered,
    session: {
      delivered: boundedDelivered(delivered),
      deniedScopes: deny
        ? [...new Set([...session.deniedScopes, ...keys])].slice(-MAXIMUM_DENIED_SCOPES)
        : [...session.deniedScopes],
    },
  };
}

function inForm(candidates: readonly Candidate[], form: KnowledgeRuleForm): KnowledgeCarriedRule[] {
  return candidates.map((candidate) => ({ ruleId: candidate.rule.ruleId, form }));
}

/** Keeps the newest marks, so a state that never empties stays bounded. */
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
