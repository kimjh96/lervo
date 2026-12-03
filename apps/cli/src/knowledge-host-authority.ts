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

/** Reads the authority; it throws when neither the store nor the policy can be read. */
export async function hostKnowledgeAuthority(root: string): Promise<HostKnowledgeAuthority> {
  // Without a project there is no store to find; the policy alone names the authority.
  const projectId = await loadProjectManifest(root).then(
    (manifest) => manifest.projectId,
    () => null,
  );
  const storeCreated =
    projectId !== null &&
    (await access(join(knowledgeStoreDirectory(projectId), "events.sqlite")).then(
      () => true,
      () => false,
    ));
  if (!storeCreated)
    return { authority: await loadRepositoryKnowledgeAuthority(root), storeCreated };
  const storage = await openReadOnlyKnowledgeStoreStorage(root);
  try {
    return { authority: knowledgeAuthority(readKnowledgeStore(storage), projectId!), storeCreated };
  } finally {
    await storage.close();
  }
}
