// The checkout's one knowledge observer slot, so two observers never settle the same deliveries.
// A kernel-held SQLite lock beside the session state holds it; the kernel releases it when its
// holder process stops, so no holder is named, judged gone, or taken over (pli_b85104f2).
import { resolve } from "node:path";

import { isSqliteLockContention, withSqliteFileLock } from "@lervo/sqlite-connection";

import { knowledgeDeliveryStateDirectory } from "./terminal-knowledge-session.js";

/**
 * A new name: the `observer.lock` earlier versions wrote names its holder in JSON, which SQLite
 * cannot open, and nothing reads it any more.
 */
const OBSERVER_SLOT_LOCK = "observer-slot.lock";

/**
 * Runs `observe` while this process holds the checkout's one observer slot and returns its result,
 * or returns null at once while another observer holds the slot. Only the slot's own contention
 * reads as held; a lock contention `observe` meets inside is thrown as it is.
 */
export async function withKnowledgeObserver<T>(
  root: string,
  observe: () => Promise<T>,
): Promise<T | null> {
  const directory = (await knowledgeDeliveryStateDirectory(root, true))!;
  let held = false;
  try {
    return await withSqliteFileLock(
      resolve(directory, OBSERVER_SLOT_LOCK),
      () => {
        held = true;
        return observe();
      },
      { waitMs: 0 },
    );
  } catch (error) {
    if (!held && isSqliteLockContention(error)) return null;
    throw error;
  }
}
