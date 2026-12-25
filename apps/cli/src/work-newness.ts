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

import { CommandFailure } from "./command-error-output.js";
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
      (cause === "asked" || cause === "handed" || cause === "up" || cause === "unread") &&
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
function authorOf(ledger: WorkLedger, record: WorkRecord): WorkAgent {
  const reviewed = record.reviews === null ? undefined : ledger.records.get(record.reviews);
  return reviewed?.worker ?? record.worker;
}

/** Whether a result's commit holds something one of its possible authors made since the work was taken. */
async function isNewResult(
  context: Asking,
  record: WorkRecord,
  commit: string,
  authors: readonly WorkAgent[],
): Promise<boolean> {
  const history = readWorkHistory(context.storage, record.itemId);
  const before = history.findLastIndex(({ record: was }) => !sameParty(was.worker, record.worker));
  const taken = history[before + 1]?.occurredAt ?? record.createdAt;
  for (const author of authors) {
    const worktree = await context.caller.worktreeOf(author);
    if (worktree === null) continue;
    const brought = await bringsNewWork({
      worktree,
      commit,
      earlier: earlierResultCommits(history),
      takenMs: Date.parse(taken),
    });
    if (brought) return true;
  }
  return false;
}

/**
 * The commit a send-back records as new, or null when it records none. A commit the sender names is
 * its fix, so it is read in the sender's worktree too: a review made without `--reviews` named the
 * reviewer as the author, and the reviewee's fix was dropped (pli_5e9065ab). A named commit that
 * holds nothing new is refused with the reason, never dropped (rule_71ba2fb3); a result's own commit
 * that is not new only records none, which rule 2 counts.
 */
export async function sentBackCommit(
  context: Asking,
  ledger: WorkLedger,
  record: WorkRecord | undefined,
  named: string | null,
): Promise<string | null> {
  const given = named ?? record?.result?.commit ?? null;
  if (record === undefined || given === null) return null;
  const author = authorOf(ledger, record);
  const authors =
    named === null || sameParty(author, context.caller.agent)
      ? [author]
      : [context.caller.agent, author];
  if (await isNewResult(context, record, given, authors)) return given;
  if (named === null) return null;
  throw new CommandFailure(
    "work_commit_not_new",
    `${given} holds nothing that ${authors.map(({ agentId }) => agentId).join(" or ")} committed in its own worktree since the work was taken and that no earlier result holds, so it is not a new fix. Commit the fix in your worktree and name that commit, or send the result back without --commit; a second send-back with nothing new goes one step up.`,
  );
}
