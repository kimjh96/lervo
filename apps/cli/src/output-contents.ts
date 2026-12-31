// What stands inside a directory a tool can make again: how much disk it takes, and when anything
// in it last changed. One walk answers both (ADR-0888).
import { lstat, readdir } from "node:fs/promises";
import { resolve } from "node:path";

import { MAXIMUM_ENTRIES } from "./conversation-worktree-marks.js";

/** What one block of `lstat` counts, whatever the file system's own blocks are (POSIX). */
const BLOCK_BYTES = 512;

export interface OutputContents {
  readonly bytes: number;
  readonly changedAt: number;
}

/**
 * Null when another repository is inside, or the bound on entries does not allow to say. The time
 * is that of the change itself, because a copied or unpacked file keeps an older time of writing.
 */
export async function outputContents(directory: string): Promise<OutputContents | null> {
  const left = [directory];
  /** Files with several names, each counted once. */
  const linked = new Set<string>();
  let seen = 0;
  let bytes = 0;
  let changedAt = 0;
  for (let next = left.pop(); next !== undefined; next = left.pop()) {
    const entries = await readdir(next, { withFileTypes: true });
    seen += entries.length;
    if (seen > MAXIMUM_ENTRIES || entries.some(({ name }) => name === ".git")) return null;
    const inside = entries.map(({ name }) => resolve(next, name));
    for (const stats of await Promise.all(
      (next === directory ? [next, ...inside] : inside).map((path) => lstat(path)),
    )) {
      changedAt = Math.max(changedAt, stats.ctimeMs);
      if (stats.nlink > 1 && !stats.isDirectory()) {
        const file = `${stats.dev}:${stats.ino}`;
        if (linked.has(file)) continue;
        linked.add(file);
      }
      bytes += stats.blocks * BLOCK_BYTES;
    }
    // Where a link leads is not inside.
    left.push(...inside.filter((_, index) => entries[index]!.isDirectory()));
  }
  return { bytes, changedAt };
}
