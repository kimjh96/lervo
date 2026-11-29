import { lstat } from "node:fs/promises";
import { resolve } from "node:path";

import { resolveProjectPaths } from "@lervo/project";
import { openReadOnlyProjectStorage, type ProjectStorage } from "@lervo/project-storage";

/** One checkout's event history, by identifiers and counts only; never event content. */
export interface RootMoveStoreLineage {
  genesisEventId: string | null;
  eventCount: number;
}

/**
 * ADR-0672: whether a checkout move may run the Node on the new root's event store.
 * - `absent`: the new root has no event store; the move keeps its behavior.
 * - `compatible`: the new root's history is empty or a prefix of the registered root's.
 * - `diverged`: another genesis event, or a head the registered root's chain does not hold.
 * - `unverified`: a store exists but one side could not be read, so nothing is compared.
 */
export type RootMoveStoreComparison =
  | { status: "absent" }
  | {
      status: "compatible" | "diverged";
      source: RootMoveStoreLineage;
      target: RootMoveStoreLineage;
    }
  | { status: "unverified" };

interface StoreHead {
  lineage: RootMoveStoreLineage;
  head: { eventId: string; seq: number; eventHash: string } | null;
}

/** Pure decision: a target is compatible only when its whole chain lies on the source chain. */
export function decideRootMoveStores(
  source: StoreHead,
  target: StoreHead,
  sourceHoldsTargetHead: boolean,
): "compatible" | "diverged" {
  if (target.head === null) return "compatible";
  if (target.lineage.genesisEventId !== source.lineage.genesisEventId) return "diverged";
  return sourceHoldsTargetHead ? "compatible" : "diverged";
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** A checkout holds an event store at its durable path or at the pre-ADR legacy state path. */
async function holdsEventStore(root: string): Promise<boolean> {
  const paths = resolveProjectPaths(root);
  return (
    (await exists(paths.eventDatabase)) || (await exists(resolve(paths.state, "events.sqlite")))
  );
}

function storeHead(storage: ProjectStorage): StoreHead {
  const latest = storage.events.latest();
  const genesis = latest === null ? null : (storage.events.list({ limit: 1 })[0] ?? null);
  return {
    lineage: { genesisEventId: genesis?.eventId ?? null, eventCount: latest?.seq ?? 0 },
    head:
      latest === null
        ? null
        : { eventId: latest.eventId, seq: latest.seq, eventHash: latest.eventHash },
  };
}

/**
 * Compares the registered root's and the new root's event stores, read-only. The running Node
 * keeps writing the registered root's store; a read here never migrates, rebinds, or writes it.
 */
export async function compareRootMoveEventStores(
  sourceRoot: string,
  targetRoot: string,
): Promise<RootMoveStoreComparison> {
  let targetPresent: boolean;
  try {
    targetPresent = await holdsEventStore(targetRoot);
  } catch {
    return { status: "unverified" };
  }
  if (!targetPresent) return { status: "absent" };
  let source: ProjectStorage | null = null;
  let target: ProjectStorage | null = null;
  try {
    source = await openReadOnlyProjectStorage(sourceRoot);
    target = await openReadOnlyProjectStorage(targetRoot);
    const sourceHead = storeHead(source);
    const targetHead = storeHead(target);
    const found = targetHead.head === null ? null : source.events.get(targetHead.head.eventId);
    const held =
      found !== null &&
      targetHead.head !== null &&
      found.seq === targetHead.head.seq &&
      found.eventHash === targetHead.head.eventHash;
    return {
      status: decideRootMoveStores(sourceHead, targetHead, held),
      source: sourceHead.lineage,
      target: targetHead.lineage,
    };
  } catch {
    return { status: "unverified" };
  } finally {
    await Promise.allSettled([source?.close(), target?.close()]);
  }
}
