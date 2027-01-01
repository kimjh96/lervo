// Whether anybody wrote a file of a revision, or moved HEAD, between two captures of one checkout.
import { createHash } from "node:crypto";

import type { RepositorySnapshot } from "./repository-snapshot-contract.js";

/** What a capture's policy left out of the revision. */
export interface RepositoryPathsLeftOut {
  /** Folders and files the policy skipped, though Git ignores none of them. */
  paths: readonly string[];
  /** The untracked paths inside them that Git ignores; a folder ends in `/`. */
  ignored: readonly string[];
}

/** A snapshot as a capture returns it, which a stored one no longer is. */
export interface CapturedRepositorySnapshot extends RepositorySnapshot {
  /**
   * Differs after any write to a file of the revision, one that put the earlier bytes back
   * included. It names the files' stat identities, so it compares captures of one checkout only.
   */
  writes: string;
  /** The commit HEAD named; null without one. */
  head: string | null;
  /** A reader that leaves out less, as a knowledge scan can, has to look at these itself. */
  leftOut: RepositoryPathsLeftOut;
}

/** A path without an identity is no file or link, and has no bytes to write. */
export function writesDigest(
  paths: readonly string[],
  identities: ReadonlyMap<string, { identity: string }>,
): string {
  const written = paths.map((path) => [path, identities.get(path)?.identity ?? null]);
  return `sha256:${createHash("sha256").update(JSON.stringify(written)).digest("hex")}`;
}

/**
 * Whether both captures saw the same revision at the same commit, and nobody wrote a file of it
 * between them. A HEAD that moved away and back in between is not seen.
 */
export function sameRepositoryMoment(
  before: CapturedRepositorySnapshot,
  after: CapturedRepositorySnapshot,
): boolean {
  return (
    before.revision === after.revision &&
    before.head === after.head &&
    before.writes === after.writes
  );
}
