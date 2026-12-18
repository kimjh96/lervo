import { constants, type BigIntStats } from "node:fs";
import { open } from "node:fs/promises";
import { extname, resolve } from "node:path";

import { sha256 } from "./integrity.js";
import {
  binaryExtensions,
  generatedEntrypoint,
  opaqueSkillResourceFields,
  repositorySourceClassificationForPath,
} from "./repository-source-classification.js";
import { RepositoryKnowledgeError, type RepositorySource } from "./types.js";

/** A source that moves under the scan is a concurrent edit, not an unsafe source. */
export function concurrentSourceChange(path: string): RepositoryKnowledgeError {
  return new RepositoryKnowledgeError("source_bytes_changed", `${path} changed during the scan.`);
}

/** The bytes of one regular file and its stat once they were read, both of the same inode. */
interface FileBytes {
  bytes: Uint8Array;
  stats: BigIntStats;
}

async function safeReadFileWithStats(
  absolute: string,
  source: RepositorySource,
): Promise<FileBytes> {
  let handle;
  try {
    handle = await open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size !== BigInt(source.byteCount))
      throw concurrentSourceChange(source.path);
    const bytes = await handle.readFile();
    const after = await handle.stat({ bigint: true });
    if (
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.size !== before.size ||
      after.mtimeNs !== before.mtimeNs
    )
      throw concurrentSourceChange(source.path);
    return { bytes, stats: after };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw concurrentSourceChange(source.path);
    throw error;
  } finally {
    await handle?.close();
  }
}

async function safeReadFile(absolute: string, source: RepositorySource): Promise<Uint8Array> {
  return (await safeReadFileWithStats(absolute, source)).bytes;
}

/**
 * What a file's bytes say, apart from its path: their size and hash, and their text when they are
 * UTF-8 without a NUL byte. It is all a source needs from the bytes, so it can stand in for them.
 */
export interface RepositoryFileReading {
  byteCount: number;
  contentHash: string;
  content: string | null;
  /** Why the bytes have no text; null when they have one. */
  notText: "binary_content" | "invalid_utf8" | null;
}

function fileReading(bytes: Uint8Array): RepositoryFileReading {
  const read = { byteCount: bytes.byteLength, contentHash: sha256(bytes) };
  if (bytes.includes(0)) return { ...read, content: null, notText: "binary_content" };
  try {
    return {
      ...read,
      content: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      notText: null,
    };
  } catch {
    return { ...read, content: null, notText: "invalid_utf8" };
  }
}

/** Reads one admitted candidate's bytes, with the stat that stamps them. */
export async function readRepositoryFile(
  absolute: string,
  source: RepositorySource,
): Promise<{ reading: RepositoryFileReading; stats: BigIntStats }> {
  const { bytes, stats } = await safeReadFileWithStats(absolute, source);
  return { reading: fileReading(bytes), stats };
}

/**
 * What a reading decides about its source, without the text (ADR-0831): a file whose stamp has not
 * moved is decided again from this alone, and its text is read only where a scan needs it.
 */
export interface RepositoryFileVerdict {
  byteCount: number;
  contentHash: string;
  notText: RepositoryFileReading["notText"];
  /** Whether the text marks a Lervo-generated entrypoint, which no scan includes. */
  generatedEntrypoint: boolean;
}

export function repositoryFileVerdict(
  path: string,
  reading: RepositoryFileReading,
): RepositoryFileVerdict {
  return {
    byteCount: reading.byteCount,
    contentHash: reading.contentHash,
    notText: reading.notText,
    generatedEntrypoint: reading.content !== null && generatedEntrypoint(path, reading.content),
  };
}

/**
 * Decide one admitted candidate from its verdict; opaque portable resources keep only hashes. A
 * text source carries `content` when the caller holds it, and is marked `deferred` otherwise.
 */
export function repositoryFileSource(
  source: RepositorySource,
  verdict: RepositoryFileVerdict,
  content?: string,
): RepositorySource | null {
  const unsupported = (reason: string): RepositorySource => {
    const opaqueFields = opaqueSkillResourceFields(source.path);
    if ("agentArtifact" in opaqueFields)
      return {
        ...source,
        ...opaqueFields,
        status: "included",
        classification: "ordinary",
        byteCount: verdict.byteCount,
        contentHash: verdict.contentHash,
        reason: "opaque_portable_skill_resource",
      };
    return { ...source, kind: "other", reason };
  };
  if (binaryExtensions.has(extname(source.path).toLowerCase())) return unsupported("binary_file");
  if (verdict.notText !== null) return unsupported(verdict.notText);
  if (verdict.generatedEntrypoint) return null;
  const { reason: _reason, ...metadata } = source;
  return {
    ...metadata,
    status: "included",
    classification: repositorySourceClassificationForPath(source.path),
    byteCount: verdict.byteCount,
    contentHash: verdict.contentHash,
    ...(content === undefined ? { contentRetention: "deferred" as const } : { content }),
  };
}

/** Decode only an admitted candidate; opaque portable resources retain hashes without content. */
export async function readRepositoryFileSource(
  absolute: string,
  source: RepositorySource,
): Promise<RepositorySource | null> {
  const { reading } = await readRepositoryFile(absolute, source);
  return repositoryFileSource(
    source,
    repositoryFileVerdict(source.path, reading),
    reading.content ?? undefined,
  );
}

/**
 * Rereads the text of one source a scan did not keep, observed-only (ADR-0544) or deferred
 * (ADR-0831), for a transient use. The bytes must still be the observed ones; otherwise the caller
 * acts on a scan that no longer describes the repository.
 */
export async function readObservedSourceText(
  repositoryRoot: string,
  source: RepositorySource,
): Promise<string> {
  if (
    source.status !== "included" ||
    source.contentHash === null ||
    source.path.startsWith("@") ||
    source.path.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
  )
    throw new RepositoryKnowledgeError(
      "knowledge_source_unsafe",
      `${source.path} is not an observed repository file.`,
    );
  const bytes = await safeReadFile(resolve(repositoryRoot, ...source.path.split("/")), source);
  if (sha256(bytes) !== source.contentHash) throw concurrentSourceChange(source.path);
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}
