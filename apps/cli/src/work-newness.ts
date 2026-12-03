// What counts as new for `lervo work` (ADR-0700): a commit the worker made since it last tried, and
// a result's commit that holds something its author made since the work was taken. The rules trust
// what this says, so it reads the records' history and Git first.
import type { ProjectStorage } from "@lervo/project-storage";
import {
  sameParty,
  type WorkAgent,
  type WorkLedger,
  type WorkRecord,
} from "@lervo/repository-knowledge";
import { earlierResultCommits, readWorkHistory } from "@lervo/repository-knowledge-runtime";

import type { WorkCaller } from "./work-caller.js";
import { bringsNewWork, committedSince } from "./work-commits.js";

/** The store and the calling agent a command reads newness with. */
interface Asking {
  readonly storage: ProjectStorage;
  readonly caller: WorkCaller;
}

/** When the caller last asked on this record or handed it over, or took it. */
function lastTried(context: Asking, record: WorkRecord): number {
  const tried = readWorkHistory(context.storage, record.itemId).findLast(
    ({ cause, by }) =>
      (cause === "asked" || cause === "handed" || cause === "up") &&
      sameParty(by, context.caller.agent),
  );
  return Date.parse(tried?.occurredAt ?? record.createdAt);
}

/** Whether the caller, as the record's worker, committed something since it last tried. */
export async function broughtChanges(
  context: Asking,
  record: WorkRecord | undefined,
): Promise<boolean> {
  if (record === undefined || !sameParty(record.worker, context.caller.agent)) return false;
  const worktree = await context.caller.worktreeOf(record.worker);
  return worktree !== null && committedSince(worktree, lastTried(context, record));
}

/**
 * Who makes what a result is sent back for: the record's worker, or for a review, the worker of the
 * work it reviews, whose fix it is (pli_32684804).
 */
export function authorOf(ledger: WorkLedger, record: WorkRecord): WorkAgent {
  const reviewed = record.reviews === null ? undefined : ledger.records.get(record.reviews);
  return reviewed?.worker ?? record.worker;
}

/** Whether a result's commit holds something its author made since the work was taken. */
export async function isNewResult(
  context: Asking,
  record: WorkRecord,
  commit: string,
  author: WorkAgent,
): Promise<boolean> {
  const worktree = await context.caller.worktreeOf(author);
  if (worktree === null) return false;
  const history = readWorkHistory(context.storage, record.itemId);
  const before = history.findLastIndex(({ record: was }) => !sameParty(was.worker, record.worker));
  const taken = history[before + 1]?.occurredAt ?? record.createdAt;
  return bringsNewWork({
    worktree,
    commit,
    earlier: earlierResultCommits(history),
    takenMs: Date.parse(taken),
  });
}
