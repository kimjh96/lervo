// What the base branch's Git says about the items a plan moves (migration.md "Phases", step 1): the
// commits of each file, and the documents that link to one.
import {
  knowledgeInboundLinks,
  type KnowledgeStoreMigrationItem,
  type KnowledgeStoreMigrationPlan,
} from "@lervo/repository-knowledge";

import type { KnowledgeStoreIdentityKey } from "./knowledge-store-identity.js";
import {
  GIT_SYMLINK_MODE,
  filesHistory,
  readBlobs,
  treeEntries,
} from "./knowledge-store-migration-git.js";

/**
 * Each moved file's commits on the revision it moves from, with the author as an HMAC only; none
 * for a record no commit holds.
 */
export async function planHistory(
  input: { repositoryRoot: string; identity: KnowledgeStoreIdentityKey },
  items: readonly KnowledgeStoreMigrationItem[],
  located: ReadonlyMap<string, { revision: string | null }>,
): Promise<KnowledgeStoreMigrationPlan["history"]> {
  const byRevision = new Map<string, string[]>();
  for (const item of items) {
    const { revision } = located.get(item.path)!;
    if (revision === null) continue;
    byRevision.set(revision, [...(byRevision.get(revision) ?? []), item.path]);
  }
  const histories = new Map<string, Awaited<ReturnType<typeof filesHistory>>>();
  for (const [revision, paths] of byRevision)
    histories.set(revision, await filesHistory(input.repositoryRoot, revision, paths));
  return items.map((item) => ({
    itemId: item.itemId,
    commits: (histories.get(located.get(item.path)!.revision ?? "")?.get(item.path) ?? []).map(
      (commit) => ({
        sha: commit.sha,
        committedAt: commit.committedAt,
        authorIdentityHash: input.identity.hash(commit.authorEmail),
        identityKeyId: input.identity.keyId,
      }),
    ),
  }));
}

/** Every Markdown document on the base branch that links to a planned item. */
export async function planInboundLinks(
  repositoryRoot: string,
  baseRevision: string,
  items: readonly KnowledgeStoreMigrationItem[],
): Promise<KnowledgeStoreMigrationPlan["inboundLinks"]> {
  const moved = new Map<string, string>();
  for (const item of items) {
    moved.set(item.path, item.itemId);
    for (const companion of item.companions) moved.set(companion, item.itemId);
  }
  const documents = (await treeEntries(repositoryRoot, baseRevision, ["."])).filter(
    (entry) =>
      entry.path.endsWith(".md") && entry.mode !== GIT_SYMLINK_MODE && !moved.has(entry.path),
  );
  const blobs = await readBlobs(
    repositoryRoot,
    documents.map((entry) => entry.blob),
  );
  return documents.flatMap((entry) =>
    knowledgeInboundLinks(
      entry.path,
      new TextDecoder("utf8").decode(blobs.get(entry.blob) ?? Buffer.alloc(0)),
      (path) => moved.has(path),
    ).map((link) => ({ document: entry.path, ...link, itemId: moved.get(link.targetPath)! })),
  );
}
