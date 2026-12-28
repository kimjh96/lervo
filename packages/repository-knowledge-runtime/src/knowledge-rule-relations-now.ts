// How one owner rule stands to the others now, for a reader of that rule: what merged into it, which
// of its sentences later rules took the place of, and the rules it replaces in part.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  currentReplacedParts,
  knowledgeRuleInForce,
  withReplacedParts,
  type KnowledgeRuleState,
  type KnowledgeStoreLedger,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import { readKnowledgeRuleProfile } from "./knowledge-rule-changes.js";
import { readKnowledgeContent } from "./knowledge-store.js";

export interface KnowledgeRuleRelations {
  /** The rule's profile, naming only the replaced parts that hold now. */
  profile?: StoredKnowledgeRuleProfile;
  /**
   * The sources in the profile's `mergedFrom` that this rule still supersedes; a source restored
   * since its merge is history the profile keeps, not a rule merged into this one now.
   */
  merged?: string[];
  /** The rules in force that this one replaces in part. */
  partlyReplaces?: string[];
}

/** Each relation is absent when there is none, and all of them without a readable profile. */
export async function knowledgeRuleRelationsNow(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  rule: { ruleId: string; text: string; profile: StoredKnowledgeRuleProfile | undefined },
): Promise<KnowledgeRuleRelations> {
  const { ruleId, text, profile } = rule;
  if (profile === undefined) return {};
  const merged: string[] = [];
  for (const sourceId of profile.mergedFrom ?? []) {
    const source = await readKnowledgeRuleProfile(storage, ledger, sourceId).catch(() => null);
    if (source?.state === "superseded" && source.supersededBy === ruleId) merged.push(sourceId);
  }
  const inForce = knowledgeRuleInForce(profile.state);
  const states = new Map<string, KnowledgeRuleState>();
  const partlyReplaces: string[] = [];
  for (const [otherId, other] of ledger.items) {
    if (other.kind !== "owner_rule" || otherId === ruleId) continue;
    const beside = await readKnowledgeRuleProfile(storage, ledger, otherId).catch(() => null);
    if (beside === null) continue;
    states.set(otherId, beside.state);
    if (!inForce || !knowledgeRuleInForce(beside.state)) continue;
    const mine = beside.replacedParts?.filter((part) => part.by === ruleId);
    if (mine === undefined || mine.length === 0) continue;
    const besideText = new TextDecoder().decode(
      await readKnowledgeContent(storage, other.contentHash),
    );
    if (currentReplacedParts(mine, besideText, () => "active").length > 0)
      partlyReplaces.push(otherId);
  }
  const parts = currentReplacedParts(
    profile.replacedParts,
    text,
    (id) => states.get(id) ?? (ledger.items.has(id) ? "unknown" : "absent"),
  );
  return {
    profile: withReplacedParts(profile, parts),
    ...(partlyReplaces.length === 0 ? {} : { partlyReplaces: partlyReplaces.sort() }),
    ...(merged.length === 0 ? {} : { merged }),
  };
}
