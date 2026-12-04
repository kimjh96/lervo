import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename } from "node:path";

import { parse } from "yaml";

import { sha256 } from "./integrity.js";
import { RepositoryKnowledgeError } from "./types.js";

/**
 * The largest structural concept file the registry holds. A concept lists every source unit of
 * its document, so an index that names every page grows with the repository: the concept of
 * `docs/knowledge/index.md` passed 256 KiB on 2026-12-04, when a stricter sidecar bound here kept
 * `lervo upgrade` from planning its knowledge stage. Every reader of the registry uses this one.
 */
export const KNOWLEDGE_CONCEPT_MAXIMUM_BYTES = 1024 * 1024;

/** Why a concept registry file was refused, named in the conflict it raises. */
type RefusalReason =
  | "not a regular file"
  | "over the 1 MiB concept bound"
  | "changed while it was read"
  | "not readable"
  | "not a YAML mapping";

/**
 * One concept registry file's bytes, read as a regular file that does not change while it is read.
 * Anything else is a reconciliation conflict that names the file and why, never a guessed read.
 */
export async function readConceptRegistryFile(path: string): Promise<Buffer> {
  let handle;
  let reason: RefusalReason = "not readable";
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const before = await handle.stat();
    if (!before.isFile()) {
      reason = "not a regular file";
      throw new Error(reason);
    }
    if (before.size > KNOWLEDGE_CONCEPT_MAXIMUM_BYTES) {
      reason = "over the 1 MiB concept bound";
      throw new Error(reason);
    }
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs ||
      bytes.byteLength !== before.size
    ) {
      reason = "changed while it was read";
      throw new Error(reason);
    }
    return bytes;
  } catch (error) {
    throw conceptRegistryConflict(path, reason, error);
  } finally {
    await handle?.close();
  }
}

/** One concept registry file read as a YAML mapping, with its bytes. */
export async function readConceptRegistryObject(
  path: string,
): Promise<{ bytes: Buffer; value: Record<string, unknown> }> {
  const bytes = await readConceptRegistryFile(path);
  let value: unknown;
  try {
    value = parse(bytes.toString("utf8"));
  } catch (error) {
    throw conceptRegistryConflict(path, "not a YAML mapping", error);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw conceptRegistryConflict(path, "not a YAML mapping", new Error("not a mapping"));
  return { bytes, value: value as Record<string, unknown> };
}

/**
 * The conflict a refused file raises. It names the file by its name alone, which is the concept's
 * ID, so the message carries no path of the user's home into upgrade output.
 */
function conceptRegistryConflict(
  path: string,
  reason: RefusalReason,
  cause: unknown,
): RepositoryKnowledgeError {
  return new RepositoryKnowledgeError(
    "knowledge_reconciliation_conflict",
    `The knowledge registry cannot be read safely: ${basename(path)} is ${reason}.`,
    undefined,
    { cause },
  );
}

/** The digest of one concept registry file. */
export async function conceptRegistryFileHash(path: string): Promise<string> {
  return sha256(await readConceptRegistryFile(path));
}
