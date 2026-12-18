import type { ProjectStorage } from "@lervo/project-storage";
import { planLedgerOf, type PlanLedger, type WorkLedger } from "@lervo/repository-knowledge";

import { readWorkLedger, readWorkLedgerWithin } from "./work-ledger-read.js";

type ReadStorage = Pick<ProjectStorage, "events"> &
  Partial<Pick<ProjectStorage, "paths" | "readOnly">>;

/** The ledger made over each work ledger's plan items, so every reader of one gets the same. */
const ledgers = new WeakMap<WorkLedger["planItems"], PlanLedger>();

/**
 * The plan ledger of this store. The work ledger's fold keeps the plan items with the records
 * (ADR-0826), so this reads the plan events written since the head kept beside the store, or since
 * this process last read it, and a lookup reads its item and its ancestors only. Before
 * 2026-12-18, every read folded all plan events (8,925 on the owner's store), and a process that
 * had read nothing, such as a hook the busy context server declines, still folded them all once.
 */
export function readPlanLedger(storage: ReadStorage): PlanLedger {
  return planLedgerOfWork(readWorkLedger(storage));
}

/**
 * The plan ledger of this store, or null when `deadlineMs` (on the performance clock) passed
 * before it was read to the end. With no fold kept beside the store, as after an install, a read
 * folds every work event too (ADR-0836), so a hook reads it here, in pages that yield to its
 * deadline; a later call reads on from where this one stopped.
 */
export async function readPlanLedgerWithin(
  storage: ReadStorage,
  deadlineMs: number,
): Promise<PlanLedger | null> {
  const ledger = await readWorkLedgerWithin(storage, deadlineMs);
  return ledger === null ? null : planLedgerOfWork(ledger);
}

function planLedgerOfWork(ledger: WorkLedger): PlanLedger {
  const known = ledgers.get(ledger.planItems);
  if (known !== undefined) return known;
  const made = planLedgerOf(ledger.planItems);
  ledgers.set(ledger.planItems, made);
  return made;
}
