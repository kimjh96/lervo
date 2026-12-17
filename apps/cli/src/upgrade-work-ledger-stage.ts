// The `lervo upgrade` step that keeps the repository's work ledger fold with the code it runs. A
// kept fold is reused only by the code that made it, so after an install the first `lervo work`
// command in each repository folded every work event again: about 20 s on the owner's store of
// 45,121 work events, and 227 to 287 s on a store ten times its size, four to six times a day
// (pli_d5b8519c). The upgrade runs from the installed CLI once per repository, so it folds here.
import { openProjectStorage } from "@lervo/project-storage";
import { keepWorkLedgerFold, type WorkLedgerKeep } from "@lervo/repository-knowledge-runtime";

import type { UpgradeReceipt } from "./upgrade-format.js";
import { resolveCommandRoots } from "./terminal-roots.js";

/** The stage's name in a receipt. */
const WORK_LEDGER_FOLD_STAGE = "work_ledger_fold";

/**
 * Keeps the fold and records it: applied when a fold was kept, skipped with the reason when one was
 * due and could not be, and nothing when the kept fold was current or the store has no work event.
 * The fold is a rebuildable projection, so this step never fails the upgrade: a store it cannot open
 * or read is skipped as `work_ledger_fold_failed:<code>`, and every later stage still runs
 * (pli_fd699609).
 */
export async function applyWorkLedgerFoldStep(
  repositoryRoot: string,
  receipt: Pick<UpgradeReceipt, "appliedStages" | "skippedStages">,
): Promise<void> {
  let fold: WorkLedgerKeep["fold"];
  try {
    fold = await keepFold(repositoryRoot);
  } catch (error) {
    receipt.skippedStages.push({
      stage: WORK_LEDGER_FOLD_STAGE,
      reason: `work_ledger_fold_failed:${failureCode(error)}`,
    });
    return;
  }
  if (fold === "kept") receipt.appliedStages.push(WORK_LEDGER_FOLD_STAGE);
  else if (fold !== "current" && fold !== "no_events")
    receipt.skippedStages.push({
      stage: WORK_LEDGER_FOLD_STAGE,
      reason: `work_ledger_fold_${typeof fold === "string" ? fold : fold.reason}`,
    });
}

async function keepFold(repositoryRoot: string): Promise<WorkLedgerKeep["fold"]> {
  const roots = await resolveCommandRoots(repositoryRoot);
  const storage = await openProjectStorage(roots.evidenceRoot);
  try {
    return keepWorkLedgerFold(storage).fold;
  } finally {
    await storage.close();
  }
}

/** The error's own code, or its name when it has none, so distinct failures stay distinct. */
function failureCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && code.length > 0) return code;
  return error instanceof Error ? error.name : "unknown";
}
