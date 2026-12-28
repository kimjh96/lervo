// The rules an owner statement replaces only in part (rule lifecycle, "The later statement"). The
// conflict check found sentences the statement leaves to follow, so the older rule keeps its state
// and its text, and its profile names the replaced sentences. The owner writer publishes these
// profiles in the version that carries the statement. A statement that ends a rule also ends what
// that rule had replaced in others, so each sentence that then holds again is named.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  currentReplacedParts,
  knowledgeRuleInForce,
  returnedReplacedParts,
  withReplacedParts,
  withReplacedPartsBy,
  type KnowledgeRuleReplacedPart,
  type KnowledgeRuleReturnedPart,
  type KnowledgeRuleState,
  type KnowledgeStoreLedger,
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
  /** The store already holds this very text, so what an earlier version ended for it counts too. */
  statedAgain: boolean;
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
  const states = new Map<string, KnowledgeRuleState | "absent" | "unknown" | "ended">([
    [statementRuleId, "active"],
    ...[...endedNow].map((ruleId) => [ruleId, "ended"] as const),
  ]);
  return {
    async look(parts: readonly KnowledgeRuleReplacedPart[] | undefined): Promise<void> {
      for (const { by } of parts ?? []) {
        if (states.has(by)) continue;
        const state = await currentRuleProfile(storage, ledger, by).then(
          (later) =>
            statedAgain && later?.supersededBy === statementRuleId
              ? ("ended" as const)
              : (later?.state ?? ("absent" as const)),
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
 * The rules whose profile names a part replaced by a rule the statement ends. An ended rule's own
 * list keeps only its newest links, so the marks themselves are looked for. A profile that cannot
 * be read belongs to a rule delivery leaves out too, so it brings no sentence back.
 */
async function rulesMarkedBy(
  storage: KnowledgeStoreStorage,
  ledger: KnowledgeStoreLedger,
  standing: ReturnType<typeof standingAfter>,
): Promise<string[]> {
  const marked: string[] = [];
  for (const item of ledger.items.values()) {
    if (item.kind !== "owner_rule") continue;
    const parts = await currentRuleProfile(storage, ledger, item.itemId).then(
      async (profile) => {
        await standing.look(profile?.replacedParts);
        return profile?.replacedParts;
      },
      () => undefined,
    );
    if (parts?.some((part) => standing.ended(part.by))) marked.push(item.itemId);
  }
  return marked;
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
  const looked = new Set([...checked.keys(), ...(await rulesMarkedBy(storage, ledger, standing))]);
  // A rule a repeated one names must be readable, or the parts it passes on would be lost.
  for (const ruleId of repeated)
    for (const older of (await currentRuleProfile(storage, ledger, ruleId))?.partlyReplaces ?? [])
      looked.add(older);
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
