// Whether anybody wrote a file of a revision between two captures of one checkout.
import { createHash } from "node:crypto";

import type { RepositorySnapshot } from "./repository-snapshot.js";

/** A snapshot as a capture returns it, which a stored one no longer is. */
export interface CapturedRepositorySnapshot extends RepositorySnapshot {
  /**
   * Differs after any write to a file of the revision, one that put the earlier bytes back
   * included. It names the files' stat identities, so it compares captures of one checkout only.
   */
  writes: string;
}

/** A path without an identity is no file or link, and has no bytes to write. */
export function writesDigest(
  paths: readonly string[],
  identities: ReadonlyMap<string, { identity: string }>,
): string {
  const written = paths.map((path) => [path, identities.get(path)?.identity ?? null]);
  return `sha256:${createHash("sha256").update(JSON.stringify(written)).digest("hex")}`;
}

/** Whether both captures saw the same revision, and nobody wrote a file of it between them. */
export function sameRepositoryWrites(
  before: CapturedRepositorySnapshot,
  after: CapturedRepositorySnapshot,
): boolean {
  return before.revision === after.revision && before.writes === after.writes;
}
