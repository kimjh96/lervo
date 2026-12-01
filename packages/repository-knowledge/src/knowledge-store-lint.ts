// What `lervo knowledge lint` checks in store mode without a store (migration.md "Repository
// checks"): once the policy says `knowledge.authority: store`, no moved item may reappear in the
// repository, and the Prettier frozen list must exist and name only paths that exist.
import { lstat, readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { knowledgeFrozenListPaths } from "./knowledge-store-migration-cleanup.js";
import { KNOWLEDGE_MOVED_ROOTS } from "./knowledge-store-migration-inventory.js";
import type { KnowledgeLintIssue, RepositoryKnowledgePolicy } from "./types.js";

const PRETTIER_IGNORE = ".prettierignore";

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

async function filesUnder(root: string, path: string): Promise<string[]> {
  const absolute = resolve(root, path);
  if (!path.endsWith("/")) return (await exists(absolute)) ? [path] : [];
  const entries = await readdir(absolute, { recursive: true, withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    },
  );
  return entries
    .filter((entry) => !entry.isDirectory())
    .map(
      (entry) =>
        `${entry.parentPath
          .slice(root.length + 1)
          .split("\\")
          .join("/")}/${entry.name}`,
    )
    .sort();
}

/** Store-mode findings; none while the repository policy keeps its knowledge in the repository. */
export async function lintKnowledgeStoreMode(
  repositoryRoot: string,
  policy: Pick<RepositoryKnowledgePolicy, "knowledge">,
): Promise<KnowledgeLintIssue[]> {
  if (policy.knowledge?.authority !== "store") return [];
  const root = resolve(repositoryRoot);
  const issues: KnowledgeLintIssue[] = [];
  for (const movedRoot of KNOWLEDGE_MOVED_ROOTS)
    for (const path of await filesUnder(root, movedRoot))
      issues.push({
        code: "knowledge_moved_item_reappeared",
        severity: "error",
        path,
        message:
          "This repository's Lervo knowledge is in the Lervo store; a file under a moved root is read by no one. Remove it, or state the rule to Lervo so it is stored.",
      });
  const ignore = await readFile(resolve(root, PRETTIER_IGNORE), "utf8").catch(() => "");
  const frozen = knowledgeFrozenListPaths(ignore);
  if (frozen === null)
    issues.push({
      code: "knowledge_frozen_list_missing",
      severity: "error",
      path: PRETTIER_IGNORE,
      message:
        "Store mode keeps the paths Prettier skipped before the move in a Lervo-managed block; it is missing.",
    });
  else
    for (const path of frozen)
      if (!(await exists(resolve(root, path))))
        issues.push({
          code: "knowledge_frozen_list_stale",
          severity: "error",
          path: PRETTIER_IGNORE,
          target: path,
          message: `${path} is listed in the frozen list but no longer exists; delete its line.`,
        });
  return issues;
}
