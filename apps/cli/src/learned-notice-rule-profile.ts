// What a version that published only an owner rule's profile did to that rule, for the learned
// notice (ADR-0549): the review of standing rules ended or replaced part of it (ADR-1068), or Lervo
// decided its scope. A profile also changes for what the notice does not tell, such as where the
// rule is enforced, so each is read from what differs from the profile before it.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  knowledgeRuleEveryReply,
  knowledgeRuleProfileItemId,
  parseKnowledgeRuleProfile,
  type KnowledgeStoreLedger,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";
import { readKnowledgeContent } from "@lervo/repository-knowledge-runtime";

import type {
  LearnedNoticeEntry,
  LearnedRuleReviewNotice,
  LearnedScopeNotice,
} from "./learned-notice-state.js";

export type LearnedRuleProfileChange = Pick<
  LearnedNoticeEntry,
  "review" | "scope" | "changeUnread"
>;

/** A profile a version published; null for one that cannot be read. */
export function publishedRuleProfile(
  storage: KnowledgeStoreStorage,
  contentHash: string,
): Promise<StoredKnowledgeRuleProfile | null> {
  return readKnowledgeContent(storage, contentHash).then(parseKnowledgeRuleProfile, () => null);
}

/** The part Lervo's review named that the profile before did not have; null when it named none. */
function newPart(
  before: StoredKnowledgeRuleProfile | null,
  profile: StoredKnowledgeRuleProfile,
): LearnedRuleReviewNotice | null {
  const had = new Set(
    [...(before?.replacedParts ?? []), ...(before?.endedParts ?? [])].map(canonicalJson),
  );
  const isNew = (part: object) => !had.has(canonicalJson(part));
  const replaced = profile.replacedParts?.find(isNew);
  if (replaced !== undefined) return { outcome: "part_replaced", by: replaced.by };
  return profile.endedParts?.some(isNew) === true ? { outcome: "part_ended" } : null;
}

/** The scope decision the version published (rule lifecycle, "Deriving scope"); null for none. */
function newScope(
  before: StoredKnowledgeRuleProfile | null,
  profile: StoredKnowledgeRuleProfile,
): LearnedScopeNotice | null {
  const derivation = profile.scopeDerivation;
  if (
    derivation === undefined ||
    derivation.basedOn !== profile.basedOn ||
    // A scope the owner took back is not a decision of Lervo's.
    derivation.outcome === "withdrawn" ||
    (before?.scopeDerivation !== undefined &&
      canonicalJson(before.scopeDerivation) === canonicalJson(derivation))
  )
    return null;
  return {
    outcome: derivation.outcome,
    paths: profile.scope.paths,
    actions: profile.scope.actions,
    reasonIds: derivation.reasonIds,
    ...(knowledgeRuleEveryReply(profile) ? { everyReply: true as const } : {}),
  };
}

/**
 * What `version` did to the rule by its profile alone; null for nothing the notice tells. When the
 * profile or the one before it cannot be read, what changed is unknown and is said to be: read
 * against nothing, an earlier part would be told as a new one.
 */
export async function learnedRuleProfileChange(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  change: { ruleId: string; version: number; contentHash: string },
): Promise<LearnedRuleProfileChange | null> {
  const profile = await publishedRuleProfile(storage, change.contentHash);
  if (profile === null) return { changeUnread: true };
  const previous = ledger.history
    .get(knowledgeRuleProfileItemId(change.ruleId))
    ?.filter((entry) => entry.version < change.version)
    .at(-1)?.contentHash;
  const first = previous === undefined || previous === null;
  const before = first ? null : await publishedRuleProfile(storage, previous);
  if (!first && before === null) return { changeUnread: true };
  const review = newPart(before, profile);
  if (review !== null) return { review };
  const scope = newScope(before, profile);
  return scope === null ? null : { scope };
}
