import type { KnowledgeRuleProfile } from "@lervo/repository-knowledge";

/** Rules this process keeps derived; past it, the rule derived or used longest ago goes first. */
const KEPT_RULE_PROFILES = 512;

const kept = new Map<string, KnowledgeRuleProfile>();

function frozen<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  for (const inner of Object.values(value)) frozen(inner);
  return Object.freeze(value);
}

/**
 * An owner rule as `derive` makes it from the bytes of its text and profile, derived once per
 * process for the same hashes. The bytes are still read for every call, since a store whose
 * object went missing or was damaged must read as unreadable to a long-running process as it
 * does to a new one; the store's read verifies the bytes against their hash, so a rule derived
 * for the same hashes is exact. Parsing each rule's frontmatter again on every served tool hook
 * was 13.9 of 228 sampled seconds over 160 replayed tool calls on 2026-12-18. A rule that could
 * not be derived is not kept; a kept rule is frozen, since every reader gets the same one.
 */
export function keptRuleProfile(
  key: { ruleId: string; contentHash: string; profileHash: string | null },
  derive: () => KnowledgeRuleProfile | null,
): KnowledgeRuleProfile | null {
  const name = `${key.ruleId}\n${key.contentHash}\n${key.profileHash ?? ""}`;
  const known = kept.get(name);
  if (known !== undefined) {
    kept.delete(name);
    kept.set(name, known);
    return known;
  }
  const rule = derive();
  if (rule === null) return null;
  kept.set(name, frozen(rule));
  if (kept.size > KEPT_RULE_PROFILES) kept.delete(kept.keys().next().value!);
  return rule;
}
