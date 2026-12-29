// Which sentences of a stored owner rule hold now. A stored profile names every part a later rule
// took the place of, that rule's end included, since the later rule may be restored; so what holds
// is read from the later rules' states, never from the older rule's profile alone.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  currentEndedParts,
  currentReplacedParts,
  normalizedRuleText,
  replacingRuleStanding,
  ruleTextWithout,
  type KnowledgeReplacingRuleStanding,
  type KnowledgeRuleEndedPart,
  type KnowledgeRuleReplacedPart,
  type KnowledgeStoreLedger,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import { currentRuleProfile } from "./knowledge-owner-replacements.js";

export interface KnowledgeRulePartsNow {
  /** The parts that count as replaced; a later rule that cannot be read still holds. */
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
  const standings = new Map<string, KnowledgeReplacingRuleStanding>();
  const unreadable: string[] = [];
  for (const { by } of profile.replacedParts ?? []) {
    if (standings.has(by)) continue;
    const later = await currentRuleProfile(storage, ledger, by).catch(() => {
      unreadable.push(by);
      return null;
    });
    standings.set(by, unreadable.includes(by) ? "unknown" : replacingRuleStanding(later));
  }
  return {
    replacedParts: currentReplacedParts(profile.replacedParts, text, (by) => standings.get(by)!),
    endedParts: currentEndedParts(profile.endedParts, text),
    unreadable,
  };
}

/** The sentences of the rule that do not hold now, whether they ended or a later rule replaced them. */
export async function knowledgeRuleSentencesOver(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  ruleId: string,
  text: string,
): Promise<ReadonlySet<string>> {
  const profile = await currentRuleProfile(storage, ledger, ruleId);
  if (profile === null) return new Set();
  const { replacedParts, endedParts } = await knowledgeRulePartsNow(storage, ledger, profile, text);
  return new Set(
    [...replacedParts, ...endedParts].flatMap(({ sentences }) => sentences.map(normalizedRuleText)),
  );
}

/** Whether nothing of `quote` holds: a sentence that is over holds it, or such sentences fill it. */
export function quoteIsOver(quote: string, over: ReadonlySet<string>): boolean {
  const asked = normalizedRuleText(quote);
  return [...over].some((entry) => entry.includes(asked)) || ruleTextWithout(asked, over) === "";
}
