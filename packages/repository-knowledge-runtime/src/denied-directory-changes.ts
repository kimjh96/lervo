// ADR-0761, the file system evidence of the after-the-fact audit of denied effects: the entries
// under a `deny path` directory that changed since a time, read by their own change times. A call
// whose text names no path under the directory, such as one that builds the path in another
// language, still leaves the entries it wrote, made, or removed changed; a removal changes its
// directory. Links are never followed, so the walk stays inside the directory, and nothing under
// it is ever written or opened for content.
import type { Dirent, Stats } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";
import type { KnowledgeRuleEffectChange } from "@lervo/repository-knowledge";

/** The most entries one walk reads; past it the walk is partial, never read as unchanged. */
export const DENIED_DIRECTORY_MAXIMUM_ENTRIES = 2_000_000;
/** The most changes one walk keeps; past it the walk is partial. */
export const DENIED_DIRECTORY_MAXIMUM_CHANGES = 20_000;

export interface DeniedDirectoryChanges {
  /** The entries that changed at or after `since`, oldest change first. */
  changes: KnowledgeRuleEffectChange[];
  /**
   * False when the walk could not read every entry: a directory it could not list, an entry it
   * could not stat, or one of its bounds. A miss in what it did not read is not seen.
   */
  complete: boolean;
}

const changedAt = (stats: Stats) => Math.max(stats.mtimeMs, stats.ctimeMs);
const absent = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

/**
 * Every entry under `directory`, itself included, whose content or status last changed at or
 * after `since`. A directory that does not exist has no changes: what was made in it and removed
 * again before the walk is not seen. An entry removed while the walk runs is skipped.
 */
export async function deniedDirectoryChanges(
  directory: string,
  since: number,
  bounds = { entries: DENIED_DIRECTORY_MAXIMUM_ENTRIES, changes: DENIED_DIRECTORY_MAXIMUM_CHANGES },
): Promise<DeniedDirectoryChanges> {
  const changes: { path: string; time: number }[] = [];
  let complete = true;
  let entries = 0;
  const keep = (path: string, stats: Stats) => {
    if (changedAt(stats) < since) return;
    if (changes.length >= bounds.changes) complete = false;
    else changes.push({ path, time: changedAt(stats) });
  };
  try {
    const root = await lstat(directory);
    keep(directory, root);
    if (!root.isDirectory()) return result(changes, complete);
  } catch (error) {
    return { changes: [], complete: absent(error) };
  }
  const pending = [directory];
  while (pending.length > 0 && complete) {
    const parent = pending.pop()!;
    let listed: Dirent[];
    try {
      listed = await readdir(parent, { withFileTypes: true });
    } catch (error) {
      if (!absent(error)) complete = false;
      continue;
    }
    entries += listed.length;
    if (entries > bounds.entries) {
      complete = false;
      break;
    }
    const stats = await Promise.all(
      listed.map(async (entry) => {
        const path = join(parent, entry.name);
        try {
          return { path, stats: await lstat(path) };
        } catch (error) {
          if (!absent(error)) complete = false;
          return null;
        }
      }),
    );
    for (const each of stats) {
      if (each === null) continue;
      keep(each.path, each.stats);
      if (each.stats.isDirectory()) pending.push(each.path);
    }
  }
  return result(changes, complete);
}

function result(
  changes: readonly { path: string; time: number }[],
  complete: boolean,
): DeniedDirectoryChanges {
  return {
    changes: [...changes]
      .sort((a, b) => a.time - b.time || inOneOrder(a.path, b.path))
      .map((change) => ({ path: change.path, at: new Date(change.time).toISOString() })),
    complete,
  };
}
