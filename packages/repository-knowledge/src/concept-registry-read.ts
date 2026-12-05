import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { basename, resolve } from "node:path";

import { parse } from "yaml";

import { listKnowledgeArtifactPaths } from "./artifact-paths.js";
import { sha256 } from "./integrity.js";
import { structuralConceptDirectory } from "./structural-projection.js";
import { RepositoryKnowledgeError } from "./types.js";

/**
 * Opens a registry file for reading without following a link and without waiting: O_NONBLOCK
 * keeps a FIFO from blocking the open until a writer appears, so the caller's regular-file check
 * refuses it instead of hanging the plan.
 */
export const REGISTRY_READ_FLAGS =
  constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * The largest structural concept file the registry holds. A concept lists every source unit of
 * its document, so an index that names every page grows with the repository: the concept of
 * `docs/knowledge/index.md` passed 256 KiB on 2026-12-04, when a stricter sidecar bound here kept
 * `lervo upgrade` from planning its knowledge stage. Every reader of the registry uses this one.
 */
export const KNOWLEDGE_CONCEPT_MAXIMUM_BYTES = 1024 * 1024;

/**
 * Past this, a concept is named in the attention report while it is still written and read, so
 * the document can be reworked before the compiler refuses it at the bound.
 */
export const KNOWLEDGE_CONCEPT_WARNING_BYTES = Math.floor(KNOWLEDGE_CONCEPT_MAXIMUM_BYTES * 0.75);

export interface StructuralConceptNearBound {
  conceptId: string;
  /** The document the concept is of, as its file says; null when its head does not say. */
  documentPath: string | null;
  bytes: number;
}

const HEAD_BYTES = 4096;

/**
 * A `path:` value from a file Lervo could not read safely is untrusted text: it is used to name
 * and match a document only when it is a plain repository-relative path, never an absolute path,
 * a path that leaves the repository, or one that carries control characters into a report.
 */
function repositoryRelativePathOrNull(value: string): string | null {
  return value.length === 0 ||
    value.length > 1024 ||
    value.startsWith("/") ||
    value.includes("\\") ||
    /^[A-Za-z]:/u.test(value) ||
    value.split("/").some((part) => part === "" || part === "." || part === "..") ||
    /[\u0000-\u001f\u007f]/u.test(value)
    ? null
    : value;
}

/**
 * The `path:` field near the top of a concept file, read without following a link or reading past
 * the head; its keys are sorted, so it precedes the long unit list.
 */
export async function conceptDocumentPathInHead(path: string): Promise<string | null> {
  const handle = await open(path, REGISTRY_READ_FLAGS);
  try {
    if (!(await handle.stat()).isFile()) return null;
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
    const line = /^path: (.+)$/mu.exec(buffer.subarray(0, bytesRead).toString("utf8"))?.[1];
    return line === undefined
      ? null
      : repositoryRelativePathOrNull(line.replace(/^["']|["']$/gu, ""));
  } finally {
    await handle.close();
  }
}

/**
 * The structural concepts past the warning bound, largest first. It sizes each file without
 * reading it, and reads only the head of one past the bound to name its document. A file that
 * cannot be sized is left out: the registry's readers refuse it with their own named conflict.
 */
export async function structuralConceptsNearBound(
  root: string,
): Promise<StructuralConceptNearBound[]> {
  const paths = await listKnowledgeArtifactPaths({
    root,
    directory: structuralConceptDirectory,
    extension: "yaml",
    maximumFiles: 20_000,
  });
  const found: StructuralConceptNearBound[] = [];
  for (const path of paths) {
    const absolute = resolve(root, path);
    const stats = await lstat(absolute).catch(() => null);
    if (stats === null || !stats.isFile() || stats.size <= KNOWLEDGE_CONCEPT_WARNING_BYTES)
      continue;
    found.push({
      conceptId: basename(path, ".yaml"),
      documentPath: await conceptDocumentPathInHead(absolute).catch(() => null),
      bytes: stats.size,
    });
  }
  return found.sort((left, right) => right.bytes - left.bytes);
}

/** Why a concept registry file was refused, named in the conflict it raises. */
export type ConceptRegistryRefusalReason =
  | "a symbolic link"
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
  let reason: ConceptRegistryRefusalReason = "not readable";
  try {
    handle = await open(path, REGISTRY_READ_FLAGS);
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
    // O_NOFOLLOW refuses a link at open with ELOOP; name it rather than call it unreadable.
    if (handle === undefined && (error as NodeJS.ErrnoException).code === "ELOOP")
      reason = "a symbolic link";
    throw new ConceptRegistryRefusalError(path, reason, error);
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
    throw new ConceptRegistryRefusalError(path, "not a YAML mapping", error);
  }
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new ConceptRegistryRefusalError(path, "not a YAML mapping", new Error("not a mapping"));
  return { bytes, value: value as Record<string, unknown> };
}

/**
 * The conflict a refused file raises. It names the file by its name alone, which is the concept's
 * ID, so the message carries no path of the user's home into upgrade output. A reader that can
 * hold the one file and go on reads `reason` instead of the message.
 */
export class ConceptRegistryRefusalError extends RepositoryKnowledgeError {
  constructor(
    path: string,
    readonly reason: ConceptRegistryRefusalReason,
    cause: unknown,
  ) {
    super(
      "knowledge_reconciliation_conflict",
      `The knowledge registry cannot be read safely: ${basename(path)} is ${reason}.`,
      undefined,
      { cause },
    );
  }
}

/** The digest of one concept registry file. */
export async function conceptRegistryFileHash(path: string): Promise<string> {
  return sha256(await readConceptRegistryFile(path));
}
