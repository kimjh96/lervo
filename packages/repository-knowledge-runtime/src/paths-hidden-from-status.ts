import { lstatSync } from "node:fs";

import { canonicalJson, sha256 } from "@lervo/repository-knowledge";

import { gitIndexPath } from "./repository-head-identity.js";

/** `ls-files -v` tags a `skip-worktree` path `S`, and an `assume-unchanged` path in lower case. */
const HIDDEN_FROM_STATUS = /^[Sa-z]/u;

/** The last answer per repository root; the knowledge host runs one resident per repository. */
const kept = new Map<string, { index: string; digest: string }>();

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

/**
 * ADR-1051: a digest of the paths Git was told not to compare with the working tree. A sparse
 * checkout removes and restores files through this bit alone, so neither `status` nor the head
 * shows it. Only the index holds the bits, so `list` runs again only when the index was written.
 */
export async function hiddenFromStatusDigest(
  root: string,
  list: () => Promise<string>,
): Promise<string> {
  // Observed before the listing: a write in between leaves an identity the next look replaces.
  const index = indexIdentity(root);
  const last = kept.get(root);
  if (index !== null && last?.index === index) return last.digest;
  const listed = await list();
  const digest = sha256(
    canonicalJson(listed.split("\0").filter((entry) => HIDDEN_FROM_STATUS.test(entry))),
  );
  if (index === null) kept.delete(root);
  else kept.set(root, { index, digest });
  return digest;
}
