// The authority a repository's policy names, in a revision and in the checkout. A restore leaves none
// that still names the store (migration.md "Rollback"): a project Lervo started names it with no
// cleanup commit, so no revert takes it back (ADR-0935).
import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  policyTextKnowledgeAuthority,
  withoutPolicyStoreAuthority,
  type RepositoryKnowledgeAuthority,
} from "@lervo/repository-knowledge";

import { readBlobs, treeEntries } from "./knowledge-store-migration-git.js";

export const KNOWLEDGE_POLICY_PATH = ".lervo/knowledge/policy.yaml";

async function policyAt(root: string, revision: string) {
  const [entry] = await treeEntries(root, revision, [KNOWLEDGE_POLICY_PATH]);
  if (entry === undefined) return null;
  const text = (await readBlobs(root, [entry.blob])).get(entry.blob)!.toString("utf8");
  return { text, mode: entry.mode };
}

export async function policyAuthorityAt(
  root: string,
  revision: string,
): Promise<RepositoryKnowledgeAuthority> {
  const policy = await policyAt(root, revision);
  return policy === null ? "repository" : policyTextKnowledgeAuthority(policy.text);
}

/** The policy file `revision` needs to name the repository, or null when it does not name the store. */
export async function policyReturnedAt(
  root: string,
  revision: string,
): Promise<{ bytes: Uint8Array; mode: string } | null> {
  const policy = await policyAt(root, revision);
  if (policy === null) return null;
  const returned = withoutPolicyStoreAuthority(policy.text);
  return returned === policy.text
    ? null
    : { bytes: new TextEncoder().encode(returned), mode: policy.mode };
}

/**
 * Makes the checkout's policy name the repository where it names the store, changing only that
 * line. Returns whether it changed. The file is replaced whole, so an interruption leaves one of
 * the two texts.
 */
export async function returnCheckoutPolicy(root: string): Promise<boolean> {
  const path = await realpath(join(root, KNOWLEDGE_POLICY_PATH)).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    },
  );
  if (path === null) return false;
  const text = await readFile(path, "utf8");
  const returned = withoutPolicyStoreAuthority(text);
  if (returned === text) return false;
  // Local state is ignored by Git, so a temporary file an interruption leaves is never committed.
  const directory = join(root, ".lervo/state/knowledge");
  const temporary = join(directory, `restore-${randomUUID()}.tmp`);
  await mkdir(directory, { recursive: true });
  try {
    await writeFile(temporary, returned, { flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
  return true;
}
