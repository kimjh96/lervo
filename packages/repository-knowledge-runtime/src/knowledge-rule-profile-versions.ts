// One stored version of an owner rule's profile, which may no longer read, and what an owner
// statement keeps of a rule whose current profile does not (rule lifecycle, "State").
import { messageText } from "@lervo/message-catalog";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeRuleProfileItemId,
  parseKnowledgeRuleProfile,
  type KnowledgeStoreLedger,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import { readKnowledgeContent } from "./knowledge-store.js";
import { storedObjectFailure } from "./stored-object-failure.js";

/**
 * The profile one version of the store holds, or why it holds none that reads: its content is gone,
 * damaged, or no rule profile. Any other failure says nothing of the profile and throws, so what
 * the store holds is not taken for lost and the caller's work is tried again.
 */
export async function readRuleProfileVersion(
  storage: KnowledgeStoreStorage,
  contentHash: string,
): Promise<{ profile: StoredKnowledgeRuleProfile } | { profile: null; why: string }> {
  try {
    const profile = parseKnowledgeRuleProfile(await readKnowledgeContent(storage, contentHash));
    return profile === null
      ? { profile, why: messageText("ownerRule.profileVersionNotAProfile") }
      : { profile };
  } catch (error) {
    if (storedObjectFailure(error) === null) throw error;
    return { profile: null, why: error instanceof Error ? error.message : String(error) };
  }
}

/** The links of a rule to others, which outlive the text and the state it had. */
export type KnowledgeRuleLinks = Pick<StoredKnowledgeRuleProfile, "mergedFrom" | "partlyReplaces">;

/**
 * The links an owner statement carries on when the rule's current profile does not read: those of
 * the newest version that does. Null while the current profile reads or none is stored. The state,
 * scope, and weight are not taken from an older version, because the one that does not read may
 * have changed them; the statement starts them again, and a warning says so.
 */
export async function linksOfUnreadProfile(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  ruleId: string,
): Promise<KnowledgeRuleLinks | null> {
  const itemId = knowledgeRuleProfileItemId(ruleId);
  const item = ledger.items.get(itemId);
  if (item === undefined) return null;
  const now = await readRuleProfileVersion(storage, item.contentHash);
  if (now.profile !== null) return null;
  process.emitWarning(messageText("ownerRule.profileStartedAgain", { ruleId, why: now.why }), {
    type: "LervoKnowledgeWarning",
    code: "knowledge_rule_profile_started_again",
  });
  for (const { contentHash } of (ledger.history.get(itemId) ?? []).toReversed()) {
    if (contentHash === null) break;
    const { profile } = await readRuleProfileVersion(storage, contentHash);
    if (profile === null) continue;
    const { mergedFrom, partlyReplaces } = profile;
    return {
      ...(mergedFrom === undefined ? {} : { mergedFrom }),
      ...(partlyReplaces === undefined ? {} : { partlyReplaces }),
    };
  }
  return {};
}
