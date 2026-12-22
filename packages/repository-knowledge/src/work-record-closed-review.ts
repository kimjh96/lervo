// ADR-0771 decision 3: the one change a closed record takes. A ledger keeps a closed record as it ended, except
// that a reviewer may approve on a review that closed with its own problem.
import type { WorkParty, WorkRecord } from "./work-record.js";

/** This module, whose rule a work ledger fold applies; see `WORK_LEDGER_FOLD_MODULES`. */
export const WORK_RECORD_CLOSED_REVIEW_MODULE: string = import.meta.url;

type Kept = Omit<WorkRecord, "revision" | "verdicts">;

/** Every field but the revision and the verdicts, in one order, so two records compare as text. */
function kept(record: WorkRecord): string {
  const { revision: _revision, verdicts: _verdicts, ...rest } = record;
  const fields = Object.keys(rest).sort() as (keyof Kept)[];
  return JSON.stringify(fields.map((field) => [field, rest[field]]));
}

/**
 * Whether `next`, written by `by`, only adds `by`'s approval of a named commit to the review
 * `current`, which closed as done, and `by`'s last word on it was a problem. The change's writer
 * must be the approval's, so no agent lifts another's problem by naming it in a verdict. Without it nothing could lift that
 * problem, since a closed record takes no change and the problem holds the reviewed work until its
 * reviewer approves (pli_7385e04c). A reader without this rule skips the change and keeps the
 * problem, as before.
 */
export function liftsOwnProblem(current: WorkRecord, next: WorkRecord, by: WorkParty): boolean {
  if (current.reviews === null || current.state !== "done") return false;
  if (next.verdicts.length !== current.verdicts.length + 1) return false;
  const word = next.verdicts.at(-1)!;
  if (word.verdict !== "approve" || word.commit === null) return false;
  if (by.kind !== "agent" || by.agentId !== word.by.agentId) return false;
  const before = current.verdicts.findLast(({ by }) => by.agentId === word.by.agentId);
  if (before?.verdict !== "problem") return false;
  const same = current.verdicts.every(
    (verdict, index) => JSON.stringify(verdict) === JSON.stringify(next.verdicts[index]),
  );
  return same && kept(current) === kept(next);
}
