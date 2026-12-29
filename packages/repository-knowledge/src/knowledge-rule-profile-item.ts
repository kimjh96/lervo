import { canonicalJson } from "./integrity.js";
import {
  maximumKnowledgeRuleMergedFrom,
  validKnowledgeRuleHeldKept,
  validKnowledgeRuleLinks,
  type KnowledgeRuleHeldKept,
} from "./knowledge-rule-held-kept.js";
import {
  decidedOnOtherSentences,
  knowledgeRuleEnforcementProblem,
  type KnowledgeRuleEnforcement,
} from "./knowledge-rule-enforcement.js";
import {
  currentEndedParts,
  validKnowledgeRuleEndedParts,
  type KnowledgeRuleEndedPart,
} from "./knowledge-rule-ended-parts.js";
import {
  validKnowledgeRuleReplacedParts,
  validKnowledgeRuleReturnedParts,
  type KnowledgeRuleReplacedPart,
  type KnowledgeRuleReturnedPart,
} from "./knowledge-rule-replaced-parts.js";
import { knowledgeRuleDeliveredToken } from "./knowledge-rule-told-parts.js";
import type { KnowledgeRuleLifecycle } from "./knowledge-rule-lifecycle.js";
import {
  knowledgeRuleUnscoped,
  type KnowledgeRuleProfile,
  type KnowledgeRuleScope,
} from "./knowledge-rule-profile.js";
import {
  KNOWLEDGE_RULE_SCOPE_SCHEMES,
  validKnowledgeRuleScopeDerivation,
  type KnowledgeRuleScopeDerivation,
} from "./knowledge-rule-scope-record.js";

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
  /**
   * The rules this one replaced in part (ADR-1063), so a reader finds them without reading every
   * rule. What holds now is in each older rule's `replacedParts`. Absent when it replaced none.
   */
  partlyReplaces?: string[];
  /**
   * The sentences of older rules in force that this rule's latest statement brought back, because it
   * ended the rule that had replaced them and nothing marks them now (ADR-1063). Absent when it
   * brought none back.
   */
  returnedParts?: KnowledgeRuleReturnedPart[];
}

const STATES = new Set(["active", "dormant", "superseded", "retired"]);
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === "string");
const WEIGHTS = new Set(["required", "normal", "reference"]);
const CONTENT_HASH = /^sha256:[a-f0-9]{64}$/u;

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
    (value.scopeDerivation !== undefined &&
      !validKnowledgeRuleScopeDerivation(value.scopeDerivation)) ||
    (value.enforcement !== undefined &&
      knowledgeRuleEnforcementProblem(value.enforcement) !== null) ||
    (value.heldKept !== undefined && !validKnowledgeRuleHeldKept(value.heldKept, value.ruleId)) ||
    (value.mergedFrom !== undefined &&
      (!validKnowledgeRuleLinks(value.mergedFrom, value.ruleId) ||
        value.mergedFrom.length > maximumKnowledgeRuleMergedFrom)) ||
    (value.partlyReplaces !== undefined &&
      !validKnowledgeRuleLinks(value.partlyReplaces, value.ruleId)) ||
    (value.replacedParts !== undefined &&
      !validKnowledgeRuleReplacedParts(value.replacedParts, value.ruleId)) ||
    (value.endedParts !== undefined && !validKnowledgeRuleEndedParts(value.endedParts)) ||
    (value.returnedParts !== undefined &&
      !validKnowledgeRuleReturnedParts(value.returnedParts, value.ruleId))
  )
    return null;
  return value as StoredKnowledgeRuleProfile;
}

/**
 * `next` without the enforcement profile Lervo decided, when which sentences hold changed since:
 * a refusal may rest on a sentence that no longer holds, or miss one that holds again. The
 * resident decides it again from what holds now (ADR-1068). One the owner decided stays.
 */
function enforcedByWhatHolds(
  before: StoredKnowledgeRuleProfile,
  next: StoredKnowledgeRuleProfile,
): StoredKnowledgeRuleProfile {
  if (next.enforcement?.by !== "lervo") return next;
  const told = (profile: StoredKnowledgeRuleProfile) =>
    knowledgeRuleDeliveredToken({ ...profile, contentHash: profile.basedOn });
  const now = told(next);
  if (told(before) === now || !decidedOnOtherSentences(next.enforcement, now)) return next;
  const { enforcement: _decidedOnOtherSentences, ...kept } = next;
  return kept;
}

/** `profile` with exactly `parts`, and no field for none. */
export function withReplacedParts(
  profile: StoredKnowledgeRuleProfile,
  parts: KnowledgeRuleReplacedPart[],
): StoredKnowledgeRuleProfile {
  const next: StoredKnowledgeRuleProfile = { ...profile, replacedParts: parts };
  if (parts.length === 0) delete next.replacedParts;
  return enforcedByWhatHolds(profile, next);
}

/** `profile` with exactly the ended `parts`, and no field for none. */
export function withEndedParts(
  profile: StoredKnowledgeRuleProfile,
  parts: KnowledgeRuleEndedPart[],
): StoredKnowledgeRuleProfile {
  const next: StoredKnowledgeRuleProfile = { ...profile, endedParts: parts };
  if (parts.length === 0) delete next.endedParts;
  return enforcedByWhatHolds(profile, next);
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
    derivation.reachScheme === KNOWLEDGE_RULE_SCOPE_SCHEMES.reachScheme &&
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
    ...(previous?.partlyReplaces === undefined ? {} : { partlyReplaces: previous.partlyReplaces }),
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
  const endedParts = currentEndedParts(current.endedParts, rule.text);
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
    retiredBecause: current.retiredBecause,
    ...(current.replacedParts === undefined ? {} : { replacedParts: current.replacedParts }),
    ...(endedParts.length === 0 ? {} : { endedParts }),
  };
}
