// `--learned` on `lervo work` (pli_dcb45a59): which record a move's lesson is checked against
// before the move, so a lesson that cannot be kept refuses the whole command first.
import type { WorkLedger } from "@lervo/repository-knowledge";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";

import type { WorkValues } from "./work-command-arguments.js";
import { checkLearnedFirst, type LearnedContext } from "./work-learned-command.js";

/** What the check reads of the command: its context, the lesson, and the work it names. */
export interface LessonOfMove extends LearnedContext {
  readonly values: WorkValues;
  readonly item: string | undefined;
}

/**
 * Checks the lesson of a `done`, `return`, or `ask` against the record it goes with, first;
 * `turnItem` is the record the caller's turn is for, which `done` and `ask` fall back to.
 */
export async function checkLessonOfMove(
  context: LessonOfMove,
  roots: { readonly evidenceRoot: string; readonly executionRoot: string },
  action: string,
  turnItem: (ledger: WorkLedger) => string | null,
): Promise<void> {
  if (context.values.learned === undefined) return;
  if (action !== "done" && action !== "return" && action !== "ask") return;
  const ledger = readWorkLedger(context.storage);
  const itemId = action === "return" ? context.item : (context.item ?? turnItem(ledger));
  const record = itemId === undefined || itemId === null ? undefined : ledger.records.get(itemId);
  // Without its record the move itself refuses, and says why.
  if (record !== undefined) await checkLearnedFirst(context, roots, record, context.values);
}
