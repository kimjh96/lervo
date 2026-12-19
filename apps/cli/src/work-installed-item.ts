// ADR-0850: the work an installed run is recorded for, resolved before anything runs.
import type { WorkLedger } from "@lervo/repository-knowledge";

import { CommandFailure } from "./command-error-output.js";
import { WorkUsageError } from "./work-command-arguments.js";
import { itemOf, type Context } from "./work-command-moves.js";
import { checkedWorkOf } from "./work-role-checks.js";

/**
 * The work whose `installed_app` checks the run is evidence for: the named record, else the work
 * this turn is for, taken as `checkedWorkOf` it, so a reviewer's run counts for the reviewed work.
 */
export function installedItemOf(
  context: Context,
  ledger: WorkLedger,
  program: readonly string[],
): string {
  if (program.length === 0)
    throw new WorkUsageError("installed takes the lervo arguments to run after --.");
  const itemId = itemOf(context, ledger);
  const record = ledger.records.get(itemId);
  const work = record === undefined ? undefined : checkedWorkOf(ledger, record);
  if (work === undefined)
    throw new CommandFailure(
      "work_installed_item_unknown",
      record === undefined
        ? `No work ${itemId} is recorded.`
        : `${itemId} reviews work ${record.reviews} that is not recorded.`,
    );
  return work.itemId;
}
