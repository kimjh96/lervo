import { AsyncLocalStorage } from "node:async_hooks";

import {
  keepKnowledgeStores,
  openKnowledgeStoreStorage,
  type KnowledgeStoreKeeper,
  type KnowledgeStoreStorage,
} from "@lervo/project-storage";
import {
  keepAppendFiles,
  keepSessionRecords,
  withKeptAppendFiles,
  withKeptSessionRecords,
  type AppendFileKeeper,
  type SessionRecordKeeper,
} from "@lervo/repository-knowledge-runtime";

/** What a process that serves many hooks holds open from one hook to the next (ADR-1212, 1217, 1220). */
export interface KeptHookStores {
  readonly knowledge: KnowledgeStoreKeeper;
  /** The state of sessions: what was delivered, and what was sent back. */
  readonly records: SessionRecordKeeper;
  /** The logs that hooks add lines to. */
  readonly logs: AppendFileKeeper;
  /** Closes them, a knowledge store once its last use has ended. */
  close(): Promise<void>;
}

export function keepHookStores(): KeptHookStores {
  const knowledge = keepKnowledgeStores();
  const records = keepSessionRecords();
  const logs = keepAppendFiles();
  return {
    knowledge,
    records,
    logs,
    close: async () => {
      records.close();
      logs.close();
      await knowledge.close();
    },
  };
}

/** The keeper of the process that runs a hook, for the run and all that it starts. */
const keeperOfRun = new AsyncLocalStorage<KnowledgeStoreKeeper>();

/**
 * Runs a hook whose stores `kept` holds open from one hook to the next. Only a process that serves
 * many hooks has them; a hook in a process of its own opens and closes each store.
 */
export function withKeptHookStores<T>(kept: KeptHookStores, run: () => T): T {
  return withKeptSessionRecords(kept.records, () =>
    withKeptAppendFiles(kept.logs, () => keeperOfRun.run(kept.knowledge, run)),
  );
}

/** Opens the knowledge store for a hook; the caller closes it in either case. */
export function openHookKnowledgeStore(
  evidenceRoot: string,
  options: { busyTimeoutMs?: number } = {},
): Promise<KnowledgeStoreStorage> {
  return (keeperOfRun.getStore()?.open ?? openKnowledgeStoreStorage)(evidenceRoot, options);
}
