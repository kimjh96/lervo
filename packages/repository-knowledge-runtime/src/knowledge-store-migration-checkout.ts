// What a checkout holds that a knowledge store move would leave behind (ADR-0935). Once the store
// has the authority, a rule file only the working tree or an unmerged branch holds stops applying,
// so the move waits until the base branch holds it.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

import {
  KNOWLEDGE_MOVED_ROOTS,
  knowledgeStoreMigrationDecision,
  sha256,
  type KnowledgeStoreMigrationBlocker,
  type KnowledgeStoreMigrationItem,
} from "@lervo/repository-knowledge";

import { repositoryCommittable } from "./checkout-base-branch.js";
import { KnowledgeStoreMigrationGitError } from "./knowledge-store-migration-git.js";

const execute = promisify(execFile);

async function paths(root: string, args: string[]): Promise<string[]> {
  try {
    const { stdout } = await execute("git", ["-C", root, ...args, "--", ...KNOWLEDGE_MOVED_ROOTS], {
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout.split("\0").filter((path) => path !== "");
  } catch (error) {
    throw new KnowledgeStoreMigrationGitError("checkout", { cause: error });
  }
}

/**
 * Knowledge files the checkout holds and Git does not track. Files Git ignores count too: delivery
 * reads them from the folder, and no base branch holds them.
 */
export async function untrackedKnowledgePaths(root: string): Promise<string[]> {
  return paths(root, ["ls-files", "-z", "--others"]);
}

/** Knowledge files some commit of the base branch deleted. */
export async function knowledgeDeletedOnBase(
  root: string,
  baseRevision: string,
): Promise<Set<string>> {
  // A repository without a commit is read as Git's empty tree, which has no history to ask.
  const base = await execute("git", ["-C", root, "cat-file", "-t", baseRevision]).catch(
    (error: unknown) => {
      throw new KnowledgeStoreMigrationGitError("checkout", { cause: error });
    },
  );
  if (base.stdout.trim() !== "commit") return new Set();
  const log = ["log", "--format=", "--name-only", "-z", "--no-renames", "--diff-filter=D"];
  return new Set(await paths(root, [...log, baseRevision]));
}

/** Knowledge files the working tree or the checked-out branch changed over the base. */
async function changedInCheckout(root: string, baseRevision: string): Promise<Set<string>> {
  const untracked = await untrackedKnowledgePaths(root);
  if (!(await repositoryCommittable(root)))
    return new Set([...untracked, ...(await paths(root, ["ls-files", "-z"]))]);
  const names = ["diff", "--name-only", "-z", "--no-renames"];
  return new Set([
    ...untracked,
    ...(await paths(root, [...names, "HEAD"])),
    ...(await paths(root, [...names, "--merge-base", baseRevision, "HEAD"])),
  ]);
}

/** One blocker for each file whose bytes in the checkout are not the ones the plan moves. */
export async function checkoutKnowledgeBlockers(
  root: string,
  baseRevision: string,
  items: readonly KnowledgeStoreMigrationItem[],
): Promise<KnowledgeStoreMigrationBlocker[]> {
  const planned = new Map(items.map((item) => [item.path, item.contentHash]));
  const blockers: KnowledgeStoreMigrationBlocker[] = [];
  for (const path of [...(await changedInCheckout(root, baseRevision))].sort()) {
    if (knowledgeStoreMigrationDecision(path)?.decision !== "moves") continue;
    const held = await readFile(join(root, path)).then(
      (bytes) => sha256(new Uint8Array(bytes)),
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      },
    );
    if (held !== planned.get(path))
      blockers.push({ code: "knowledge_store_migration_checkout_differs", path });
  }
  return blockers;
}
