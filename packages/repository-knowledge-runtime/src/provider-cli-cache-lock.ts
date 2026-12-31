import { resolve } from "node:path";

import { acquireSqliteFileLock, isSqliteLockContention } from "@lervo/sqlite-connection";

import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { ensurePrivateDirectory } from "./private-state-file.js";

// Entries exist only while a host-cache operation is active; observers never enter this queue.
const pending = new Map<string, Promise<unknown>>();

/**
 * Another process held the provider CLI cache for the whole wait. Callers put their call off as for
 * a host without capacity; its own class lets them say which of the two it was (ADR-1171).
 */
class ProviderCliCacheHeldError extends KnowledgeConvergenceRuntimeError {
  constructor(options?: ErrorOptions) {
    super("knowledge_capacity_unavailable", options);
    this.name = "ProviderCliCacheHeldError";
  }
}

export function isProviderCliCacheHeld(error: unknown): boolean {
  return error instanceof ProviderCliCacheHeldError;
}

/**
 * Runs `run` as the host's one writer of the provider CLI cache. Callers of this process take turns.
 * One that finds the lock with another process waits `waitMs` for it, not at all by default, and
 * then fails with `knowledge_capacity_unavailable`. The kernel holds the lock, so it ends with its
 * holder.
 */
export async function withProviderCliCacheLock<T>(
  directory: string,
  run: () => Promise<T>,
  { waitMs = 0 }: { waitMs?: number } = {},
): Promise<T> {
  const key = resolve(directory);
  const prior = pending.get(key);
  const operation = (async () => {
    await prior?.catch(() => undefined);
    await ensurePrivateDirectory(key);
    const release = await acquireHostLock(resolve(key, "cache-lock.sqlite"), waitMs);
    try {
      return await run();
    } finally {
      release();
    }
  })();
  pending.set(key, operation);
  try {
    return await operation;
  } finally {
    if (pending.get(key) === operation) pending.delete(key);
  }
}

async function acquireHostLock(path: string, waitMs: number): Promise<() => void> {
  try {
    return await acquireSqliteFileLock(path, { waitMs });
  } catch (error) {
    if (isSqliteLockContention(error)) throw new ProviderCliCacheHeldError({ cause: error });
    throw error;
  }
}
