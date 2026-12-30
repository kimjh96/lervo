// The rules an owner statement replaces only in part (rule lifecycle, "The later statement"). The
// conflict check found sentences the statement leaves to follow, so the older rule keeps its state
// and its text, and its profile names the replaced sentences. The owner writer publishes these
// profiles in the version that carries the statement. A statement that ends a rule also ends what
// that rule had replaced in others, so each sentence that then holds again is named.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  currentReplacedParts,
  knowledgeRuleInForce,
  knowledgeRuleLinks,
  maximumKnowledgeRuleMergedFrom,
  replacingRuleStanding,
  returnedReplacedParts,
  withReplacedParts,
  withReplacedPartsBy,
  type KnowledgeReplacingRuleStanding,
  type KnowledgeRuleReplacedPart,
  type KnowledgeRuleReturnedPart,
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

/** The rules a statement ends in its version, and those of them it says again. */
export interface EndedOwnerRules {
  ruleIds: ReadonlySet<string>;
  mergedRuleIds: readonly string[];
  /**
   * Set when the store already holds this very text, so what an earlier version ended for it counts
   * too: the profile the statement's rule had, or null when that does not read.
   */
  statedAgain: false | { previous: StoredKnowledgeRuleProfile | null };
}

/**
 * How each rule named in a replaced part stands once the statement's version is published. `ended`
 * is a rule the statement ends, in this version or, when the same text is stated again, before. A
 * rule an earlier text of the statement ended is over: its sentences came back with that version.
 */
function standingAfter(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  statementRuleId: string,
  { ruleIds: endedNow, statedAgain }: EndedOwnerRules,
) {
  const states = new Map<string, KnowledgeReplacingRuleStanding | "ended">([
    [statementRuleId, "active"],
    ...[...endedNow].map((ruleId) => [ruleId, "ended"] as const),
  ]);
  return {
    async look(parts: readonly KnowledgeRuleReplacedPart[] | undefined): Promise<void> {
      for (const { by } of parts ?? []) {
        if (states.has(by)) continue;
        const state = await currentRuleProfile(storage, ledger, by).then(
          (later) =>
            statedAgain !== false && later?.supersededBy === statementRuleId
              ? ("ended" as const)
              : replacingRuleStanding(later),
          // That it ended would be a guess, so what it replaced stays replaced.
          () => "unknown" as const,
        );
        states.set(by, state);
      }
    },
    ended: (ruleId: string) => states.get(ruleId) === "ended",
    /** The state to keep a part by: one an ended rule left stays recorded, and holds no more. */
    recorded: (ruleId: string) => {
      const state = states.get(ruleId) ?? "absent";
      return state === "ended" ? "active" : state;
    },
  };
}

/**
 * The older rules the statement may give a sentence back to: the ones each rule it ends lists as
 * replaced in part. The same text stated again ends no rule, so what its own version recorded as
 * held again counts. A profile that cannot be read stops the write, since its links are not known.
 */
async function rulesLinkedToEnded(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  { ruleIds, statedAgain }: EndedOwnerRules,
): Promise<string[]> {
  const linked: string[] = [];
  for (const ruleId of ruleIds)
    linked.push(...((await currentRuleProfile(storage, ledger, ruleId))?.partlyReplaces ?? []));
  if (statedAgain !== false)
    linked.push(...(statedAgain.previous?.returnedParts ?? []).map((entry) => entry.ruleId));
  return linked;
}

/**
 * The profile of each rule the statement replaces in part. A rule the store no longer holds in
 * force, or whose text changed since the check, is left as it is, and the statement's own profile
 * then says why it stays whole. A rule the statement ends by restating or merging it passes what it
 * replaced in other rules on to the statement, which says the same. A rule it ends by contradicting
 * passes nothing on, so what that rule had replaced comes back, and `returnedParts` names it.
 */
export async function partlyReplacedRules(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  input: OwnerRuleReplacement,
  ended: EndedOwnerRules,
): Promise<{
  changes: PendingRuleChange[];
  /** The checked rules this version replaced in part. */
  partlyReplacedRuleIds: string[];
  /** Those, and the ones an ended rule passed on: what the statement's own profile lists. */
  partlyReplaces: string[];
  /** The sentences of older rules in force that hold again with this version. */
  returnedParts: KnowledgeRuleReturnedPart[];
}> {
  const checked = new Map((input.checkedReplacedParts ?? []).map((entry) => [entry.ruleId, entry]));
  const repeated = new Set([
    ...ended.mergedRuleIds,
    ...(input.restates === undefined ? [] : [input.restates]),
  ]);
  const standing = standingAfter(storage, ledger, input.ruleId, ended);
  const looked = new Set([
    ...checked.keys(),
    ...(await rulesLinkedToEnded(storage, ledger, ended)),
  ]);
  const changes: PendingRuleChange[] = [];
  const partlyReplacedRuleIds: string[] = [];
  const partlyReplaces: string[] = [];
  const returnedParts: KnowledgeRuleReturnedPart[] = [];
  for (const ruleId of [...looked].sort()) {
    if (ruleId === input.ruleId || ended.ruleIds.has(ruleId)) continue;
    const contentHash = ledger.items.get(ruleId)?.contentHash;
    const profile = await currentRuleProfile(storage, ledger, ruleId);
    if (contentHash === undefined || profile === null || !knowledgeRuleInForce(profile.state))
      continue;
    const text = new TextDecoder().decode(await readKnowledgeContent(storage, contentHash));
    const before = profile.replacedParts ?? [];
    await standing.look(before);
    const judged = checked.get(ruleId);
    const stands = judged?.olderContentHash === contentHash;
    const passed = before.some((part) => repeated.has(part.by));
    let parts = before;
    if (stands || passed) {
      // The check of this very pair says more than what the ended rules had replaced.
      const marked = stands
        ? withReplacedPartsBy(before, input.ruleId, [judged])
        : withReplacedPartsBy(
            before.filter((part) => !repeated.has(part.by)),
            input.ruleId,
            [
              ...before.filter((part) => part.by === input.ruleId),
              ...before.filter((part) => repeated.has(part.by)),
            ],
          );
      parts = currentReplacedParts(marked, text, standing.recorded);
      changes.push(ruleProfileChange(withReplacedParts(profile, parts)));
      if (parts.some((part) => part.by === input.ruleId)) {
        partlyReplaces.push(ruleId);
        if (stands) partlyReplacedRuleIds.push(ruleId);
      }
    }
    returnedParts.push(
      ...returnedReplacedParts(
        { ruleId, text, parts: before },
        standing.ended,
        currentReplacedParts(parts, text, (by) =>
          standing.ended(by) ? "superseded" : standing.recorded(by),
        ),
      ),
    );
  }
  return { changes, partlyReplacedRuleIds, partlyReplaces, returnedParts };
}

/**
 * The newer rule's profile with what it replaced in this version: each rule merged into it as a
 * source (rule lifecycle, "Merging"), each it replaced in part, and the sentences that hold again
 * because it ended the rule that had replaced them, after any its profile already names.
 */
export function withReplacedLinks(
  profile: StoredKnowledgeRuleProfile,
  replaced: {
    mergedRuleIds: readonly string[];
    partlyReplaces: readonly string[];
    returnedParts: readonly KnowledgeRuleReturnedPart[];
  },
): StoredKnowledgeRuleProfile {
  const {
    mergedFrom: listed,
    partlyReplaces: listedInPart,
    returnedParts: named,
    ...rest
  } = profile;
  const mergedFrom = knowledgeRuleLinks(listed, replaced.mergedRuleIds)?.slice(
    -maximumKnowledgeRuleMergedFrom,
  );
  // Every link stays, also to a rule this version ends: its marks come back when it is restored.
  const partlyReplaces = knowledgeRuleLinks(listedInPart, replaced.partlyReplaces);
  const returnedParts = [...(named ?? []), ...replaced.returnedParts];
  return {
    ...rest,
    ...(mergedFrom === undefined ? {} : { mergedFrom }),
    ...(partlyReplaces === undefined ? {} : { partlyReplaces }),
    ...(returnedParts.length === 0 ? {} : { returnedParts }),
  };
}
