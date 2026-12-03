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

/**
 * The commits given before the record's present result, oldest first: those of earlier results, and
 * those named when a result was sent back, so a fix named only then is not new a second time.
 */
export function earlierResultCommits(history: readonly WorkHistoryEntry[]): string[] {
  const present = history.findLastIndex(({ cause }) => cause === "done");
  const given = history.flatMap(({ cause, record }, index) => {
    const commit =
      cause === "done" && index !== present
        ? record.result?.commit
        : cause === "returned"
          ? record.sentBack?.commit
          : null;
    return commit == null ? [] : [commit];
  });
  return [...new Set(given)];
}
