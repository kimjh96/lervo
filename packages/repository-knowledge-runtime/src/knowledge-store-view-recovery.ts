// Settles a write that stopped part-way in a convergence view (knowledge-store.md "Convergence
// under store authority"). Only the write's own files go back. The view's ignored state stays,
// because it is not all rebuildable: where the document check stands, what it asks about, and what
// the day has spent exist nowhere else.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  canonicalJson,
  discardInterruptedKnowledgeMaterialization,
  recoverKnowledgeMaterialization,
} from "@lervo/repository-knowledge";

import { releaseFreshnessResults } from "./freshness-result-release.js";
import type { FreshnessStorage } from "./freshness-document-io.js";
import { putViewFilesAt, viewChangedPaths } from "./knowledge-store-view-files.js";
import {
  readKnowledgeStoreViewRegistration,
  type KnowledgeStoreViewLocation,
} from "./knowledge-store-view-location.js";
import { materializationTransactionState } from "./materialization-transaction.js";

/**
 * - `settled`: the write's record put its files back, or had them all in place, so the results that
 *   were finished before it are still there to harvest.
 * - `reset`: the record could not, so every file went back to the view's base. What was finished
 *   and not harvested is derived again: normalization is read from the documents themselves,
 *   canonical integration from its own ref, and freshness from candidates that no longer say they
 *   are applied. A normalization that had ended as `current` waits for the base's next change
 *   (ADR-1146).
 */
export type KnowledgeStoreViewRecovery = "settled" | "reset";

/** How often a write stopped part-way in this view, and the last time. */
export interface KnowledgeStoreViewRecoveries {
  schemaVersion: 1;
  settled: number;
  reset: number;
  /** `reason` is the code of what kept the write's record from settling it, for a `reset`. */
  last: { at: string; outcome: KnowledgeStoreViewRecovery; reason: string | null };
}

/** The reason of a reset whose failure carried no code. */
const UNNAMED_FAILURE = "check_failed";

const RECOVERIES_FILE = "recoveries.json";
/** The file that holds the count exists, and gives none. */
const RECOVERIES_UNREADABLE = "knowledge_store_view_recoveries_unreadable";

/** `none` when no write stopped since this view was made; an unreadable count never reads as none. */
export type KnowledgeStoreViewRecoveriesRead =
  | { status: "none" }
  | { status: "read"; recoveries: KnowledgeStoreViewRecoveries }
  | { status: "unreadable"; code: typeof RECOVERIES_UNREADABLE; path: string };

function recoveriesPath(location: Pick<KnowledgeStoreViewLocation, "registrationPath">): string {
  return join(dirname(location.registrationPath), RECOVERIES_FILE);
}

const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

function validRecoveries(value: unknown): value is KnowledgeStoreViewRecoveries {
  const { schemaVersion, settled, reset, last } = (value ?? {}) as Record<string, unknown>;
  const { at, outcome, reason } = (last ?? {}) as Record<string, unknown>;
  return (
    schemaVersion === 1 &&
    isCount(settled) &&
    isCount(reset) &&
    typeof at === "string" &&
    (outcome === "settled" || outcome === "reset") &&
    (reason === null || typeof reason === "string")
  );
}

export async function readKnowledgeStoreViewRecoveries(
  location: Pick<KnowledgeStoreViewLocation, "registrationPath">,
): Promise<KnowledgeStoreViewRecoveriesRead> {
  const path = recoveriesPath(location);
  const unreadable = { status: "unreadable", code: RECOVERIES_UNREADABLE, path } as const;
  try {
    const value: unknown = JSON.parse(await readFile(path, "utf8"));
    return validRecoveries(value) ? { status: "read", recoveries: value } : unreadable;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { status: "none" } : unreadable;
  }
}

async function recordRecovery(
  location: KnowledgeStoreViewLocation,
  last: KnowledgeStoreViewRecoveries["last"],
): Promise<void> {
  const before = await readKnowledgeStoreViewRecoveries(location);
  // A count nobody can read stays as it is: a new one from zero would claim fewer than there were.
  if (before.status === "unreadable") return;
  const counts = before.status === "none" ? { settled: 0, reset: 0 } : before.recoveries;
  const value: KnowledgeStoreViewRecoveries = {
    schemaVersion: 1,
    settled: counts.settled + (last.outcome === "settled" ? 1 : 0),
    reset: counts.reset + (last.outcome === "reset" ? 1 : 0),
    last,
  };
  const path = recoveriesPath(location);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(`${path}.tmp`, `${canonicalJson(value)}\n`, { mode: 0o600 });
  await rename(`${path}.tmp`, path);
}

/** Null when the write is settled, else the code of what kept its record from settling it. */
async function settleByRecord(viewRoot: string): Promise<string | null> {
  try {
    await recoverKnowledgeMaterialization({
      repositoryRoot: viewRoot,
      // A change here is only its files: one whose event was written but whose files are not all in
      // place is derived again.
      eventRecorded: () => false,
    });
    return null;
  } catch (error) {
    // It also throws when it settled the write and set a newer file aside, which stays in the
    // view's state. Only a write that is still open is not settled. One that another process took
    // over in between is not this cycle's: the discard below refuses it.
    if ((await materializationTransactionState(viewRoot)) === "clear") return null;
    const { code } = error as { code?: unknown };
    return typeof code === "string" ? code : UNNAMED_FAILURE;
  }
}

/**
 * Settles the interrupted write in a view and counts it; null when another process ended it first.
 * `storage` holds the view's files and the checkout's events.
 */
export async function recoverKnowledgeStoreView(
  view: { location: KnowledgeStoreViewLocation; storage: FreshnessStorage },
  now: Date,
): Promise<KnowledgeStoreViewRecovery | null> {
  const { location } = view;
  const { viewRoot } = location;
  const reason = await settleByRecord(viewRoot);
  if (reason !== null) {
    const base = (await readKnowledgeStoreViewRegistration(location))?.baseCommit ?? "HEAD";
    const discarded = await discardInterruptedKnowledgeMaterialization({
      repositoryRoot: viewRoot,
      putFilesBack: async () => {
        // First, so that a stop in between leaves no record of a result whose bytes are gone.
        const paths = await viewChangedPaths(viewRoot, base);
        await releaseFreshnessResults({ storage: view.storage, paths, now });
        await putViewFilesAt(viewRoot, base);
      },
    });
    // Another process ended the write in between, and its files are as that process left them.
    if (!discarded) return null;
  }
  const outcome = reason === null ? "settled" : "reset";
  await recordRecovery(location, { at: now.toISOString(), outcome, reason });
  return outcome;
}
