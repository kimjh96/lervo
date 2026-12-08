import { canonicalJson } from "./integrity.js";
import { knowledgeGlobMatch } from "./knowledge-delivery-scope.js";
import {
  validKnowledgeRuleHeldKept,
  validKnowledgeRuleMergedFrom,
  type KnowledgeRuleHeldKept,
} from "./knowledge-rule-held-kept.js";
import {
  knowledgeRuleEnforcementProblem,
  type KnowledgeRuleEnforcement,
} from "./knowledge-rule-enforcement.js";
import type { KnowledgeRuleLifecycle } from "./knowledge-rule-lifecycle.js";
import {
  knowledgeRuleUnscoped,
  type KnowledgeRuleProfile,
  type KnowledgeRuleScope,
} from "./knowledge-rule-profile.js";

/**
 * The content of a `rule_profile` item: an owner rule's lifecycle state, weight, and scope as
 * Lervo or the owner last set them. The rule's own text never changes for these. A profile
 * overrides the rule's frontmatter only while that text is the one it was based on; see
 * `currentKnowledgeRuleProfile`.
 */
export interface StoredKnowledgeRuleProfile extends KnowledgeRuleLifecycle {
  schemaVersion: 1;
  /** The content hash of the rule text this profile was decided on. */
  basedOn: string;
  scope: KnowledgeRuleScope;
  /** Repository documents the rule names; absent in a profile no derivation wrote. */
  documents?: string[];
  /** How Lervo last derived the scope and documents (rule lifecycle, "Deriving scope"). */
  scopeDerivation?: KnowledgeRuleScopeDerivation;
  /** Where the rule is enforced (ADR-0743); absent until a profile is decided for its text. */
  enforcement?: KnowledgeRuleEnforcement;
  /**
   * The rules the owner's latest statement of this rule held and left in force, each with why
   * (ADR-0782); absent when it held none, or was stored by a writer before this field.
   */
  heldKept?: KnowledgeRuleHeldKept[];
  /**
   * The rules merged into this one, oldest first (rule lifecycle, "Merging"): each is superseded
   * with reason `merged` and `supersededBy` this rule. Absent when none was.
   */
  mergedFrom?: string[];
}

/**
 * The record of one scope derivation, kept in the profile version it wrote, so the version is its
 * evidence. `derived`: the scope and documents the profile holds were derived and cross-checked.
 * `unsure`: the rule keeps the scope its text names, repository-wide when it names none, and
 * `reasonIds` say why; see `knowledgeRuleScopeDue` for when it is derived again. `withdrawn`: a
 * restore took a derived scope back, and the same text is not derived again.
 */
export interface KnowledgeRuleScopeDerivation {
  /** The content hash of the rule text it was derived on. */
  basedOn: string;
  outcome: "derived" | "unsure" | "withdrawn";
  reasonIds: string[];
  /**
   * The reaches the decision chose between: `2` for `every_reply` and `narrower` (ADR-0729).
   * Absent in a decision made under the old `repository` reach.
   */
  reachScheme?: 2;
  /**
   * The map the decision read: `2` when each area listed its files (ADR-0739). Absent in a
   * decision made on a map of area names only.
   */
  mapScheme?: 2;
  /** The reach a `derived` decision placed the rule in; absent otherwise. */
  reach?: "every_reply" | "narrower";
  /**
   * Each scope entry and document, with the words of the rule that ground it. The conversation
   * language an `every_reply` rule fixes is the target `language:<tag>`; it is evidence for the
   * language check, never a language Lervo reads (ADR-0729).
   */
  grounds: { target: string; quote: string }[];
  /** sha256 digests of the derivation's and the cross-check's responses, or the restore's evidence. */
  evidenceRefs: string[];
  /**
   * The digest of what the derivation read: the rule's text, both instructions, and the repository
   * map. An unsure judgment is derived again only once it changes.
   */
  inputsDigest?: string;
  by: "owner" | "lervo";
  decidedAt: string;
}

/** A derivation that failed in passing is tried again after this long. */
export const KNOWLEDGE_RULE_UNSURE_RETRY_MS = 7 * 24 * 60 * 60 * 1000;
/** Unsure reasons a later attempt on the same inputs can change: a call that failed in passing. */
export const KNOWLEDGE_RULE_SCOPE_TRANSIENT_REASONS: readonly string[] = [
  "check_unavailable",
  "response_invalid",
];
/** A derived scope the repository no longer has files for; the rule is derived again at once. */
export const KNOWLEDGE_RULE_SCOPE_GONE = "scope_paths_gone";

const STATES = new Set(["active", "dormant", "superseded", "retired"]);
const WEIGHTS = new Set(["required", "normal", "reference"]);
const CONTENT_HASH = /^sha256:[a-f0-9]{64}$/u;
const OUTCOMES = new Set(["derived", "unsure", "withdrawn"]);

const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");

function derivationReads(value: unknown): value is KnowledgeRuleScopeDerivation {
  const derivation = value as Partial<KnowledgeRuleScopeDerivation> | null;
  return (
    typeof derivation === "object" &&
    derivation !== null &&
    typeof derivation.basedOn === "string" &&
    CONTENT_HASH.test(derivation.basedOn) &&
    OUTCOMES.has(derivation.outcome as string) &&
    strings(derivation.reasonIds) &&
    strings(derivation.evidenceRefs) &&
    (derivation.by === "owner" || derivation.by === "lervo") &&
    typeof derivation.decidedAt === "string" &&
    (derivation.reachScheme === undefined || derivation.reachScheme === 2) &&
    (derivation.mapScheme === undefined || derivation.mapScheme === 2) &&
    (derivation.reach === undefined ||
      derivation.reach === "every_reply" ||
      derivation.reach === "narrower") &&
    (derivation.inputsDigest === undefined ||
      (typeof derivation.inputsDigest === "string" &&
        CONTENT_HASH.test(derivation.inputsDigest))) &&
    Array.isArray(derivation.grounds) &&
    derivation.grounds.every(
      (ground) =>
        typeof ground === "object" &&
        ground !== null &&
        typeof ground.target === "string" &&
        typeof ground.quote === "string",
    )
  );
}

export function serializeKnowledgeRuleProfile(profile: StoredKnowledgeRuleProfile): Uint8Array {
  return new TextEncoder().encode(`${canonicalJson(profile)}\n`);
}

/** The profile in `bytes`, or null when it is not one; a malformed profile is never guessed at. */
export function parseKnowledgeRuleProfile(bytes: Uint8Array): StoredKnowledgeRuleProfile | null {
  let value: Partial<StoredKnowledgeRuleProfile>;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes)) as Partial<StoredKnowledgeRuleProfile>;
  } catch {
    return null;
  }
  const scope = value.scope;
  if (
    value.schemaVersion !== 1 ||
    typeof value.ruleId !== "string" ||
    typeof value.basedOn !== "string" ||
    !CONTENT_HASH.test(value.basedOn) ||
    !STATES.has(value.state as string) ||
    !WEIGHTS.has(value.weight as string) ||
    typeof value.raisedByLervo !== "boolean" ||
    scope === undefined ||
    !(["paths", "roles", "phases", "actions"] as const).every((key) => Array.isArray(scope[key])) ||
    (value.documents !== undefined && !strings(value.documents)) ||
    (value.scopeDerivation !== undefined && !derivationReads(value.scopeDerivation)) ||
    (value.enforcement !== undefined &&
      knowledgeRuleEnforcementProblem(value.enforcement) !== null) ||
    (value.heldKept !== undefined && !validKnowledgeRuleHeldKept(value.heldKept, value.ruleId)) ||
    (value.mergedFrom !== undefined &&
      !validKnowledgeRuleMergedFrom(value.mergedFrom, value.ruleId))
  )
    return null;
  return value as StoredKnowledgeRuleProfile;
}

/** The lifecycle a rule starts from when no profile was stored: what its frontmatter says. */
export function initialKnowledgeRuleProfile(
  rule: KnowledgeRuleProfile,
): StoredKnowledgeRuleProfile {
  return {
    schemaVersion: 1,
    ruleId: rule.ruleId,
    basedOn: rule.contentHash,
    state: rule.state,
    weight: rule.weight,
    raisedByLervo: false,
    scope: rule.scope,
    dormantBecause: rule.dormantBecause,
    supersededBy: null,
    retiredBecause: null,
  };
}

/**
 * The rule's lifecycle now. A profile decided on the rule's current text holds. The owner writer
 * stores a profile on the text it writes, so text a profile was not decided on changed without
 * the owner: a migration import, formatting, or a Lervo write. That change moves only `basedOn`
 * and the scope the text names; the state and a weight Lervo raised stay, so a dormant rule stays
 * dormant (rule lifecycle, "Where the lifecycle is stored").
 */
export function currentKnowledgeRuleProfile(
  rule: KnowledgeRuleProfile,
  stored: StoredKnowledgeRuleProfile | null,
): StoredKnowledgeRuleProfile {
  if (stored === null || stored.ruleId !== rule.ruleId) return initialKnowledgeRuleProfile(rule);
  if (stored.basedOn === rule.contentHash) return stored;
  // A derivation and an enforcement profile were decided on the earlier text, so the new text is
  // decided again.
  const {
    documents: _documents,
    scopeDerivation: _derivation,
    enforcement: _enforcement,
    ...kept
  } = stored;
  return { ...kept, basedOn: rule.contentHash, scope: rule.scope };
}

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
 * - `stale`: a derived scope names files the repository no longer tracks; it is derived again,
 *   and falls back to the scope its text names until then.
 * - `retry_transient`: unsure because a call failed in passing; tried again after 7 days.
 * - `retry_on_inputs`: unsure on judgment; derived again only once its inputs change.
 *
 * A derived scope whose files remain, a narrower one made under the old reaches, and a taken-back
 * one are not derived again.
 */
export function knowledgeRuleScopeDue(
  rule: KnowledgeRuleProfile,
  profile: StoredKnowledgeRuleProfile,
  trackedPaths: readonly string[],
):
  | "derive"
  | "reach_scheme"
  | "map_scheme"
  | "stale"
  | "retry_transient"
  | "retry_on_inputs"
  | null {
  if (rule.scopeStated === true) return null;
  if (profile.state !== "active" && profile.state !== "dormant") return null;
  const derivation = profile.scopeDerivation;
  if (derivation === undefined || derivation.basedOn !== rule.contentHash) return "derive";
  if (derivation.outcome === "withdrawn") return null;
  if (derivation.reachScheme !== 2 && knowledgeRuleUnscoped(profile.scope)) return "reach_scheme";
  if (derivation.outcome === "derived")
    return knowledgeRuleScopeStale(profile, trackedPaths) ? "stale" : null;
  if (derivation.reasonIds.includes(KNOWLEDGE_RULE_SCOPE_GONE)) return "derive";
  if (derivation.mapScheme !== 2) return "map_scheme";
  return derivation.reasonIds.every((reason) =>
    KNOWLEDGE_RULE_SCOPE_TRANSIENT_REASONS.includes(reason),
  )
    ? "retry_transient"
    : "retry_on_inputs";
}

/**
 * Whether the rule's current derivation placed it in `every_reply` (ADR-0729): derived on its
 * current text by a decision with `reachScheme: 2`, with no narrower scope left.
 */
export function knowledgeRuleEveryReply(
  profile: Pick<StoredKnowledgeRuleProfile, "basedOn" | "scope" | "scopeDerivation">,
): boolean {
  const derivation = profile.scopeDerivation;
  return (
    derivation?.outcome === "derived" &&
    derivation.reachScheme === 2 &&
    derivation.reach === "every_reply" &&
    derivation.basedOn === profile.basedOn &&
    knowledgeRuleUnscoped(profile.scope)
  );
}

/**
 * The conversation language an `every_reply` rule fixes, as its confirmed derivation grounds it,
 * or null. Only the conversation language check reads it (ADR-0729).
 */
export function knowledgeRuleFixedLanguage(
  profile: Pick<StoredKnowledgeRuleProfile, "basedOn" | "scope" | "scopeDerivation">,
): { tag: string; quote: string } | null {
  if (!knowledgeRuleEveryReply(profile)) return null;
  const ground = profile.scopeDerivation!.grounds.find((entry) =>
    /^language:[a-z]{2,3}$/u.test(entry.target),
  );
  return ground === undefined
    ? null
    : { tag: ground.target.slice("language:".length), quote: ground.quote };
}

/** A transition an owner statement made, for the event its version records. */
export interface OwnerStatedKnowledgeRuleChange {
  profile: StoredKnowledgeRuleProfile;
  /** `fromState` is null for a rule the store did not hold; null when the state is unchanged. */
  state: {
    fromState: KnowledgeRuleProfile["state"] | null;
    toState: KnowledgeRuleProfile["state"];
  } | null;
  /** Null when the weight is unchanged or the rule is new. */
  weight: {
    fromWeight: KnowledgeRuleProfile["weight"];
    toWeight: KnowledgeRuleProfile["weight"];
  } | null;
}

/**
 * The profile an owner statement of a rule's text gives it. The statement is the owner stating
 * the rule again, and the owner can change any decision by saying so: its state, scope, and weight
 * follow the new text, so a dormant, superseded, or retired rule the owner rewrites is active
 * again unless the text names another state. A weight Lervo raised on violations stays only while
 * the text names no weight of its own. `previous` is the rule's current profile, or null for a
 * rule the store does not hold yet.
 */
export function ownerStatedKnowledgeRuleProfile(
  rule: KnowledgeRuleProfile,
  previous: StoredKnowledgeRuleProfile | null,
): OwnerStatedKnowledgeRuleChange {
  const stated = initialKnowledgeRuleProfile(rule);
  const keepRaise = previous?.raisedByLervo === true && rule.weightStated !== true;
  // The same text stated again keeps the scope Lervo derived for it, unless the text names one.
  const keepDerived =
    previous !== null &&
    previous.basedOn === rule.contentHash &&
    rule.scopeStated !== true &&
    previous.scopeDerivation !== undefined;
  const profile: StoredKnowledgeRuleProfile = {
    ...stated,
    weight: keepRaise ? previous.weight : stated.weight,
    raisedByLervo: keepRaise,
    ...(keepDerived
      ? {
          scope: previous.scope,
          ...(previous.documents === undefined ? {} : { documents: previous.documents }),
          scopeDerivation: previous.scopeDerivation!,
        }
      : {}),
    // The same text stated again keeps where it is enforced (ADR-0743).
    ...(previous !== null &&
    previous.basedOn === rule.contentHash &&
    previous.enforcement !== undefined
      ? { enforcement: previous.enforcement }
      : {}),
    // A rule's sources stay with it whatever its text; the writer sets what this statement held.
    ...(previous?.mergedFrom === undefined ? {} : { mergedFrom: previous.mergedFrom }),
  };
  return {
    profile,
    state:
      previous?.state === profile.state
        ? null
        : { fromState: previous?.state ?? null, toState: profile.state },
    weight:
      previous === null || previous.weight === profile.weight
        ? null
        : { fromWeight: previous.weight, toWeight: profile.weight },
  };
}

/** The rule as delivery sees it: its current lifecycle over its frontmatter. */
export function withStoredKnowledgeRuleProfile(
  rule: KnowledgeRuleProfile,
  stored: StoredKnowledgeRuleProfile | null,
): KnowledgeRuleProfile {
  if (stored === null || stored.ruleId !== rule.ruleId) return rule;
  const current = currentKnowledgeRuleProfile(rule, stored);
  return {
    ...rule,
    state: current.state,
    weight: current.weight,
    scope: current.scope,
    documents: current.documents ?? [],
    everyReply: knowledgeRuleEveryReply(current),
    fixedLanguage: knowledgeRuleFixedLanguage(current)?.tag ?? null,
    enforcement: current.enforcement?.basedOn === rule.contentHash ? current.enforcement : null,
    dormantBecause: current.dormantBecause,
  };
}
