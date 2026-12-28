// Which sentences of a stored owner rule hold now. A stored profile names every part a later rule
// took the place of, that rule's end included, since the later rule may be restored; so what holds
// is read from the later rules' states, never from the older rule's profile alone.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  currentEndedParts,
  currentReplacedParts,
  normalizedRuleText,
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
  let left = normalizedRuleText(quote);
  // Longest first, so a sentence that is part of another does not break the longer one apart.
  for (const sentence of [...over].sort((a, b) => b.length - a.length)) {
    if (sentence.includes(left)) return true;
    left = normalizedRuleText(left.replaceAll(sentence, " "));
  }
  return left === "";
}
