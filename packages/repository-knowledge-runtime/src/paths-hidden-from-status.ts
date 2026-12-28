import { lstatSync } from "node:fs";

import { canonicalJson, sha256 } from "@lervo/repository-knowledge";

import { gitIndexPath } from "./repository-head-identity.js";

/** `ls-files -v` tags a `skip-worktree` path `S`, and an `assume-unchanged` path in lower case. */
const HIDDEN_FROM_STATUS = /^[Sa-z]/u;
const SKIPS_WORKING_TREE = /^[Ss]/u;

const LISTING = ["ls-files", "-v", "-z"] as const;
/**
 * In a sparse checkout Git drops the `skip-worktree` bit of a file that is there, in memory only.
 * With the setting off for one command, it names the bits as the index file holds them.
 */
const LISTING_AS_WRITTEN = ["-c", "core.sparseCheckout=false", ...LISTING] as const;

/**
 * The last listing of the index per repository root; the knowledge host runs one resident per
 * repository. The digest is null when the working tree decides which of its paths are hidden.
 */
const kept = new Map<string, { index: string; digest: string | null }>();

/**
 * Git writes a new index beside the old one and renames it into place, so every write gives the
 * path another file. Null when the index cannot be observed; its answer is then never kept.
 */
function indexIdentity(root: string): string | null {
  try {
    const stat = lstatSync(gitIndexPath(root), { bigint: true });
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
  } catch {
    return null;
  }
}

/** The digest of the hidden paths as the index holds them, listed again only after a write. */
async function hiddenByIndex(
  root: string,
  git: (args: readonly string[]) => Promise<string>,
): Promise<string | null> {
  // Observed before the listing: a write in between leaves an identity the next look replaces.
  const index = indexIdentity(root);
  const last = kept.get(root);
  if (index !== null && last?.index === index) return last.digest;
  const hidden = hiddenPaths(await git(LISTING_AS_WRITTEN));
  const digest = hidden.some((entry) => SKIPS_WORKING_TREE.test(entry)) ? null : digestOf(hidden);
  if (index === null) kept.delete(root);
  else kept.set(root, { index, digest });
  return digest;
}

const hiddenPaths = (listed: string) =>
  listed.split("\0").filter((entry) => HIDDEN_FROM_STATUS.test(entry));

const digestOf = (hidden: readonly string[]) => sha256(canonicalJson(hidden));

/**
 * ADR-1051: a digest of the paths Git was told not to compare with the working tree. A sparse
 * checkout removes and restores files through this bit alone, so neither `status` nor the head
 * shows it. While the index holds a `skip-worktree` path, putting its file back or removing it by
 * hand changes the answer without a write, so Git is asked on every look.
 */
export async function hiddenFromStatusDigest(
  root: string,
  git: (args: readonly string[]) => Promise<string>,
): Promise<string> {
  return (await hiddenByIndex(root, git)) ?? digestOf(hiddenPaths(await git(LISTING)));
}
