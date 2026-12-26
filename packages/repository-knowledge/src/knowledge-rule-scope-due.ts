import { knowledgeGlobMatch } from "./knowledge-delivery-scope.js";
import { knowledgeRuleUnscoped, type KnowledgeRuleProfile } from "./knowledge-rule-profile.js";
import type { StoredKnowledgeRuleProfile } from "./knowledge-rule-profile-item.js";
import { KNOWLEDGE_RULE_SCOPE_SCHEMES } from "./knowledge-rule-scope-record.js";

/*
 * When Lervo derives an owner rule's scope again (rule lifecycle, "Deriving scope"): the schedule of
 * re-derivation, apart from the stored profile's shape, which changes for other reasons.
 */

/** A derivation that failed in passing, or could not search, is tried again after this long. */
export const KNOWLEDGE_RULE_UNSURE_RETRY_DAYS = 7;
export const KNOWLEDGE_RULE_UNSURE_RETRY_MS =
  KNOWLEDGE_RULE_UNSURE_RETRY_DAYS * 24 * 60 * 60 * 1000;
/** Unsure reasons a later attempt on the same inputs can change: a call that failed in passing. */
export const KNOWLEDGE_RULE_SCOPE_TRANSIENT_REASONS: readonly string[] = [
  "check_unavailable",
  "response_invalid",
];
/** A derived scope the repository no longer has files for; the rule is derived again at once. */
export const KNOWLEDGE_RULE_SCOPE_GONE = "scope_paths_gone";

/** Whether a derived scope names a path or document the repository no longer tracks. */
export function knowledgeRuleScopeStale(
  profile: Pick<StoredKnowledgeRuleProfile, "scope" | "documents">,
  trackedPaths: readonly string[],
): boolean {
  const tracked = new Set(trackedPaths);
  return (
    profile.scope.paths.some((glob) =>
      trackedPaths.every((path) => knowledgeGlobMatch(glob, path) === null),
    ) || (profile.documents ?? []).some((document) => !tracked.has(document))
  );
}

/**
 * Why Lervo would derive the rule's scope now, or null when it would not (rule lifecycle,
 * "Deriving scope"). Only a rule in force or dormant whose text names no scope is derived.
 *
 * - `derive`: no derivation holds for its current text, or its derived files are gone.
 * - `reach_scheme`: a decision made under the old `repository` reach that left the rule with no
 *   narrower scope; it is a new judgment, so it is due at once (ADR-0729).
 * - `map_scheme`: unsure on a map that listed no area's files; the map now shows where work lives,
 *   so it is a new judgment, due at once (ADR-0739).
 * - `action_scheme`: a derived scope that names actions, decided before actions meant what they
 *   mean now; a new judgment, due at once (ADR-0856).
 * - `probe_scheme`: a derived scope of paths whose check never saw where governed work occurs in
 *   what the scope leaves out; a new judgment, due at once (ADR-1010).
 * - `stale`: a derived scope names files the repository no longer tracks; it is derived again,
 *   and falls back to the scope its text names until then.
 * - `retry_unsearched`: a derived scope of paths whose proposal named nothing to search for, so what
 *   it leaves out is unknown; it keeps its scope and is tried again after 7 days (ADR-1010).
 * - `retry_transient`: unsure because a call failed in passing; tried again after 7 days.
 * - `retry_on_inputs`: unsure on judgment; derived again only once its inputs change.
 *
 * Any other derived scope whose files remain, a narrower one made under the old reaches, and a taken-back
 * one are not derived again. Only `lervo knowledge rules derive` decides a scope Lervo took back
 * again (ADR-0994).
 */
export function knowledgeRuleScopeDue(
  rule: KnowledgeRuleProfile,
  profile: StoredKnowledgeRuleProfile,
  trackedPaths: readonly string[],
):
  | "derive"
  | "reach_scheme"
  | "map_scheme"
  | "action_scheme"
  | "probe_scheme"
  | "stale"
  | "retry_unsearched"
  | "retry_transient"
  | "retry_on_inputs"
  | null {
  if (rule.scopeStated === true) return null;
  if (profile.state !== "active" && profile.state !== "dormant") return null;
  const derivation = profile.scopeDerivation;
  if (derivation === undefined || derivation.basedOn !== rule.contentHash) return "derive";
  if (derivation.outcome === "withdrawn") return null;
  if (
    derivation.reachScheme !== KNOWLEDGE_RULE_SCOPE_SCHEMES.reachScheme &&
    knowledgeRuleUnscoped(profile.scope)
  )
    return "reach_scheme";
  if (
    derivation.outcome === "derived" &&
    derivation.actionScheme !== KNOWLEDGE_RULE_SCOPE_SCHEMES.actionScheme &&
    profile.scope.actions.length > 0
  )
    return "action_scheme";
  if (derivation.outcome === "derived") {
    if (knowledgeRuleScopeStale(profile, trackedPaths)) return "stale";
    if (profile.scope.paths.length === 0) return null;
    if (derivation.probeScheme !== KNOWLEDGE_RULE_SCOPE_SCHEMES.probeScheme) return "probe_scheme";
    return derivation.leftOutUnsearched === true ? "retry_unsearched" : null;
  }
  if (derivation.reasonIds.includes(KNOWLEDGE_RULE_SCOPE_GONE)) return "derive";
  if (derivation.mapScheme !== KNOWLEDGE_RULE_SCOPE_SCHEMES.mapScheme) return "map_scheme";
  return derivation.reasonIds.every((reason) =>
    KNOWLEDGE_RULE_SCOPE_TRANSIENT_REASONS.includes(reason),
  )
    ? "retry_transient"
    : "retry_on_inputs";
}
