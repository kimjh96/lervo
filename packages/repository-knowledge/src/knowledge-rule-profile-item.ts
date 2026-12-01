import { canonicalJson } from "./integrity.js";
import type { KnowledgeRuleLifecycle } from "./knowledge-rule-lifecycle.js";
import type { KnowledgeRuleProfile, KnowledgeRuleScope } from "./knowledge-rule-profile.js";

/**
 * The content of a `rule_profile` item: an owner rule's lifecycle state, weight, and scope as
 * Lervo or the owner last set them. The rule's own text never changes for these; a profile
 * overrides what the rule's frontmatter says.
 */
export interface StoredKnowledgeRuleProfile extends KnowledgeRuleLifecycle {
  schemaVersion: 1;
  scope: KnowledgeRuleScope;
}

const STATES = new Set(["active", "dormant", "superseded", "retired"]);
const WEIGHTS = new Set(["required", "normal", "reference"]);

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
    state: rule.state,
    weight: rule.weight,
    raisedByLervo: false,
    scope: rule.scope,
    dormantBecause: rule.dormantBecause,
    supersededBy: null,
    retiredBecause: null,
  };
}

/** The rule as delivery sees it: the stored profile, when there is one, over its frontmatter. */
export function withStoredKnowledgeRuleProfile(
  rule: KnowledgeRuleProfile,
  stored: StoredKnowledgeRuleProfile | null,
): KnowledgeRuleProfile {
  if (stored === null || stored.ruleId !== rule.ruleId) return rule;
  return {
    ...rule,
    state: stored.state,
    weight: stored.weight,
    scope: stored.scope,
    dormantBecause: stored.dormantBecause,
  };
}
