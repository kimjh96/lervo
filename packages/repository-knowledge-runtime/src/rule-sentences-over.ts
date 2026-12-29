// Later words win by when the owner said them (ADR-0938), also for a part of a rule: words that
// state a rule again bring its sentences back only when they were said after everything that took
// those sentences out of force (ADR-1063). A turn can wait in the queue while the owner says a newer
// rule, so the words read last are not always the words said last.
import type { DurableInstructionPlan } from "@lervo/repository-knowledge";

import { newestSaidAt, readRuleSource } from "./instruction-capture-rule-source.js";
import {
  generatedRuleIdOf,
  type PlannedWords,
  type StoreInstructionPlanning,
} from "./instruction-store-planning.js";

/** In a plan's reasons: sentences of the rule ended or were replaced after the words were said. */
export const SENTENCES_OVER_SINCE = "sentences_over_since";

/**
 * Whether a sentence of the rule at `path` ended or was replaced after `saidAt`, so words of that
 * time leave the rule as it is. A later rule counts from its owner's words; without them on this
 * Mac, and for a sentence that ended, the time the store recorded it counts. What has no known time
 * is not known to be older than the words, so the sentences stay over.
 */
export async function sentencesOverSince(
  root: string,
  store: Pick<StoreInstructionPlanning, "partsOverBy"> | null,
  path: string | null,
  saidAt: string | null,
): Promise<boolean> {
  if (store === null || path === null) return false;
  for (const { by, recordedAt } of store.partsOverBy(path)) {
    const laterId = by === null ? undefined : generatedRuleIdOf(by);
    const source = laterId === undefined ? null : await readRuleSource(root, laterId);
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
