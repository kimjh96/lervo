// The rules an owner statement replaces only in part (rule lifecycle, "The later statement"). The
// conflict check found sentences the statement leaves to follow, so the older rule keeps its state
// and its text, and its profile names the replaced sentences. The owner writer publishes these
// profiles in the version that carries the statement.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  currentReplacedParts,
  knowledgeRuleInForce,
  withReplacedPart,
  withReplacedParts,
  type KnowledgeRuleReplacedPart,
  type KnowledgeRuleState,
  type KnowledgeStoreLedger,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import {
  currentRuleProfile,
  ruleProfileChange,
  type OwnerRuleReplacement,
  type PendingRuleChange,
} from "./knowledge-owner-replacements.js";
import { readKnowledgeContent } from "./knowledge-store.js";

/** The parts of `profile` whose later rule is in force now, or is the statement itself. */
async function standingParts(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  profile: StoredKnowledgeRuleProfile,
  text: string,
  statementRuleId: string,
): Promise<KnowledgeRuleReplacedPart[]> {
  const states = new Map<string, KnowledgeRuleState | "absent">([[statementRuleId, "active"]]);
  for (const { by } of profile.replacedParts ?? [])
    if (!states.has(by))
      states.set(by, (await currentRuleProfile(storage, ledger, by))?.state ?? "absent");
  return currentReplacedParts(
    profile.replacedParts,
    text,
    (ruleId) => states.get(ruleId) ?? "absent",
  );
}

/**
 * The profile of each rule the statement replaces in part. A rule the store no longer holds in
 * force, or whose text changed since the check, is left as it is, and the statement's own profile
 * then says why it stays whole. A rule the statement ends by restating or merging it passes what it
 * replaced in other rules on to the statement, which says the same; without that, the sentences the
 * ended rule replaced would come back beside the statement that repeats it.
 */
export async function partlyReplacedRules(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  input: OwnerRuleReplacement,
  ended: { ruleIds: ReadonlySet<string>; mergedRuleIds: readonly string[] },
): Promise<{
  changes: PendingRuleChange[];
  /** The checked rules this version replaced in part. */
  partlyReplacedRuleIds: string[];
  /** Those, and the ones an ended rule passed on: what the statement's own profile lists. */
  partlyReplaces: string[];
}> {
  const checked = new Map((input.checkedReplacedParts ?? []).map((entry) => [entry.ruleId, entry]));
  const repeated = new Set([
    ...ended.mergedRuleIds,
    ...(input.restates === undefined ? [] : [input.restates]),
  ]);
  // Each repeated rule names the rules it replaced in part, so no other rule is read.
  const looked = new Set(checked.keys());
  for (const ruleId of repeated)
    for (const older of (await currentRuleProfile(storage, ledger, ruleId))?.partlyReplaces ?? [])
      looked.add(older);
  const changes: PendingRuleChange[] = [];
  const partlyReplacedRuleIds: string[] = [];
  const partlyReplaces: string[] = [];
  for (const ruleId of [...looked].sort()) {
    if (ruleId === input.ruleId || ended.ruleIds.has(ruleId)) continue;
    const contentHash = ledger.items.get(ruleId)?.contentHash;
    const profile = await currentRuleProfile(storage, ledger, ruleId);
    if (contentHash === undefined || profile === null || !knowledgeRuleInForce(profile.state))
      continue;
    const judged = checked.get(ruleId);
    const stands = judged?.olderContentHash === contentHash ? judged : undefined;
    const passed = (profile.replacedParts ?? []).find((part) => repeated.has(part.by));
    // The check of this very pair says more than what the ended rule had replaced.
    const source = stands ?? passed;
    if (source === undefined) continue;
    const parts = await standingParts(
      storage,
      ledger,
      {
        ...profile,
        replacedParts: withReplacedPart(
          (profile.replacedParts ?? []).filter((part) => !repeated.has(part.by)),
          { by: input.ruleId, sentences: [...source.sentences], checkRef: source.checkRef },
        ),
      },
      new TextDecoder().decode(await readKnowledgeContent(storage, contentHash)),
      input.ruleId,
    );
    changes.push(ruleProfileChange(withReplacedParts(profile, parts)));
    if (!parts.some((part) => part.by === input.ruleId)) continue;
    partlyReplaces.push(ruleId);
    if (stands !== undefined) partlyReplacedRuleIds.push(ruleId);
  }
  return { changes, partlyReplacedRuleIds, partlyReplaces };
}
