// Later words win by when the owner said them (ADR-0938), also for a part of a rule: words that
// state a rule again bring its sentences back only when they were said after everything that took
// those sentences out of force (ADR-1063). A turn can wait in the queue while the owner says a newer
// rule, so the words read last are not always the words said last.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeRuleProfileItemId,
  parseKnowledgeRuleProfile,
  type DurableInstructionPlan,
} from "@lervo/repository-knowledge";

import { newestSaidAt, readRuleSource } from "./instruction-capture-rule-source.js";
import {
  generatedRuleIdOf,
  type PlannedWords,
  type StoreInstructionPlanning,
} from "./instruction-store-planning.js";
import { readKnowledgeRuleProfile } from "./knowledge-rule-changes.js";
import { knowledgeRulePartsNow } from "./knowledge-rule-holds-now.js";
import { readKnowledgeContent, readKnowledgeStore } from "./knowledge-store.js";
import { withKnowledgeStoreAt } from "./knowledge-write-route.js";

/** In a plan's reasons: sentences of the rule ended or were replaced after the words were said. */
export const SENTENCES_OVER_SINCE = "sentences_over_since";

/** One part of a rule that is over. */
export interface RulePartOver {
  /** The later rule that took its place; null for a part that ended. */
  by: string | null;
  /** When the store recorded it; null when a version that would tell cannot be read. */
  recordedAt: string | null;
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
    let held: Set<string>;
    try {
      const then = parseKnowledgeRuleProfile(await readKnowledgeContent(storage, contentHash));
      if (then === null) throw new TypeError("it is no rule profile");
      held = new Set([...(then.replacedParts ?? []), ...(then.endedParts ?? [])].map(keyOf));
    } catch (error) {
      warnProfileUnread(ruleId, version, error);
      for (const key of walking) since.set(key, null);
      break;
    }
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

function warnProfileUnread(ruleId: string, version: number, error: unknown): void {
  const why = error instanceof Error ? error.message : String(error);
  process.emitWarning(
    `Lervo could not read what version ${version} of the knowledge store held of ${ruleId} (${why}), so when its sentences ended or were replaced is unknown and they stay as they are.`,
    { type: "LervoKnowledgeWarning", code: "knowledge_rule_profile_unread" },
  );
}

/**
 * Whether a sentence of the rule at `path` ended or was replaced after `saidAt`, so words of that
 * time leave the rule as it is. A later rule counts from its owner's words; without them on this
 * Mac, and for a sentence that ended, the time the store recorded it counts. What has no known time
 * is not known to be older than the words, so the sentences stay over.
 */
export async function sentencesOverSince(
  root: string,
  store: Pick<StoreInstructionPlanning, "partsOver"> | null,
  path: string | null,
  saidAt: string | null,
): Promise<boolean> {
  const ruleId = path === null ? undefined : generatedRuleIdOf(path);
  if (path === null || ruleId === undefined || (store?.partsOver(path) ?? null) === null)
    return false;
  const parts = await withKnowledgeStoreAt(root, (storage) => rulePartsOver(storage, ruleId));
  for (const { by, recordedAt } of parts) {
    const source = by === null ? null : await readRuleSource(root, by);
    const overAt = newestSaidAt(source?.messages ?? []) ?? recordedAt;
    if (overAt === null || saidAt === null || saidAt <= overAt) return true;
  }
  return false;
}

/**
 * Plans words the owner says now. Where a sentence of the rule they state is over since, the rule
 * is planned as it stands, and the plan's reasons say why nothing of it comes back.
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
  if (path === null || (store?.partsOver(path) ?? null) === null) return whole;
  if (!(await sentencesOverSince(repositoryRoot, store, path, await saidAt()))) return whole;
  const asItStands = await plan("said_before");
  return { ...asItStands, reasonIds: [...asItStands.reasonIds, SENTENCES_OVER_SINCE] };
}
