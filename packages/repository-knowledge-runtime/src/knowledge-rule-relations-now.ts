// How one owner rule stands to the others now, for a reader of that rule: what merged into it, which
// of its sentences later rules took the place of, and the rules it replaces in part.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  currentReplacedParts,
  knowledgeRuleInForce,
  replacingRuleHolds,
  replacingRuleStanding,
  type KnowledgeStoreLedger,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import { currentRuleProfile } from "./knowledge-owner-replacements.js";
import { knowledgeRulePartsNow } from "./knowledge-rule-holds-now.js";
import { readKnowledgeContent } from "./knowledge-store.js";

export interface KnowledgeRuleRelations {
  /** The rule's profile, naming only the replaced and ended parts that stand now. */
  profile?: StoredKnowledgeRuleProfile;
  /**
   * The sources in the profile's `mergedFrom` that this rule still supersedes; a source restored
   * since its merge is history the profile keeps, not a rule merged into this one now.
   */
  merged?: string[];
  /** The rules in force that this one replaces in part, also once it is finished itself. */
  partlyReplaces?: string[];
  /** The rules beside this one that could not be read, so how they stand to it is unknown. */
  unreadable?: string[];
  /** The rule's own profile could not be read, so where it applies and what it replaced is unknown. */
  profileUnread?: true;
}

/** Each relation is absent when there is none. */
export async function knowledgeRuleRelationsNow(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  rule: { ruleId: string; text: string; profile: StoredKnowledgeRuleProfile },
): Promise<KnowledgeRuleRelations> {
  const { ruleId, text, profile } = rule;
  const unreadable = new Set<string>();
  // Null for a rule the store no longer holds; one that cannot be read is named, never left out.
  const beside = (otherId: string): Promise<StoredKnowledgeRuleProfile | null> =>
    currentRuleProfile(storage, ledger, otherId).catch(() => {
      unreadable.add(otherId);
      return null;
    });
  const merged: string[] = [];
  for (const sourceId of profile.mergedFrom ?? []) {
    const source = await beside(sourceId);
    if (source?.state === "superseded" && source.supersededBy === ruleId) merged.push(sourceId);
  }
  const partlyReplaces: string[] = [];
  const replaces = replacingRuleHolds(replacingRuleStanding(profile));
  for (const olderId of replaces ? (profile.partlyReplaces ?? []) : []) {
    const older = await beside(olderId);
    if (older === null || !knowledgeRuleInForce(older.state)) continue;
    const mine = older.replacedParts?.filter((part) => part.by === ruleId);
    const olderText = new TextDecoder().decode(
      await readKnowledgeContent(storage, ledger.items.get(olderId)!.contentHash),
    );
    if (currentReplacedParts(mine, olderText, () => "active").length > 0)
      partlyReplaces.push(olderId);
  }
  const now = await knowledgeRulePartsNow(storage, ledger, profile, text);
  for (const by of now.unreadable) unreadable.add(by);
  const { replacedParts: _everReplaced, endedParts: _everEnded, ...rest } = profile;
  return {
    profile: {
      ...rest,
      ...(now.replacedParts.length === 0 ? {} : { replacedParts: now.replacedParts }),
      ...(now.endedParts.length === 0 ? {} : { endedParts: now.endedParts }),
    },
    ...(partlyReplaces.length === 0 ? {} : { partlyReplaces: partlyReplaces.sort() }),
    ...(merged.length === 0 ? {} : { merged }),
    ...(unreadable.size === 0 ? {} : { unreadable: [...unreadable].sort() }),
  };
}
