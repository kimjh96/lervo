// What the freshness checks leave on disk, read as a test sees it: from the files themselves, since
// `@lervo/repository-knowledge` keeps their readers to itself.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const FRESHNESS_STATE_ROOT = ".lervo/state/knowledge/freshness-suspicions";

/** A change no check finished on, by the fields the CLI tests assert. */
export interface UncheckedChangeOnDisk {
  enforcementPoint: string;
  reasonCode: string;
  baseRevision?: string;
  checkoutDigest?: string;
  failedStep?: string;
}

/** One recorded set of suspicions, by the fields the CLI tests assert. */
export interface SuspicionSetOnDisk {
  baseRevision: string;
  checkedCommits?: string[];
  checkoutDigest?: string;
  documents: { path: string; settlement: { settlement: string } | null }[];
}

/** The state file at `name`, or `absent` when no check wrote one; any other failure is thrown. */
async function freshnessState<T>(root: string, name: string, absent: T): Promise<T> {
  try {
    return JSON.parse(await readFile(resolve(root, FRESHNESS_STATE_ROOT, name), "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return absent;
    throw error;
  }
}

/** The changes no check finished on, and how many a later check covered. */
export function uncheckedStateOnDisk(
  root: string,
): Promise<{ changes: UncheckedChangeOnDisk[]; coveredCount: number }> {
  return freshnessState(root, "unchecked.json", { changes: [], coveredCount: 0 });
}

/** The changes no check finished on. */
export async function uncheckedChangesOnDisk(root: string): Promise<UncheckedChangeOnDisk[]> {
  return (await uncheckedStateOnDisk(root)).changes;
}

/** The recorded sets of suspicions, open and settled. */
export async function suspicionSetsOnDisk(root: string): Promise<SuspicionSetOnDisk[]> {
  return (await freshnessState<{ sets: SuspicionSetOnDisk[] }>(root, "sets.json", { sets: [] }))
    .sets;
}
