// The Lervo setup of a checkout whose owner has not committed it (ADR-0987): the `.lervo` files that
// stay in a repository, as the working tree holds them. A knowledge store view reads them beside the
// committed documents, so upkeep does not wait for a commit nobody asked the owner to make, and a
// proposal for one of them is judged against the same bytes. It reads the checkout and writes
// nothing.
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";

import { isLervoCheckoutLocal, lervoRelativePaths } from "@lervo/project";
import {
  instructionBridgeEntrypoints,
  isInstructionBridgeRecordPath,
  knowledgeStoreMigrationDecision,
  rebindInstructionBridgeRecord,
  sha256,
} from "@lervo/repository-knowledge";

import { holdsKnowledgeSetup } from "./document-proposal-base.js";
import { KNOWLEDGE_POLICY_PATH } from "./knowledge-store-view-base.js";
import { committedFiles, committedPaths, viewGit } from "./knowledge-store-view-git.js";

/**
 * Whether `path` can be a file of the setup. One checkout's own events and state, the view included,
 * never are, also where no `.gitignore` names them, and knowledge that moved is the store's.
 */
export function isKnowledgeSetupPath(path: string): boolean {
  return !isLervoCheckoutLocal(path) && knowledgeStoreMigrationDecision(path)?.decision === "stays";
}

/** The bytes of the regular file at `path`; null for a link, a folder, or a path that is gone. */
async function fileBytes(root: string, path: string): Promise<Uint8Array | null> {
  const target = join(root, path);
  try {
    return (await lstat(target)).isFile() ? await readFile(target) : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Whether a bridge record binds exactly the entrypoint bytes `head` holds. One bound to an
 * uncommitted entrypoint would start stale in the view, and every effect verified there would be
 * refused (ADR-0912).
 */
async function bindsCommittedEntrypoints(
  checkoutRoot: string,
  head: string,
  record: Uint8Array,
): Promise<boolean> {
  const entrypoints = instructionBridgeEntrypoints(record);
  const committed = await committedFiles(checkoutRoot, head, entrypoints);
  const contentHash = (path: string) => {
    const bytes = committed.get(path);
    return bytes === undefined ? null : sha256(bytes);
  };
  return (
    entrypoints.length > 0 &&
    entrypoints.every((path) => committed.has(path)) &&
    rebindInstructionBridgeRecord(record, contentHash) === null
  );
}

/** `setup` as a view can start from it: without a bridge record `head`'s entrypoints do not match. */
export async function setupBoundToCommit(
  checkoutRoot: string,
  head: string,
  setup: ReadonlyMap<string, Uint8Array>,
): Promise<Map<string, Uint8Array>> {
  const bound = new Map(setup);
  for (const [path, bytes] of setup)
    if (
      isInstructionBridgeRecordPath(path) &&
      !(await bindsCommittedEntrypoints(checkoutRoot, head, bytes))
    )
      bound.delete(path);
  return bound;
}

/**
 * The setup files of `checkoutRoot` that `head` lacks, by path, or null when the working tree holds
 * no policy, when `head` holds one, or when the checked-out commit does: then the setup is committed
 * on a branch the view may not start from, and only a merge brings it (ADR-0942). Ignored files are
 * not setup.
 */
export async function uncommittedKnowledgeSetup(
  checkoutRoot: string,
  head: string,
): Promise<Map<string, Uint8Array> | null> {
  for (const commit of [head, "HEAD"])
    if (await holdsKnowledgeSetup(checkoutRoot, commit)) return null;
  const listed = await viewGit(
    checkoutRoot,
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", lervoRelativePaths.root],
    "setup",
  );
  const committed = new Set(
    await committedPaths(checkoutRoot, head, [`${lervoRelativePaths.root}/`]),
  );
  const setup = new Map<string, Uint8Array>();
  for (const path of new Set(listed.toString("utf8").split("\0"))) {
    if (!isKnowledgeSetupPath(path) || committed.has(path)) continue;
    const bytes = await fileBytes(checkoutRoot, path);
    if (bytes !== null) setup.set(path, bytes);
  }
  return setup.has(KNOWLEDGE_POLICY_PATH) ? setup : null;
}
