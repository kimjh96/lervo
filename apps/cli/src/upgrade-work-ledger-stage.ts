// The `lervo upgrade` step that keeps the repository's work ledger fold with the code it runs. A
// kept fold is reused only by the code that made it, so after an install the first `lervo work`
// command in each repository folded every work event again: about 20 s on the owner's store of
// 45,121 work events, and 227 to 287 s on a store ten times its size, four to six times a day
// (pli_d5b8519c). The upgrade runs from the installed CLI once per repository, so it folds here.
import { openProjectStorage } from "@lervo/project-storage";
import { keepWorkLedgerFold } from "@lervo/repository-knowledge-runtime";

import type { UpgradeReceipt } from "./upgrade-format.js";
import { resolveCommandRoots } from "./terminal-roots.js";

/** The stage's name in a receipt. */
const WORK_LEDGER_FOLD_STAGE = "work_ledger_fold";

/**
 * Keeps the fold and records it: applied when a fold was kept, skipped with the reason when one was
 * due and could not be, and nothing when the kept fold was current or the store has no work event.
 */
export async function applyWorkLedgerFoldStep(
  repositoryRoot: string,
  receipt: Pick<UpgradeReceipt, "appliedStages" | "skippedStages">,
): Promise<void> {
  const roots = await resolveCommandRoots(repositoryRoot);
  const storage = await openProjectStorage(roots.evidenceRoot);
  try {
    const { fold } = keepWorkLedgerFold(storage);
    if (fold === "kept") receipt.appliedStages.push(WORK_LEDGER_FOLD_STAGE);
    else if (fold !== "current" && fold !== "no_events")
      receipt.skippedStages.push({
        stage: WORK_LEDGER_FOLD_STAGE,
        reason: `work_ledger_fold_${fold}`,
      });
  } finally {
    await storage.close();
  }
}
