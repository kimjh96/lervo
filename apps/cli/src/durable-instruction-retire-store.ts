// Retiring an owner rule the knowledge store holds (rule lifecycle, `retired`). Once the store
// holds the owner rules there is no rule file to delete: the rule's state becomes `retired`, its
// text stays in store history, and `lervo knowledge rules restore` brings it back.
import { access } from "node:fs/promises";
import { join } from "node:path";

import { loadProjectManifest } from "@lervo/project";
import {
  knowledgeStoreDirectory,
  openKnowledgeStoreStorage,
  type KnowledgeStoreStorage,
} from "@lervo/project-storage";
import { knowledgeAuthority } from "@lervo/repository-knowledge";
import {
  changeKnowledgeRule,
  readKnowledgeRule,
  readKnowledgeRuleProfile,
  readKnowledgeStore,
} from "@lervo/repository-knowledge-runtime";

async function storeCreated(evidenceRoot: string): Promise<boolean> {
  const { projectId } = await loadProjectManifest(evidenceRoot);
  return access(join(knowledgeStoreDirectory(projectId), "events.sqlite")).then(
    () => true,
    () => false,
  );
}

export interface RetiredStoredInstruction {
  schemaVersion: 1;
  status: "retired";
  ruleId: string;
  /** The store version the retirement wrote. */
  version: number;
}

/**
 * Opens the store when it holds the owner rules; null while the repository holds them, so the rule
 * file is retired as before.
 */
export async function storeHoldingRules(
  evidenceRoot: string,
  executionRoot: string,
  ruleId: string,
): Promise<{ storage: KnowledgeStoreStorage; text: string | null } | null> {
  // The store's own record decides, as delivery does: a checkout behind its base may still have a
  // policy from before the move. A store this host never created is not opened, so a repository
  // that keeps its rules never gets one.
  if (!(await storeCreated(evidenceRoot))) return null;
  const storage = await openKnowledgeStoreStorage(evidenceRoot);
  try {
    const ledger = readKnowledgeStore(storage);
    if (knowledgeAuthority(ledger, storage.manifest.projectId) !== "store") {
      await storage.close();
      return null;
    }
    const rule = await readKnowledgeRule(storage, executionRoot, ruleId);
    // Only a rule in force is retired; a retired or superseded one has nothing to take out.
    const profile = await readKnowledgeRuleProfile(storage, ledger, ruleId).catch(() => null);
    const inForce =
      profile !== null && profile.state !== "retired" && profile.state !== "superseded";
    return { storage, text: inForce ? (rule?.text ?? null) : null };
  } catch (error) {
    await storage.close();
    throw error;
  }
}

/** Retires a stored rule as the owner's decision, with the owner messages that say so. */
export async function retireStoredInstruction(
  storage: KnowledgeStoreStorage,
  ruleId: string,
  evidenceRefs: readonly string[],
): Promise<RetiredStoredInstruction> {
  const changed = await changeKnowledgeRule(storage, {
    ruleId,
    request: { kind: "state", toState: "retired", reason: "owner_said", by: "owner", evidenceRefs },
  });
  return { schemaVersion: 1, status: "retired", ruleId, version: changed.version };
}
