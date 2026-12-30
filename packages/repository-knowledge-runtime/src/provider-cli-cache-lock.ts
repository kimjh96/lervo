import { resolve } from "node:path";

import { acquireSqliteFileLock, isSqliteLockContention } from "@lervo/sqlite-connection";

import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { ensurePrivateDirectory } from "./private-state-file.js";

// Entries exist only while a host-cache operation is active; observers never enter this queue.
const pending = new Map<string, Promise<unknown>>();

/**
 * Runs `run` as the host's one writer of the provider CLI cache. Callers of this process take turns;
 * while another process holds the lock it fails with `knowledge_capacity_unavailable` at once. The
 * kernel holds the lock, so it ends with its holder.
 */
export async function withProviderCliCacheLock<T>(
  directory: string,
  run: () => Promise<T>,
): Promise<T> {
  const key = resolve(directory);
  const prior = pending.get(key);
  const operation = (async () => {
    await prior?.catch(() => undefined);
    await ensurePrivateDirectory(key);
    const release = await acquireHostLock(resolve(key, "cache-lock.sqlite"));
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

async function acquireHostLock(path: string): Promise<() => void> {
  try {
    return await acquireSqliteFileLock(path, { waitMs: 0 });
  } catch (error) {
    if (isSqliteLockContention(error))
      throw new KnowledgeConvergenceRuntimeError("knowledge_capacity_unavailable", {
        cause: error,
      });
    throw error;
  }
}
