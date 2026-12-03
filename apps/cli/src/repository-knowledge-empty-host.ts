// Whether a registered repository's Lervo knowledge is missing on this host (ADR-0687, "A fresh
// host"), for `repository.list`, so the ADE can say so where the CLI and session start already do.
import { access } from "node:fs/promises";
import { join } from "node:path";

import { knowledgeStoreDirectory, openReadOnlyKnowledgeStoreStorage } from "@lervo/project-storage";
import { loadRepositoryKnowledgeAuthority } from "@lervo/repository-knowledge";
import { knowledgeStoreEmptyHost } from "@lervo/repository-knowledge-runtime";

/** The repository's file that names where its knowledge lives. */
const KNOWLEDGE_POLICY_PATH = ".lervo/knowledge/policy.yaml";
/** The store's event files; a migration or an import writes them. */
const STORE_EVENT_FILES = ["events.sqlite", "events.sqlite-wal"] as const;

/**
 * The files whose change can change the answer: the repository's policy and the project's store
 * events. The list-change watch reports a change to either as a `workspaces` change.
 */
export function knowledgeEmptyHostSources(
  projectId: string,
  repositoryRoot: string,
  home?: string,
): string[] {
  const store = knowledgeStoreDirectory(projectId, home);
  return [
    join(repositoryRoot, KNOWLEDGE_POLICY_PATH),
    ...STORE_EVENT_FILES.map((name) => join(store, name)),
  ];
}

/**
 * True when the repository's policy keeps its knowledge in the store and this host's store never
 * recorded a migration for it; null when that cannot be read, so the interface shows nothing
 * rather than a guess. A store that exists decides by its own record (pli_0cde14f6), reading the
 * policy only when it recorded no migration; a host whose store was never created reads the policy
 * alone, so listing never creates a store. A store that exists is opened read-only:
 * reading takes no write lock, and after the first open, which may create the `-wal` and `-shm`
 * files, it touches nothing a watch of the store follows.
 */
export async function repositoryKnowledgeEmptyHost(
  projectId: string,
  repositoryRoot: string,
  home?: string,
): Promise<boolean | null> {
  const store = knowledgeStoreDirectory(projectId, home);
  const created = await access(join(store, "events.sqlite")).then(
    () => true,
    () => false,
  );
  // Without a store only the policy can say the repository moved; with one, its own record says
  // so first, since a checkout behind its base may keep a policy from before the move.
  if (!created) {
    const authority = await loadRepositoryKnowledgeAuthority(repositoryRoot).catch(() => null);
    return authority === null ? null : authority === "store";
  }
  let storage;
  try {
    storage = await openReadOnlyKnowledgeStoreStorage(
      repositoryRoot,
      home === undefined ? {} : { home },
    );
  } catch {
    return null;
  }
  try {
    return await knowledgeStoreEmptyHost(storage, repositoryRoot);
  } catch {
    return null;
  } finally {
    await storage.close();
  }
}
