import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

/**
 * ADR-0669: a Node configuration moves to another checkout when its top-level `repositoryRoot`
 * is the only difference. The CLI proves the project identity before it prepares the candidate;
 * this check keeps the guarded transition from accepting any other change with it.
 */
export function repositoryRootMove(before, after) {
  if (
    before === null ||
    after === null ||
    typeof before !== "object" ||
    typeof after !== "object" ||
    typeof before.repositoryRoot !== "string" ||
    typeof after.repositoryRoot !== "string" ||
    before.repositoryRoot === after.repositoryRoot
  )
    return null;
  if (!isDeepStrictEqual({ ...before, repositoryRoot: after.repositoryRoot }, after)) return null;
  return { from: before.repositoryRoot, to: after.repositoryRoot };
}

/** The new root is an absolute, canonical directory this user owns. */
export async function assertOwnedRepositoryRoot(root) {
  if (
    typeof root !== "string" ||
    !isAbsolute(root) ||
    root.includes("\0") ||
    resolve(root) !== root
  )
    throw new Error("The moved repository root is not a canonical absolute path.");
  const info = await lstat(root);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    info.uid !== process.getuid() ||
    (await realpath(root)) !== root
  )
    throw new Error("The moved repository root is not a real directory this user owns.");
}
