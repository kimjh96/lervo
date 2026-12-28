// Which sentences of a stored owner rule hold now. A stored profile names every part a later rule
// took the place of, that rule's end included, since the later rule may be restored; so what holds
// is read from the later rules' states, never from the older rule's profile alone.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  currentEndedParts,
  currentReplacedParts,
  type KnowledgeRuleEndedPart,
  type KnowledgeRuleReplacedPart,
  type KnowledgeRuleState,
  type KnowledgeStoreLedger,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import { currentRuleProfile } from "./knowledge-owner-replacements.js";

export interface KnowledgeRulePartsNow {
  /** The parts a later rule in force replaces; a later rule that cannot be read still holds. */
  replacedParts: KnowledgeRuleReplacedPart[];
  endedParts: KnowledgeRuleEndedPart[];
  /** The later rules that could not be read. */
  unreadable: string[];
}

/** The parts of `text` that do not hold now, by the rule's `profile` and the later rules' states. */
export async function knowledgeRulePartsNow(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  profile: StoredKnowledgeRuleProfile,
  text: string,
): Promise<KnowledgeRulePartsNow> {
  const states = new Map<string, KnowledgeRuleState | "absent" | "unknown">();
  const unreadable: string[] = [];
  for (const { by } of profile.replacedParts ?? []) {
    if (states.has(by)) continue;
    const later = await currentRuleProfile(storage, ledger, by).catch(() => {
      unreadable.push(by);
      return null;
    });
    states.set(by, later?.state ?? (unreadable.includes(by) ? "unknown" : "absent"));
  }
  return {
    replacedParts: currentReplacedParts(profile.replacedParts, text, (by) => states.get(by)!),
    endedParts: currentEndedParts(profile.endedParts, text),
    unreadable,
  };
}
