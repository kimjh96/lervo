import type { BigIntStats } from "node:fs";

/**
 * A file whose last change is this close to its observation may change again within the same
 * filesystem timestamp tick, so its stat alone cannot prove its bytes unchanged (Git's "racy"
 * entries). Coarse kernel clocks tick in milliseconds; the bound leaves room for slower ones.
 */
const RACY_WINDOW_NANOSECONDS = 2_000_000_000n;

/**
 * Everything a file's stat says about its bytes. User space cannot set `ctime`, so an equal stamp
 * means the bytes were not written since, unless the stamp was taken inside the racy window.
 */
export function fileStamp(stats: BigIntStats): string {
  return [stats.dev, stats.ino, stats.mode, stats.size, stats.mtimeNs, stats.ctimeNs].join(":");
}

/** True when the stamp cannot vouch for the bytes, because they last changed too recently. */
export function fileStampRacy(stats: BigIntStats, observedAtMilliseconds: number): boolean {
  const lastChange = stats.ctimeNs > stats.mtimeNs ? stats.ctimeNs : stats.mtimeNs;
  return lastChange + RACY_WINDOW_NANOSECONDS >= BigInt(observedAtMilliseconds) * 1_000_000n;
}

/** The stamp of no file, so whoever compares it takes the file for one that moved. */
export const UNVOUCHED_STAMP = "";
