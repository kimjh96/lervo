import { canonicalJson } from "./integrity.js";
import type { KnowledgeRuleLifecycle } from "./knowledge-rule-lifecycle.js";
import type { KnowledgeRuleProfile, KnowledgeRuleScope } from "./knowledge-rule-profile.js";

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
}

const STATES = new Set(["active", "dormant", "superseded", "retired"]);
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
    !(["paths", "roles", "phases", "actions"] as const).every((key) => Array.isArray(scope[key]))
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
 * The rule's lifecycle now. A profile decided on the rule's current text holds. Once the owner
 * rewrites the rule, the rewrite is the owner stating it again, and the owner can change any
 * decision by saying so: the state, scope, and weight follow the new text, so a dormant,
 * superseded, or retired rule the owner rewrites is delivered again. Only a weight Lervo raised on
 * violations stays, and only while the new text names no weight of its own.
 */
export function currentKnowledgeRuleProfile(
  rule: KnowledgeRuleProfile,
  stored: StoredKnowledgeRuleProfile | null,
): StoredKnowledgeRuleProfile {
  if (stored === null || stored.ruleId !== rule.ruleId) return initialKnowledgeRuleProfile(rule);
  if (stored.basedOn === rule.contentHash) return stored;
  const keepRaise = stored.raisedByLervo && rule.weightStated !== true;
  return {
    ...initialKnowledgeRuleProfile(rule),
    weight: keepRaise ? stored.weight : rule.weight,
    raisedByLervo: keepRaise,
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
    dormantBecause: current.dormantBecause,
  };
}
