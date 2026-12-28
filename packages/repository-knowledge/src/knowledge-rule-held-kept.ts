// What a statement's conflict check left in force, and which rules it merged (ADR-0782). The
// classifier lists rules a statement replaces; a listed rule the statement does not name is held
// and judged against it. One the check finds contradicted or repeated is superseded in the
// statement's version; every other held rule stays in force, and the statement's own profile keeps
// it with the reason, so the owner can see why both rules stay. A rule merged into the statement is
// kept among the statement's sources (rule lifecycle, "Merging").

/**
 * Why a held rule stays in force beside the statement:
 *
 * - `unrelated`, `scope_not_shared`, `citation_unverified`: the check's verdict decided nothing;
 * - `check_failed`: the call failed or answered out of contract;
 * - `rule_absent`: the store no longer had the rule, so nothing was asked;
 * - `check_deferred`: intake could not run the call now;
 * - `check_not_run`: no check ran for it, as for a rule held only when the candidate was applied;
 * - `rule_changed`: the check found it superseded, but its text changed before the apply.
 */
export const knowledgeRuleHeldKeptReasons = [
  "unrelated",
  "scope_not_shared",
  "citation_unverified",
  "check_failed",
  "rule_absent",
  "check_deferred",
  "check_not_run",
  "rule_changed",
] as const;

export type KnowledgeRuleHeldKeptReason = (typeof knowledgeRuleHeldKeptReasons)[number];

/** One held rule a statement left in force, with why. Only a rule ID and a closed reason. */
export interface KnowledgeRuleHeldKept {
  ruleId: string;
  reason: KnowledgeRuleHeldKeptReason;
}

/** A statement holds at most 16 rules, the classifier's `replaces` bound. */
export const maximumKnowledgeRuleHeldKept = 16;
/** The rules one rule lists as merged into it, or as replaced by it in part; the newest stay. */
export const maximumKnowledgeRuleLinks = 64;

const RULE_ID = /^rule_[a-f0-9]{24}$/u;
const REASONS = new Set<string>(knowledgeRuleHeldKeptReasons);

/** Whether `value` is a list of held rules kept, each once, none of them `ownRuleId`. */
export function validKnowledgeRuleHeldKept(value: unknown, ownRuleId: string): boolean {
  if (!Array.isArray(value) || value.length > maximumKnowledgeRuleHeldKept) return false;
  const ids = new Set<string>();
  for (const entry of value as unknown[]) {
    if (entry === null || typeof entry !== "object") return false;
    const keys = Object.keys(entry);
    const { ruleId, reason } = entry as Partial<KnowledgeRuleHeldKept>;
    if (
      keys.length !== 2 ||
      typeof ruleId !== "string" ||
      !RULE_ID.test(ruleId) ||
      ruleId === ownRuleId ||
      ids.has(ruleId) ||
      typeof reason !== "string" ||
      !REASONS.has(reason)
    )
      return false;
    ids.add(ruleId);
  }
  return true;
}

/** Whether `value` is a non-empty list of distinct rule IDs, none of them `ownRuleId`. */
export function validKnowledgeRuleLinks(value: unknown, ownRuleId: string): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= maximumKnowledgeRuleLinks &&
    new Set(value).size === value.length &&
    value.every(
      (ruleId) => typeof ruleId === "string" && RULE_ID.test(ruleId) && ruleId !== ownRuleId,
    )
  );
}

/**
 * The held rules the statement's version leaves whole beside it, sorted by rule ID. A rule the
 * version superseded or replaced in part is not kept. A rule the check found replaced, whole or in
 * part, that the version did not change that way changed under the check (`rule_changed`); any
 * other rule keeps the check's reason, or `check_not_run` when no check judged it. Past the bound
 * the rules given last are left out, so the caller gives the held ones first.
 */
export function knowledgeRuleHeldKept(input: {
  ownRuleId: string;
  /** The rules the statement holds when it is applied. */
  heldRuleIds: readonly string[];
  /** What the check decided for the rules it kept. */
  checkedKept: readonly KnowledgeRuleHeldKept[];
  /** The rules the check found the statement supersedes or replaces in part. */
  checkedReplacedRuleIds: readonly string[];
  /** The rules this version superseded or replaced in part. */
  replacedRuleIds: readonly string[];
}): KnowledgeRuleHeldKept[] {
  const replaced = new Set(input.replacedRuleIds);
  const checkedReplaced = new Set(input.checkedReplacedRuleIds);
  const reasons = new Map(input.checkedKept.map((entry) => [entry.ruleId, entry.reason]));
  return [...new Set(input.heldRuleIds)]
    .filter((ruleId) => ruleId !== input.ownRuleId && !replaced.has(ruleId))
    .slice(0, maximumKnowledgeRuleHeldKept)
    .sort()
    .map((ruleId) => ({
      ruleId,
      reason: checkedReplaced.has(ruleId)
        ? "rule_changed"
        : (reasons.get(ruleId) ?? "check_not_run"),
    }));
}

/**
 * The rules a rule lists after a version added `added`, oldest first: its sources (`mergedFrom`)
 * or the rules it replaces in part (`partlyReplaces`). The ones it listed come first, then each new
 * one in rule ID order; `undefined` when it has none. Past `maximumKnowledgeRuleLinks` the oldest
 * drop out.
 */
export function knowledgeRuleLinks(
  listed: readonly string[] | undefined,
  added: readonly string[],
): string[] | undefined {
  const all = [...new Set([...(listed ?? []), ...[...added].sort()])];
  return all.length === 0 ? undefined : all.slice(-maximumKnowledgeRuleLinks);
}
