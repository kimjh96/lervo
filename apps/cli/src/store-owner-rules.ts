// The owner rules reports and hints count (pli_6b330fb9, pli_9868ccba, pli_b73d6776). Under store
// authority the rule folder is gone and the Lervo store holds the rules, so a report that read the
// folder said "complete, 0 rules" while delivery gave every rule. These read them as delivery does.
import { openReadOnlyKnowledgeStoreStorage } from "@lervo/project-storage";
import type { StoreOwnerRule, StoreOwnerRules } from "@lervo/repository-context";
import { storeOwnerRulePath } from "@lervo/context";
import {
  loadRepositoryKnowledgeAuthority,
  type GeneratedDurableInstruction,
  type KnowledgeRuleProfile,
} from "@lervo/repository-knowledge";
import { readDeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";

/** The store could not say which rules apply; a report shows it as unavailable, never as none. */
export class StoreOwnerRulesUnavailable extends Error {
  constructor(readonly reason: "store_unreadable" | "store_empty" | "rule_unreadable") {
    super(`The Lervo store's owner rules could not be read (${reason}).`);
    this.name = "StoreOwnerRulesUnavailable";
  }
}

/** Whether the repository's policy hands its knowledge to the store; the folder holds none then. */
export async function ruleFolderRetired(repositoryRoot: string): Promise<boolean> {
  return (await loadRepositoryKnowledgeAuthority(repositoryRoot).catch(() => null)) === "store";
}

/**
 * The active rules the store delivers, or null while the repository holds them. The policy is read
 * first, so a repository that keeps its rules never opens a store.
 */
async function activeStoreRules(
  repositoryRoot: string,
  executionRoot: string,
): Promise<KnowledgeRuleProfile[] | null> {
  if (!(await ruleFolderRetired(repositoryRoot))) return null;
  const storage = await openReadOnlyKnowledgeStoreStorage(repositoryRoot).catch(() => {
    throw new StoreOwnerRulesUnavailable("store_unreadable");
  });
  try {
    const deliverable = await readDeliverableKnowledgeRules(storage, executionRoot).catch(() => {
      throw new StoreOwnerRulesUnavailable("store_unreadable");
    });
    if (deliverable.authority === "repository") return null;
    if (deliverable.emptyHost) throw new StoreOwnerRulesUnavailable("store_empty");
    if (deliverable.unreadable.length > 0) throw new StoreOwnerRulesUnavailable("rule_unreadable");
    return deliverable.rules.filter((rule) => rule.state === "active");
  } finally {
    await storage.close();
  }
}

/** The store's rules for applied-instruction reports, as `prepareAppliedInstructionContext` takes. */
export function storeOwnerRules(
  repositoryRoot: string,
  executionRoot: string = repositoryRoot,
): StoreOwnerRules {
  return async (): Promise<StoreOwnerRule[] | null> =>
    (await activeStoreRules(repositoryRoot, executionRoot))?.map((rule) => ({
      ruleId: rule.ruleId,
      bytes: new TextEncoder().encode(rule.text),
    })) ?? null;
}

/** The most applied rules a list names, as the rule folder's list names. */
const MAXIMUM_LISTED = 16;

/** The store's applied rules by title, or null while the repository holds them. */
export async function storeAppliedRules(
  repositoryRoot: string,
): Promise<{ rules: GeneratedDurableInstruction[]; totalCount: number } | null> {
  const rules = await activeStoreRules(repositoryRoot, repositoryRoot);
  if (rules === null) return null;
  return {
    rules: rules.slice(0, MAXIMUM_LISTED).map((rule) => ({
      ruleId: rule.ruleId,
      path: storeOwnerRulePath(rule.ruleId),
      title: rule.title,
    })),
    totalCount: rules.length,
  };
}
