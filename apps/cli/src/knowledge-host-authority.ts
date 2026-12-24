// Who holds a repository's knowledge on this host (pli_0cde14f6). The store's own record decides,
// as delivery does: a checkout behind its base may still carry a policy from before the move, and
// it read its old rule files while the store held the current rules. Only a host that never created
// the project's store falls back to the policy, and that store is never created by asking.
import { access } from "node:fs/promises";
import { join } from "node:path";

import { loadProjectManifest } from "@lervo/project";
import { knowledgeStoreDirectory, openReadOnlyKnowledgeStoreStorage } from "@lervo/project-storage";
import { knowledgeAuthority, loadRepositoryKnowledgeAuthority } from "@lervo/repository-knowledge";
import { readKnowledgeStore } from "@lervo/repository-knowledge-runtime";

export interface HostKnowledgeAuthority {
  authority: "repository" | "store";
  /** Whether this host has the project's store; without one, the policy named the authority. */
  storeCreated: boolean;
}

/** The project's ID when this host has created its store, or null. */
async function createdStoreProject(root: string): Promise<string | null> {
  // Without a project there is no store to find.
  const projectId = await loadProjectManifest(root).then(
    (manifest) => manifest.projectId,
    () => null,
  );
  if (projectId === null) return null;
  return access(join(knowledgeStoreDirectory(projectId), "events.sqlite")).then(
    () => projectId,
    () => null,
  );
}

async function readLedger<T>(
  root: string,
  read: (ledger: ReturnType<typeof readKnowledgeStore>) => T,
): Promise<T> {
  const storage = await openReadOnlyKnowledgeStoreStorage(root);
  try {
    return read(readKnowledgeStore(storage));
  } finally {
    await storage.close();
  }
}

const storeLedgerAuthority = (root: string, projectId: string) =>
  readLedger(root, (ledger) => knowledgeAuthority(ledger, projectId));

/** Reads the authority; it throws when neither the store nor the policy can be read. */
export async function hostKnowledgeAuthority(root: string): Promise<HostKnowledgeAuthority> {
  const projectId = await createdStoreProject(root);
  // Without a store the policy alone names the authority.
  if (projectId === null)
    return { authority: await loadRepositoryKnowledgeAuthority(root), storeCreated: false };
  return { authority: await storeLedgerAuthority(root, projectId), storeCreated: true };
}

/**
 * The authority the store's own ledger records, never the policy's: what a writer of the store's
 * rules acts on, such as ADR-0744's resident cycle. A host with no store has recorded no move, so
 * it reads `repository`. It throws when the store is there and cannot be read.
 */
export async function storeRecordedAuthority(root: string): Promise<"repository" | "store"> {
  const projectId = await createdStoreProject(root);
  return projectId === null ? "repository" : storeLedgerAuthority(root, projectId);
}

/**
 * Whether this host's store ever recorded a move of the project's knowledge. One that did and has
 * `repository` authority was restored; one that did not is empty.
 */
export async function storeRecordsMove(root: string): Promise<boolean> {
  const projectId = await createdStoreProject(root);
  if (projectId === null) return false;
  return readLedger(root, (ledger) =>
    [...ledger.migrations.values()].some((record) => record.repositoryId === projectId),
  );
}
