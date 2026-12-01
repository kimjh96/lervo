// Planning an owner statement against the knowledge store (ADR-0687, rollout step 4). Once the
// store holds a project's owner rules, a rule file left in the checkout until the cleanup pull
// request reaches it is read by no one, so a plan compares the statement with the store's rules.
// A rule that is not active reads as absent: restating it, or returning to its wording, is a new
// statement that the owner writer publishes, which reactivates the rule with its event.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";

import { readKnowledgeRuleProfile } from "./knowledge-rule-changes.js";
import { readKnowledgeContent, readKnowledgeStore } from "./knowledge-store.js";
import { knowledgeOwnerWriteRoute, withKnowledgeStoreAt } from "./knowledge-write-route.js";

const GENERATED_RULE_PATH = /^docs\/instructions\/generated\/(rule_[a-f0-9]{24})\.md$/u;

export interface StoreInstructionPlanning {
  /** A generated rule's text in the store by its former path; null when absent or not active. */
  readRule(path: string): Promise<string | null>;
  /** Owner rules the store holds that are dormant, superseded, or retired. */
  inactiveRuleIds: ReadonlySet<string>;
}

/** The rule ID a generated rule path names, or undefined for any other path. */
export function generatedRuleIdOf(path: string): string | undefined {
  return GENERATED_RULE_PATH.exec(path)?.[1];
}

/**
 * A snapshot of the store's owner rules for planning, or null while the repository holds them.
 * It is read whole, so planning never holds the store open across a provider call.
 */
export async function storeInstructionPlanning(
  storage: KnowledgeStoreStorage,
): Promise<StoreInstructionPlanning | null> {
  if (knowledgeOwnerWriteRoute(storage).route === "repository") return null;
  const ledger = readKnowledgeStore(storage);
  const texts = new Map<string, string>();
  const inactive = new Set<string>();
  for (const item of ledger.items.values()) {
    if (item.kind !== "owner_rule") continue;
    const text = new TextDecoder().decode(await readKnowledgeContent(storage, item.contentHash));
    const profile = await readKnowledgeRuleProfile(storage, ledger, item.itemId).catch(() => null);
    if (profile !== null && profile.state !== "active") inactive.add(item.itemId);
    else texts.set(item.itemId, text);
  }
  return {
    readRule: async (path) => {
      const ruleId = generatedRuleIdOf(path);
      return ruleId === undefined ? null : (texts.get(ruleId) ?? null);
    },
    inactiveRuleIds: inactive,
  };
}

/** The same snapshot for a checkout, opening and closing its store. */
export function readStoreInstructionPlanning(
  repositoryRoot: string,
): Promise<StoreInstructionPlanning | null> {
  return withKnowledgeStoreAt(repositoryRoot, storeInstructionPlanning);
}
