import { constants } from "node:fs";
import { open } from "node:fs/promises";

import { sha256 } from "./integrity.js";
import { RepositoryKnowledgeError } from "./types.js";

/**
 * The largest structural concept file the registry holds. A concept lists every source unit of
 * its document, so an index that names every page grows with the repository: the concept of
 * `docs/knowledge/index.md` passed 256 KiB on 2026-12-04, when a stricter sidecar bound here kept
 * `lervo upgrade` from planning its knowledge stage. Every reader of the registry uses this one.
 */
export const KNOWLEDGE_CONCEPT_MAXIMUM_BYTES = 1024 * 1024;

/**
 * One concept registry file's bytes, read as a regular file that does not change while it is read.
 * Anything else is a reconciliation conflict, never a guessed read.
 */
export async function readConceptRegistryFile(path: string): Promise<Buffer> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const before = await handle.stat();
    if (!before.isFile() || before.size > KNOWLEDGE_CONCEPT_MAXIMUM_BYTES)
      throw new Error("unsafe registry file");
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      bytes.byteLength !== before.size
    )
      throw new Error("registry file changed");
    return bytes;
  } catch (error) {
    throw conceptRegistryConflict(error);
  } finally {
    await handle?.close();
  }
}

export function conceptRegistryConflict(cause: unknown): RepositoryKnowledgeError {
  return new RepositoryKnowledgeError(
    "knowledge_reconciliation_conflict",
    "The knowledge registry cannot be read safely.",
    undefined,
    { cause },
  );
}

/** The digest of one concept registry file. */
export async function conceptRegistryFileHash(path: string): Promise<string> {
  return sha256(await readConceptRegistryFile(path));
}
