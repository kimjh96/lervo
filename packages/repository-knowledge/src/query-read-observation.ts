import type { BigIntStats, Dirent } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { lervoRelativePaths } from "@lervo/project";

import { fileStamp, fileStampRacy, UNVOUCHED_STAMP } from "./file-stamp.js";
import { isIgnorableFilesystemMetadata } from "./filesystem-metadata.js";
import { listingDigest } from "./scan-fingerprint.js";
import { safePublicationPath } from "./repository-publication-files.js";

/**
 * The directories outside the repository walk that a knowledge query reads: stored claims,
 * relations, legacy concepts, and the layout under `.lervo/knowledge`, and the current structural
 * concepts and bundles. The project manifest, policy, and generated manifests are read whole and
 * keyed by their values instead.
 */
const QUERY_STORED_KNOWLEDGE_ROOTS = [".lervo/knowledge", lervoRelativePaths.knowledgeStructural];

/** The value recorded for a directory or file that does not exist. */
const ABSENT = "absent";

/**
 * Listings and file stamps of what a knowledge query reads outside the repository walk (ADR-0837).
 * Equal listings and stamps, observed again later, mean the query would read the same bytes.
 */
export interface KnowledgeReadObservation {
  /** Absolute path and listing digest, or `absent`. */
  directories: [string, string][];
  /**
   * Absolute path and file stamp, or `absent`. A file that changed too recently for its stamp to
   * vouch for its bytes has the stamp of no file, so it is always read again.
   */
  files: [string, string][];
  /** False when an entry could not be observed. Such an observation is never recorded for reuse. */
  complete: boolean;
}

/** A recorded observation that still holds, as the next witness records it. */
export function heldObservation(
  recorded: Pick<KnowledgeReadObservation, "directories" | "files">,
): KnowledgeReadObservation {
  return { ...recorded, complete: true };
}

/** What a prepared corpus was read from beyond the repository walk. */
export interface PreparedCorpusReads {
  /** The stored knowledge, which decides every judgment: once any of it moved, all are made again. */
  stored: KnowledgeReadObservation;
  /** The publications the walk did not reach, which can be read again by themselves. */
  publications: KnowledgeReadObservation;
}

interface Collected {
  directories: Map<string, string>;
  files: Map<string, string>;
  /** Files whose stamp was taken too soon after their last change to vouch for their bytes. */
  racy: Set<string>;
  complete: boolean;
}

function missing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function listing(absolute: string): Promise<Dirent[] | null> {
  try {
    return await readdir(absolute, { withFileTypes: true });
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}

async function stats(absolute: string): Promise<BigIntStats | null> {
  try {
    return await lstat(absolute, { bigint: true });
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}

/**
 * Rejects with the first failure only after every observation ended, so none is still being taken
 * when the query goes on to read, and one entry that fails leaves out no other.
 */
async function everyObservation(observations: readonly Promise<void>[]): Promise<void> {
  const failed = (await Promise.allSettled(observations)).find(
    (result) => result.status === "rejected",
  );
  if (failed !== undefined) throw failed.reason;
}

/**
 * Stamps a file. The racy judgment takes the time before the stat is asked for, so a write that
 * lands while the stat is pending still counts as recent.
 */
async function recordFile(collected: Collected, absolute: string, now: () => number) {
  const observedAtMilliseconds = now();
  const found = await stats(absolute);
  if (found !== null && fileStampRacy(found, observedAtMilliseconds)) collected.racy.add(absolute);
  collected.files.set(absolute, found === null ? ABSENT : fileStamp(found));
}

async function observeTree(
  absolute: string,
  collected: Collected,
  now: () => number,
  signal: AbortSignal | undefined,
): Promise<void> {
  signal?.throwIfAborted();
  const entries = await listing(absolute);
  collected.directories.set(absolute, entries === null ? ABSENT : listingDigest(entries));
  await everyObservation(
    // The listing digest leaves out filesystem metadata such as `.DS_Store`, and so do the stamps.
    (entries ?? [])
      .filter((entry) => !isIgnorableFilesystemMetadata(entry))
      .map(async (entry) => {
        const path = resolve(absolute, entry.name);
        if (entry.isDirectory()) await observeTree(path, collected, now, signal);
        else await recordFile(collected, path, now);
      }),
  );
}

/**
 * Records what a knowledge query reads outside the repository walk, each part before the query
 * reads it, so that a later write is never hidden behind an observation taken after it. An entry
 * that cannot be observed makes the record incomplete instead of failing the query; the query's own
 * reads report what failed.
 */
export class QueryReadRecorder {
  private readonly collected: Collected = {
    directories: new Map(),
    files: new Map(),
    racy: new Set(),
    complete: true,
  };

  constructor(
    private readonly root: string,
    private readonly now: () => number,
  ) {}

  /** Every listing and stamp under the stored-knowledge roots. */
  async storedKnowledge(signal?: AbortSignal): Promise<void> {
    await this.observing(signal, () =>
      everyObservation(
        QUERY_STORED_KNOWLEDGE_ROOTS.map((relativeRoot) =>
          observeTree(resolve(this.root, relativeRoot), this.collected, this.now, signal),
        ),
      ),
    );
  }

  /**
   * The publications the query reads beyond the walk: each one's stamp and the listing of each of
   * its directories that the walk did not list.
   */
  async publications(
    paths: readonly string[],
    walked: { directories: ReadonlySet<string>; files: ReadonlySet<string> },
    signal?: AbortSignal,
  ): Promise<void> {
    await this.observing(signal, () =>
      everyObservation(
        paths
          .filter((path) => !walked.files.has(path))
          .map((path) => this.publication(path, walked)),
      ),
    );
  }

  /**
   * The stamp this recorder took of an existing file, when it vouches for the file's bytes; an
   * equal stamp observed later means the bytes are unchanged since (ADR-0829).
   */
  vouchedStamp(absolute: string): string | undefined {
    const stamp = this.collected.files.get(absolute);
    return stamp === undefined || stamp === ABSENT || this.collected.racy.has(absolute)
      ? undefined
      : stamp;
  }

  finish(): KnowledgeReadObservation {
    // Concurrent observation finishes in any order; the comparison needs one.
    const ordered = (values: Map<string, string>) =>
      [...values].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return {
      directories: ordered(this.collected.directories),
      files: ordered(this.collected.files).map(([absolute, stamp]) => [
        absolute,
        this.collected.racy.has(absolute) ? UNVOUCHED_STAMP : stamp,
      ]),
      complete: this.collected.complete,
    };
  }

  private async publication(
    path: string,
    walked: { directories: ReadonlySet<string> },
  ): Promise<void> {
    // A path outside the root is never read, so nothing about it can change the answer.
    const target = safePublicationPath(this.root, path);
    if (target === null) return;
    // The target is inside the root, so its directories lead up to the root, which the walk lists.
    for (let directory = dirname(target); directory !== this.root; directory = dirname(directory)) {
      if (walked.directories.has(directory) || this.collected.directories.has(directory)) continue;
      const entries = await listing(directory);
      this.collected.directories.set(directory, entries === null ? ABSENT : listingDigest(entries));
    }
    await recordFile(this.collected, target, this.now);
  }

  private async observing(signal: AbortSignal | undefined, observe: () => Promise<unknown>) {
    try {
      await observe();
    } catch {
      if (signal?.aborted === true) throw signal.reason;
      this.collected.complete = false;
    }
  }
}

/** True when every recorded listing and stamp is observed again unchanged. */
export async function queryReadsHold(
  recorded: Pick<KnowledgeReadObservation, "directories" | "files">,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    const checks = await Promise.all([
      ...recorded.directories.map(async ([absolute, digest]) => {
        signal?.throwIfAborted();
        const entries = await listing(absolute);
        return (entries === null ? ABSENT : listingDigest(entries)) === digest;
      }),
      ...recorded.files.map(async ([absolute, stamp]) => {
        signal?.throwIfAborted();
        const found = await stats(absolute);
        return (found === null ? ABSENT : fileStamp(found)) === stamp;
      }),
    ]);
    return checks.every(Boolean);
  } catch {
    // An abandoned check proves nothing about the repository, so it is not a changed one.
    if (signal?.aborted === true) throw signal.reason;
    return false;
  }
}
