// The capture's stat-identity cache across captures: serialized for short-lived processes, or kept
// in memory by one long-lived capture function.
import { readRepositoryFile } from "@lervo/context";

import {
  captureRepositorySnapshotWithCache,
  defaultRepositorySnapshotPolicy,
  partialSnapshotCaptureState,
  type CachedSnapshotEntry,
  type CaptureRepositorySnapshot,
  type RepositorySnapshotCacheTemperature,
  type RepositorySnapshotFileReader,
  type RepositorySnapshotPolicy,
  type SnapshotCaptureState,
} from "./repository-snapshot.js";
import type { CapturedRepositorySnapshot } from "./repository-snapshot-writes.js";

/** Serializable stat-identity cache, so short-lived processes reuse unchanged file hashes. */
export interface RepositorySnapshotCacheState {
  schemaVersion: 1;
  cacheKey: string;
  entries: [string, CachedSnapshotEntry][];
  /** The paths Git ignored at that capture; absent in a cache written before it was kept. */
  ignoredPaths?: string[];
}

/** The cache a capture that ran out of time had built, so its caller can keep the progress. */
export function partialRepositorySnapshotCache(
  error: unknown,
): RepositorySnapshotCacheState | undefined {
  const state = partialSnapshotCaptureState(error);
  return state === undefined
    ? undefined
    : { schemaVersion: 1, cacheKey: state.cacheKey, entries: [...state.entries] };
}

/** Whether a capture ended with exactly the entries and ignored paths `previous` holds. */
function sameCache(previous: RepositorySnapshotCacheState, state: SnapshotCaptureState): boolean {
  if (previous.cacheKey !== state.cacheKey || previous.entries.length !== state.entries.size)
    return false;
  if (previous.ignoredPaths?.length !== state.ignoredPaths?.size) return false;
  return (
    (previous.ignoredPaths ?? []).every((path) => state.ignoredPaths?.has(path)) &&
    // A capture reuses the hash of an entry whose identity is the same, so that settles the entry.
    previous.entries.every(([path, entry]) => state.entries.get(path)?.identity === entry.identity)
  );
}

/** Returns `previous` itself as the cache when nothing changed, so its keeper need not store it. */
export async function captureRepositorySnapshotIncrementally(input: {
  repositoryRoot: string;
  previous?: RepositorySnapshotCacheState;
  policy?: RepositorySnapshotPolicy;
  readFile?: RepositorySnapshotFileReader;
  onCacheTemperature?: (temperature: RepositorySnapshotCacheTemperature) => void;
}): Promise<{ snapshot: CapturedRepositorySnapshot; cache: RepositorySnapshotCacheState }> {
  const result = await captureRepositorySnapshotWithCache({
    ...(input.onCacheTemperature === undefined
      ? {}
      : { onCacheTemperature: input.onCacheTemperature }),
    repositoryRoot: input.repositoryRoot,
    policy: input.policy ?? defaultRepositorySnapshotPolicy,
    previous:
      input.previous === undefined
        ? undefined
        : {
            cacheKey: input.previous.cacheKey,
            entries: new Map(input.previous.entries),
            ...(input.previous.ignoredPaths === undefined
              ? {}
              : { ignoredPaths: new Set(input.previous.ignoredPaths) }),
          },
    readFile: input.readFile ?? readRepositoryFile,
  });
  if (input.previous !== undefined && sameCache(input.previous, result.state))
    return { snapshot: result.snapshot, cache: input.previous };
  return {
    snapshot: result.snapshot,
    cache: {
      schemaVersion: 1,
      cacheKey: result.state.cacheKey,
      entries: [...result.state.entries],
      ...(result.state.ignoredPaths === undefined
        ? {}
        : { ignoredPaths: [...result.state.ignoredPaths] }),
    },
  };
}

export function createCachedRepositorySnapshotCapture(input?: {
  readFile?: RepositorySnapshotFileReader;
}): CaptureRepositorySnapshot {
  const readFile = input?.readFile ?? readRepositoryFile;
  let state: SnapshotCaptureState | undefined;
  let pending: Promise<void> = Promise.resolve();
  return async (repositoryRoot, policy = defaultRepositorySnapshotPolicy) => {
    let release: () => void = () => undefined;
    const predecessor = pending;
    pending = new Promise<void>((resolvePending) => {
      release = resolvePending;
    });
    await predecessor;
    try {
      const result = await captureRepositorySnapshotWithCache({
        repositoryRoot,
        policy,
        previous: state,
        readFile,
      });
      state = result.state;
      return result.snapshot;
    } finally {
      release();
    }
  };
}
