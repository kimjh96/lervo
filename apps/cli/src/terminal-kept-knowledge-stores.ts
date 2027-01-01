import { AsyncLocalStorage } from "node:async_hooks";

import {
  openKnowledgeStoreStorage,
  type KnowledgeStoreKeeper,
  type KnowledgeStoreStorage,
} from "@lervo/project-storage";

/** The keeper of the process that runs a hook, for the run and all that it starts. */
const keeperOfRun = new AsyncLocalStorage<KnowledgeStoreKeeper>();

/**
 * Runs a hook whose knowledge stores `keeper` holds open from one hook to the next (ADR-1212). Only
 * a process that serves many hooks has one; a hook in a process of its own opens and closes them.
 */
export function withKeptKnowledgeStores<T>(keeper: KnowledgeStoreKeeper, run: () => T): T {
  return keeperOfRun.run(keeper, run);
}

/** Opens the knowledge store for a hook; the caller closes it in either case. */
export function openHookKnowledgeStore(
  evidenceRoot: string,
  options: { busyTimeoutMs?: number } = {},
): Promise<KnowledgeStoreStorage> {
  return (keeperOfRun.getStore()?.open ?? openKnowledgeStoreStorage)(evidenceRoot, options);
}
