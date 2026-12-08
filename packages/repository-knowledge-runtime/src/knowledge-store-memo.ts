import type { KnowledgeStoreStorage } from "@lervo/project-storage";

/** How many stores' memos a process keeps; it opens one store per project it serves. */
const MAXIMUM_REMEMBERED_STORES = 16;

/** What a process keeps from reading a store, for the next read of the same store. */
export interface StoreMemo<T> {
  get(storage: KnowledgeStoreStorage): T | undefined;
  set(storage: KnowledgeStoreStorage, value: T): void;
}

/**
 * A memo kept across a store's opens. The context server opens the store for every hook it serves,
 * and a memo kept per open went with each request, so every hook read and verified the store's
 * whole history again (pli_95283bb6). A store with a directory is known by it, so the next open
 * finds what the last one kept; one without, such as a store a test keeps in memory, by the open
 * store itself. The least recently used store goes first beyond the bound. Two opens of one
 * directory share what they keep, so a memo must check it against the store it reads before it
 * uses it.
 */
export function storeMemo<T>(): StoreMemo<T> {
  const byDirectory = new Map<string, T>();
  const byStore = new WeakMap<KnowledgeStoreStorage, T>();
  return {
    get(storage) {
      if (storage.directory === undefined) return byStore.get(storage);
      const value = byDirectory.get(storage.directory);
      if (value !== undefined) {
        byDirectory.delete(storage.directory);
        byDirectory.set(storage.directory, value);
      }
      return value;
    },
    set(storage, value) {
      if (storage.directory === undefined) {
        byStore.set(storage, value);
        return;
      }
      byDirectory.delete(storage.directory);
      if (byDirectory.size >= MAXIMUM_REMEMBERED_STORES)
        byDirectory.delete(byDirectory.keys().next().value!);
      byDirectory.set(storage.directory, value);
    },
  };
}
