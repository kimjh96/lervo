// Which files of a scan may no longer hold the bytes it read: by their stamp, or by their bytes
// where the stamp was taken too soon after a write to vouch for them.
import type { BigIntStats } from "node:fs";
import { readFile } from "node:fs/promises";

import { fileStamp, fileStampRacy } from "./file-stamp.js";
import { sha256 } from "./integrity.js";
import type { RepositoryScanObservations } from "./scan-observations.js";

/**
 * Racy files read at once: enough that a repository just written, whose every file is racy, does
 * not wait for one read after another, and few enough to bound the open files and bytes held.
 */
const RACY_READS_AT_ONCE = 64;

/** A file as a scan recorded it. */
export interface FileStamp {
  absolute: string;
  stamp: string;
  /** Verified by its bytes against the scan's content hash, not by its stat. */
  racy: boolean;
}

/** The racy files that still hold the scanned bytes, though their stamp cannot vouch for them. */
async function verifiedByBytes(
  racy: readonly { path: string; absolute: string }[],
  contentHashOf: (path: string) => string | null,
  signal: AbortSignal | undefined,
): Promise<Set<string>> {
  const verified = new Set<string>();
  for (let start = 0; start < racy.length; start += RACY_READS_AT_ONCE) {
    signal?.throwIfAborted();
    await Promise.all(
      racy.slice(start, start + RACY_READS_AT_ONCE).map(async ({ path, absolute }) => {
        if (sha256(await readFile(absolute)) === contentHashOf(path)) verified.add(path);
      }),
    );
  }
  return verified;
}

/** The files whose stamp moved, or whose racy stamp cannot vouch for the scanned bytes. */
export async function movedFiles(
  scanned: ReadonlyMap<string, FileStamp>,
  contentHashOf: (path: string) => string | null,
  observations: RepositoryScanObservations,
  signal: AbortSignal | undefined,
): Promise<{ path: string; file: FileStamp; stats: BigIntStats }[]> {
  const files = [...scanned];
  const observed = await observations.everyStat(
    files.map(([, file]) => file.absolute),
    signal,
  );
  const verified = await verifiedByBytes(
    files.flatMap(([path, { absolute, racy, stamp }], index) =>
      racy && fileStamp(observed[index]!.stats) === stamp ? [{ path, absolute }] : [],
    ),
    contentHashOf,
    signal,
  );
  const moved: { path: string; file: FileStamp; stats: BigIntStats }[] = [];
  for (const [index, [path, file]] of files.entries()) {
    const { stats, observedAtMilliseconds } = observed[index]!;
    const stamp = fileStamp(stats);
    if (stamp === file.stamp && (!file.racy || verified.has(path))) continue;
    const racy = fileStampRacy(stats, observedAtMilliseconds);
    moved.push({ path, file: { absolute: file.absolute, stamp, racy }, stats });
  }
  return moved;
}
