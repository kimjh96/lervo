// Which files of a scan may no longer hold the bytes it read: by their stamp, or by their bytes
// where the stamp was taken too soon after a write to vouch for them.
import type { BigIntStats } from "node:fs";
import { readFile } from "node:fs/promises";

import { fileStamp, fileStampRacy } from "./file-stamp.js";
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
  /** The stamp was taken too soon after a write to vouch for the bytes. */
  racy: boolean;
  /** False when the path and the size decided the file, so other bytes would change nothing. */
  bytesRead: boolean;
}

/** Whether a scan that reads these bytes of a file decides about it what the earlier scan did. */
export type ScannedBytesCheck = (path: string, bytes: Uint8Array) => boolean;

/** The racy files that still hold the scanned bytes, though their stamp cannot vouch for them. */
async function verifiedByBytes(
  racy: readonly { path: string; absolute: string }[],
  bytesHold: ScannedBytesCheck,
  signal: AbortSignal | undefined,
): Promise<Set<string>> {
  const verified = new Set<string>();
  for (let start = 0; start < racy.length; start += RACY_READS_AT_ONCE) {
    signal?.throwIfAborted();
    await Promise.all(
      racy.slice(start, start + RACY_READS_AT_ONCE).map(async ({ path, absolute }) => {
        if (bytesHold(path, await readFile(absolute))) verified.add(path);
      }),
    );
  }
  return verified;
}

/** The files whose stamp moved, or whose racy stamp cannot vouch for bytes the scan read. */
export async function movedFiles(
  scanned: ReadonlyMap<string, FileStamp>,
  bytesHold: ScannedBytesCheck,
  observations: RepositoryScanObservations,
  signal: AbortSignal | undefined,
): Promise<{ path: string; file: FileStamp; stats: BigIntStats }[]> {
  const files = [...scanned];
  const observed = await observations.everyStat(
    files.map(([, file]) => file.absolute),
    signal,
  );
  const verified = await verifiedByBytes(
    files.flatMap(([path, { absolute, racy, bytesRead, stamp }], index) =>
      racy && bytesRead && fileStamp(observed[index]!.stats) === stamp ? [{ path, absolute }] : [],
    ),
    bytesHold,
    signal,
  );
  const moved: { path: string; file: FileStamp; stats: BigIntStats }[] = [];
  for (const [index, [path, file]] of files.entries()) {
    const { stats, observedAtMilliseconds } = observed[index]!;
    const stamp = fileStamp(stats);
    if (stamp === file.stamp && (!file.racy || !file.bytesRead || verified.has(path))) continue;
    const racy = fileStampRacy(stats, observedAtMilliseconds);
    moved.push({ path, file: { absolute: file.absolute, stamp, racy, bytesRead: true }, stats });
  }
  return moved;
}
