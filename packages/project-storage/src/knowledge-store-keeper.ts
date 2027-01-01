import { stat } from "node:fs/promises";
import { join } from "node:path";

import { KNOWLEDGE_STORE_DATABASE } from "./knowledge-store-database.js";
import {
  locateKnowledgeStore,
  openLocatedKnowledgeStore,
  type KnowledgeStoreLocation,
  type KnowledgeStoreStorage,
} from "./knowledge-store-storage.js";

/**
 * Stores a keeper holds at once: two for each of four projects, since a tool hook waits for the
 * write lock for a shorter time than a prompt. Each costs a few open files and SQLite's page cache.
 */
const MAXIMUM_KEPT = 8;

export interface KnowledgeStoreKeeper {
  /** As `openKnowledgeStoreStorage`; closing what it gives ends the use and keeps the store open. */
  open(
    repositoryRoot: string,
    options?: { busyTimeoutMs?: number },
  ): Promise<KnowledgeStoreStorage>;
  /** Closes every store, each once its last use has ended, and keeps none from then on. */
  close(): Promise<void>;
}

interface KeptStore {
  readonly storage: Promise<KnowledgeStoreStorage>;
  /**
   * The database file that stood at the path before it was opened. One that took its place since,
   * also while it was being opened, is another, and the next use opens that one.
   */
  readonly file: string | null;
  uses: number;
  /** Closed at the end of its last use. */
  retired: boolean;
}

/** Which file stands at the store's path, or `null` for none. */
async function databaseFile(directory: string): Promise<string | null> {
  try {
    const { dev, ino } = await stat(join(directory, KNOWLEDGE_STORE_DATABASE), { bigint: true });
    return `${dev}:${ino}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Keeps the knowledge stores that a long-lived process opens again and again, as the hooks' context
 * server does for each hook. macOS reports a written file to its file event service when it is
 * closed, so a store opened for one event makes reports for its log and for each subscriber's FIFO
 * that one kept open does not (ADR-1212).
 *
 * The checkout is asked each time which store it opens and which schema it writes, and a database
 * that was replaced is opened anew, so what is kept is never older than what an open would find.
 * The wait for the write lock belongs to a connection, so callers that wait differently share none.
 */
export function keepKnowledgeStores(
  ports: {
    locate?: typeof locateKnowledgeStore;
    open?: typeof openLocatedKnowledgeStore;
  } = {},
): KnowledgeStoreKeeper {
  const locate = ports.locate ?? locateKnowledgeStore;
  const open = ports.open ?? openLocatedKnowledgeStore;
  /** In the order of their last use, the longest ago first. */
  const kept = new Map<string, KeptStore>();
  let closed = false;

  const closeUnused = async (store: KeptStore) => {
    if (!store.retired || store.uses > 0) return;
    // One that failed to open told the use that opened it, and has nothing to close.
    const opened = await store.storage.catch(() => null);
    await opened?.close();
  };
  const retire = async (key: string, store: KeptStore) => {
    if (kept.get(key) === store) kept.delete(key);
    if (store.retired) return;
    store.retired = true;
    await closeUnused(store);
  };
  const start = (
    location: KnowledgeStoreLocation,
    file: string | null,
    busyTimeoutMs?: number,
  ): KeptStore => ({
    storage: open(location, busyTimeoutMs === undefined ? {} : { busyTimeoutMs }),
    file,
    uses: 0,
    retired: false,
  });

  return {
    async open(repositoryRoot, options = {}) {
      const location = await locate(repositoryRoot);
      const key = JSON.stringify([
        location.directory,
        location.writableEventSchemaVersion,
        options.busyTimeoutMs ?? null,
      ]);
      const current = await databaseFile(location.directory);
      const held = kept.get(key);
      // No file now is never the same as no file then: the open made one, which is gone.
      if (held !== undefined && (current === null || held.file !== current))
        await retire(key, held);
      let store = kept.get(key);
      if (store === undefined) {
        for (const [oldest, each] of kept) {
          if (kept.size < MAXIMUM_KEPT) break;
          await retire(oldest, each);
        }
        // Another use may have opened it while the oldest closed.
        store = kept.get(key) ?? start(location, current, options.busyTimeoutMs);
      }
      kept.delete(key);
      if (closed) store.retired = true;
      else kept.set(key, store);
      store.uses += 1;
      const use = store;
      let ended = false;
      const end = async () => {
        if (ended) return;
        ended = true;
        use.uses -= 1;
        await closeUnused(use);
      };
      let storage;
      try {
        storage = await use.storage;
      } catch (error) {
        if (kept.get(key) === use) kept.delete(key);
        throw error;
      }
      // The manifest is the one this checkout has now; the store is the same.
      return { ...storage, manifest: location.manifest, close: end };
    },
    async close() {
      closed = true;
      await Promise.all([...kept].map(([key, store]) => retire(key, store)));
    },
  };
}
