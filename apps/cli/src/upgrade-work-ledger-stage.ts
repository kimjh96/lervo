// Keeps a repository's work ledger fold with the code this process runs. A kept fold is reused only
// by the code that made it, so after an install the first work command in each repository folded
// every work event again: about 20 s on the owner's store of 45,121 work events, and 227 to 287 s
// on a store ten times its size, four to six times a day (pli_d5b8519c). `lervo upgrade` keeps it
// once per repository, and a host upgrade before it lets the new release run (ADR-0950).
import { existsSync } from "node:fs";

import { resolveProjectPaths } from "@lervo/project";
import { openReadOnlyProjectStorage } from "@lervo/project-storage";
import { keepWorkLedgerFold, type WorkLedgerKeep } from "@lervo/repository-knowledge-runtime";

import type { UpgradeReceipt } from "./upgrade-format.js";
import { resolveCommandRoots } from "./terminal-roots.js";

/** The stage's name in a receipt. */
const WORK_LEDGER_FOLD_STAGE = "work_ledger_fold";

/** What keeping one repository's fold came to: a fold that was due and is not kept says why. */
export type LedgerFoldOutcome =
  { fold: "kept" | "current" | "no_events" } | { fold: "skipped"; reason: string };

/**
 * Keeps the fold of one repository's work ledger with the code this process runs. The fold is a
 * rebuildable projection, so this never throws: a store it cannot open or read is skipped as
 * `work_ledger_fold_failed:<code>`, and a fold the store refused as `work_ledger_fold_<reason>`.
 */
export async function keepRepositoryLedgerFold(repositoryRoot: string): Promise<LedgerFoldOutcome> {
  let fold: WorkLedgerKeep["fold"];
  try {
    fold = await keepFold(repositoryRoot);
  } catch (error) {
    return { fold: "skipped", reason: `work_ledger_fold_failed:${failureCode(error)}` };
  }
  if (fold === "kept" || fold === "current" || fold === "no_events") return { fold };
  return {
    fold: "skipped",
    reason: `work_ledger_fold_${typeof fold === "string" ? fold : fold.reason}`,
  };
}

/**
 * Keeps the fold and records it: applied when a fold was kept, skipped with the reason when one was
 * due and could not be, and nothing when the kept fold was current or the store has no work event.
 * This step never fails the upgrade, so every later stage still runs (pli_fd699609).
 */
export async function applyWorkLedgerFoldStep(
  repositoryRoot: string,
  receipt: Pick<UpgradeReceipt, "appliedStages" | "skippedStages">,
): Promise<void> {
  const outcome = await keepRepositoryLedgerFold(repositoryRoot);
  if (outcome.fold === "kept") receipt.appliedStages.push(WORK_LEDGER_FOLD_STAGE);
  else if (outcome.fold === "skipped")
    receipt.skippedStages.push({ stage: WORK_LEDGER_FOLD_STAGE, reason: outcome.reason });
}

/**
 * Writes the fold's own file and nothing else. The store is opened to read only, because opening it
 * to write raises it to this code's format, and a host upgrade runs this while the previous release
 * still serves the store and may be returned to (ADR-0950).
 */
async function keepFold(repositoryRoot: string): Promise<WorkLedgerKeep["fold"]> {
  const { evidenceRoot } = await resolveCommandRoots(repositoryRoot);
  // A repository whose store was never made has no work event; this step does not make one.
  if (!existsSync(resolveProjectPaths(evidenceRoot).eventDatabase)) return "no_events";
  const storage = await openReadOnlyProjectStorage(evidenceRoot);
  try {
    return keepWorkLedgerFold({ events: storage.events, paths: storage.paths }).fold;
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
