// Later words win by when the owner said them (ADR-0938), also for a rule that is over, as a whole
// or in part: words that state it again bring it back only when they were said after everything that
// took it out of force (ADR-1063). A turn can wait in the queue while the owner says a newer rule or
// a rule's work is done, so the words read last are not always the words said last.
import { messageText } from "@lervo/message-catalog";
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeRuleProfileItemId,
  type DurableInstructionPlan,
  type KnowledgeStoreLedger,
  type StoredKnowledgeRuleProfile,
} from "@lervo/repository-knowledge";

import { newestSaidAt, readRuleSource, rulesSaidLater } from "./instruction-capture-rule-source.js";
import {
  generatedRuleIdOf,
  type PlannedWords,
  type StoreInstructionPlanning,
} from "./instruction-store-planning.js";
import { changeKnowledgeRule, readKnowledgeRuleProfile } from "./knowledge-rule-changes.js";
import { knowledgeRulePartsNow } from "./knowledge-rule-holds-now.js";
import { readRuleProfileVersion } from "./knowledge-rule-profile-versions.js";
import { readKnowledgeContent, readKnowledgeStore } from "./knowledge-store.js";
import { withKnowledgeStoreAt } from "./knowledge-write-route.js";

/** In a plan's reasons: sentences of the rule ended or were replaced after the words were said. */
export const SENTENCES_OVER_SINCE = "sentences_over_since";

/**
 * In a plan's reasons, and why a waiting candidate stops: the rule ended as a whole after the words
 * were said, or the words are those of another rule, so it stays out of force.
 */
export const RESTATES_INACTIVE_RULE = "restates_inactive_rule";

/** A rule, or one part of it, that is over. */
export interface RulePartOver {
  /** The later rule that took its place; null for one that ended, or whose version does not read. */
  by: string | null;
  /** When the store recorded it; null when a version that would tell cannot be read. */
  recordedAt: string | null;
  /** The rules a version that does not read may have named, when `by` is not known for that. */
  byOneOf?: readonly string[];
}

/**
 * The parts of one rule that are over, each with the time of the first version since which the
 * rule's profile has held it. It reads that rule's profile versions back to the oldest of those, so
 * it is asked only when the owner states such a rule again, never while every rule is planned.
 */
export async function rulePartsOver(
  storage: KnowledgeStoreStorage,
  ruleId: string,
): Promise<RulePartOver[]> {
  const ledger = readKnowledgeStore(storage);
  const rule = ledger.items.get(ruleId);
  const profile = await readKnowledgeRuleProfile(storage, ledger, ruleId);
  if (rule === undefined || profile === null) return [];
  const text = new TextDecoder().decode(await readKnowledgeContent(storage, rule.contentHash));
  const now = await knowledgeRulePartsNow(storage, ledger, profile, text);
  const keyOf = ({ by, checkRef }: { by?: string; checkRef: string }) =>
    `${by ?? "ended"} ${checkRef}`;
  const parts: { by?: string; checkRef: string }[] = [...now.replacedParts, ...now.endedParts];
  const since = new Map<string, number | null>();
  let walking = new Set(parts.map(keyOf));
  for (const { version, contentHash } of (
    ledger.history.get(knowledgeRuleProfileItemId(ruleId)) ?? []
  ).toReversed()) {
    if (contentHash === null || walking.size === 0) break;
    const then = await readProfileVersion(storage, ruleId, version, contentHash);
    if (then === null) {
      for (const key of walking) since.set(key, null);
      break;
    }
    const held = new Set([...(then.replacedParts ?? []), ...(then.endedParts ?? [])].map(keyOf));
    walking = new Set([...walking].filter((key) => held.has(key)));
    for (const key of walking) since.set(key, version);
  }
  const publishedAt = (version: number | null | undefined) =>
    ledger.versions.find((entry) => entry.version === version)?.publishedAt ?? null;
  return parts.map((part) => ({
    by: part.by ?? null,
    recordedAt: publishedAt(since.get(keyOf(part))),
  }));
}

/**
 * Everything that ended a rule since it was last in force, newest first; none for a rule that has
 * not ended. A rule can be replaced and then retired, and words bring it back only when they are
 * later than both. A dormant rule has not ended: it rests because nothing used it, and the owner's
 * words bring it back whenever they were said. A profile version that does not read tells neither
 * when nor by what, so the rule counts as over since its newest version, and by any rule the store
 * held by then: a rule stored since cannot be the one it named.
 */
export async function ruleEndings(
  storage: KnowledgeStoreStorage,
  ruleId: string,
): Promise<RulePartOver[]> {
  const ledger = readKnowledgeStore(storage);
  const history = (ledger.history.get(knowledgeRuleProfileItemId(ruleId)) ?? []).toReversed();
  const recordedAt = (version: number | undefined) =>
    ledger.versions.find((entry) => entry.version === version)?.publishedAt ?? null;
  const endings: (RulePartOver & { state: string })[] = [];
  for (const { version, contentHash } of history) {
    if (contentHash === null) break;
    const profile = await readProfileVersion(storage, ruleId, version, contentHash);
    if (profile === null) {
      const newest = history[0]!.version;
      const byOneOf = rulesHeldBy(ledger, newest).filter((other) => other !== ruleId);
      return [{ by: null, recordedAt: recordedAt(newest), byOneOf }];
    }
    const { state, supersededBy: by } = profile;
    if (state === "active" || state === "dormant") break;
    const later = endings.at(-1);
    // Later versions that change something else keep the ending they found, with its first time.
    if (later?.state === state && later.by === by) later.recordedAt = recordedAt(version);
    else endings.push({ state, by, recordedAt: recordedAt(version) });
  }
  return endings.map(({ by, recordedAt: at }) => ({ by, recordedAt: at }));
}

/** The owner rules the store first held in `version` or before. */
function rulesHeldBy(ledger: KnowledgeStoreLedger, version: number): string[] {
  return [...ledger.items]
    .filter(([, { kind }]) => kind === "owner_rule")
    .map(([itemId]) => itemId)
    .filter((itemId) => (ledger.history.get(itemId)?.[0]?.version ?? 0) <= version);
}

/** The rule's profile as one version of the store holds it; null, with a warning, when unread. */
async function readProfileVersion(
  storage: KnowledgeStoreStorage,
  ruleId: string,
  version: number,
  contentHash: string,
): Promise<StoredKnowledgeRuleProfile | null> {
  const read = await readRuleProfileVersion(storage, contentHash);
  if (read.profile === null)
    process.emitWarning(
      messageText("ownerRule.profileVersionUnread", { version, ruleId, why: read.why }),
      { type: "LervoKnowledgeWarning", code: "knowledge_rule_profile_unread" },
    );
  return read.profile;
}

/**
 * Whether one of these was over only after `saidAt`. A later rule counts from its owner's words;
 * without them on this Mac, and for what ended, the time the store recorded it counts. What has no
 * known time is not known to be older than the words, so it stays over. Where a version does not
 * read, each rule it may have named counts as the one that took this rule's place.
 */
async function overSince(
  root: string,
  over: readonly RulePartOver[],
  saidAt: string | null,
): Promise<boolean> {
  for (const { by, recordedAt, byOneOf } of over) {
    const source = by === null ? null : await readRuleSource(root, by);
    const overAt = newestSaidAt(source?.messages ?? []) ?? recordedAt;
    if (overAt === null || saidAt === null || saidAt <= overAt) return true;
    if ((await rulesSaidLater(root, byOneOf ?? [], saidAt)).length > 0) return true;
  }
  return false;
}

/**
 * Whether the rule at `path` ended after words of `saidAt`, so they do not bring it back.
 * False for a rule in force and for one the store never held.
 */
export async function ruleOverSince(
  root: string,
  store: Pick<StoreInstructionPlanning, "readTargetState"> | null,
  path: string,
  saidAt: string | null,
): Promise<boolean> {
  const ruleId = generatedRuleIdOf(path);
  if (ruleId === undefined || ((await store?.readTargetState(path)) ?? null) === null) return false;
  const endings = await withKnowledgeStoreAt(root, (storage) => ruleEndings(storage, ruleId));
  return overSince(root, endings, saidAt);
}

/**
 * Whether a sentence of the rule at `path` ended or was replaced after `saidAt`, so words of that
 * time bring none of its sentences back. A dormant rule keeps the sentences it had given up.
 */
export async function sentencesOverSince(
  root: string,
  store: Pick<StoreInstructionPlanning, "partsNote"> | null,
  path: string | null,
  saidAt: string | null,
): Promise<boolean> {
  const ruleId = path === null ? undefined : generatedRuleIdOf(path);
  if (path === null || ruleId === undefined || (store?.partsNote(path) ?? "") === "") return false;
  const parts = await withKnowledgeStoreAt(root, (storage) => rulePartsOver(storage, ruleId));
  return overSince(root, parts, saidAt);
}

/**
 * Puts a dormant rule in force for words older than what took some of its sentences: the words
 * state the rule, so it no longer rests, and those sentences stay over. Any other rule stays as it
 * is. The rule's text is not written, so no later rule is judged or ended by it.
 */
export async function wakeRuleAsItStands(root: string, ruleId: string, now: Date): Promise<void> {
  await withKnowledgeStoreAt(root, async (storage) => {
    const profile = await readKnowledgeRuleProfile(storage, readKnowledgeStore(storage), ruleId);
    if (profile?.state !== "dormant") return;
    await changeKnowledgeRule(storage, {
      ruleId,
      request: {
        kind: "state",
        toState: "active",
        reason: "stated",
        by: "owner",
        evidenceRefs: [],
      },
      now,
    });
  });
}

/**
 * Plans words the owner says now. Where the rule they state ended since, or a sentence of it did,
 * the plan's reasons say so: `RESTATES_INACTIVE_RULE` on a plan the caller must not store, and
 * `SENTENCES_OVER_SINCE` on one for the rule as it stands.
 */
export async function planWordsSaidNow(input: {
  repositoryRoot: string;
  store: StoreInstructionPlanning | null;
  saidAt: () => Promise<string | null>;
  plan: (words: PlannedWords) => Promise<DurableInstructionPlan>;
}): Promise<DurableInstructionPlan> {
  const { repositoryRoot, store, saidAt, plan } = input;
  const whole = await plan("said_now");
  const path = whole.targetPath;
  if (path === null) return whole;
  if (await ruleOverSince(repositoryRoot, store, path, await saidAt()))
    return { ...whole, reasonIds: [...whole.reasonIds, RESTATES_INACTIVE_RULE] };
  if (!(await sentencesOverSince(repositoryRoot, store, path, await saidAt()))) return whole;
  const asItStands = await plan("said_before");
  return { ...asItStands, reasonIds: [...asItStands.reasonIds, SENTENCES_OVER_SINCE] };
}
