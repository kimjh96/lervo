import type { ProjectStorage } from "@lervo/project-storage";
import type { WorkChange } from "@lervo/repository-knowledge";

const PAGE = 500;

export interface WorkHistoryEntry extends WorkChange {
  readonly occurredAt: string;
}

/**
 * Every change of one record, oldest first (ADR-0700). The ledger keeps only the record as it is;
 * whether a result is new depends on those given before it.
 */
export function readWorkHistory(
  storage: Pick<ProjectStorage, "events">,
  itemId: string,
): WorkHistoryEntry[] {
  const found: WorkHistoryEntry[] = [];
  for (let afterSeq = 0; ;) {
    const page = storage.events.list({ afterSeq, limit: PAGE, types: ["plan.work.changed"] });
    for (const { payload } of page) {
      const change = payload as unknown as WorkHistoryEntry;
      // A change from an old copy never applied (`foldWorkLedger`).
      if (change.record.itemId === itemId && change.record.revision === found.length + 1)
        found.push(change);
    }
    if (page.length < PAGE) return found;
    afterSeq = page.at(-1)!.seq;
  }
}

/** The commits of the results given before the record's present one, oldest first. */
export function earlierResultCommits(history: readonly WorkHistoryEntry[]): string[] {
  return history
    .filter(({ cause }) => cause === "done")
    .slice(0, -1)
    .flatMap(({ record }) => (record.result?.commit == null ? [] : [record.result.commit]));
}
