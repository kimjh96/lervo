// One convergence turn under `store` authority (knowledge-store.md "Convergence under store
// authority"): carry over what the last turn left, bring the view to its base, run convergence
// there exactly as under repository authority, and harvest its verified results into the store.
// The checkout's bytes are never written.
import { writerEventSchemaVersion } from "@lervo/event-contract";
import { recordAgedDocumentProposals } from "./knowledge-proposal-lifecycle.js";
import { reviewAndRecordOvertakenProposals } from "./knowledge-proposal-review-record.js";
import { realpath, rm } from "node:fs/promises";
import { dirname } from "node:path";

import { resolveProjectPaths } from "@lervo/project";
import type { KnowledgeStoreStorage, ProjectStorage } from "@lervo/project-storage";
import { withProcessCostScope, type KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";

import { loadConvergenceDelegation } from "./delegation.js";
import { materializationTransactionState } from "./materialization-transaction.js";
import {
  harvestKnowledgeStoreView,
  KNOWLEDGE_STORE_VIEW_WRITER_SCHEMA,
  type KnowledgeStoreViewHarvest,
} from "./knowledge-store-view-harvest.js";
import { viewGit } from "./knowledge-store-view-git.js";
import {
  knowledgeStoreViewLocation,
  readKnowledgeStoreViewRegistration,
  type KnowledgeStoreViewLocation,
} from "./knowledge-store-view-location.js";
import { recoverKnowledgeStoreView } from "./knowledge-store-view-recovery.js";
import { syncKnowledgeStoreView } from "./knowledge-store-view-sync.js";
import { withKnowledgeStoreAt } from "./knowledge-write-route.js";

/** The project storage a convergence turn in the view uses: the view's files, the checkout's events. */
function knowledgeStoreViewStorage(
  storage: ProjectStorage,
  location: Pick<KnowledgeStoreViewLocation, "viewRoot">,
): ProjectStorage {
  return { ...storage, paths: resolveProjectPaths(location.viewRoot) };
}

/**
 * Removes the view, its worktree record, its ref, and its state. The next turn under store
 * authority builds its files again, but not where the document check stood or what it asked about,
 * so only a repository that left store authority loses its view.
 */
async function removeKnowledgeStoreView(location: KnowledgeStoreViewLocation): Promise<void> {
  await viewGit(
    location.checkoutRoot,
    ["worktree", "remove", "--force", location.viewRoot],
    "worktree",
  ).catch(() => undefined);
  await rm(dirname(location.registrationPath), { recursive: true, force: true });
  await viewGit(location.checkoutRoot, ["worktree", "prune"], "worktree").catch(() => undefined);
  // The view shared the delegation's integration ref; under repository authority an absent ref
  // starts again at the checkout's HEAD.
  const delegation = await loadConvergenceDelegation(location.checkoutRoot).catch(() => null);
  if (delegation !== null)
    await viewGit(
      location.checkoutRoot,
      ["update-ref", "-d", delegation.delegation.integrationTarget.ref],
      "ref",
    ).catch(() => undefined);
}

export interface KnowledgeStoreViewTurn {
  status: KnowledgeConvergenceStatus;
  harvest: KnowledgeStoreViewHarvest;
}

/**
 * Runs `run` in the checkout's view and harvests after. `null` when the checkout's writer is below
 * the schema harvest needs, so the caller reports the wait instead.
 */
export async function runConvergenceInKnowledgeStoreView(
  storage: ProjectStorage,
  run: (storage: ProjectStorage) => Promise<KnowledgeConvergenceStatus>,
  now: () => Date = () => new Date(),
): Promise<KnowledgeStoreViewTurn | null> {
  const view = await syncedKnowledgeStoreView(storage, now);
  if (view === null) return null;
  const status = await run(view.storage);
  const harvest = await withKnowledgeStoreAt(storage.paths.repositoryRoot, async (knowledge) => {
    const result = await harvestKnowledgeStoreView({
      location: view.location,
      storage: knowledge,
      now,
    });
    // What the base branch overtook ends or goes on before the view moves, so the move takes both.
    // Move the view to what the store now holds within this turn, so the next harvest compares
    // with the proposals as stored, and a raced group is derived again on the other writer's.
    const review = await reviewAndRecordOvertakenProposals(view.location, knowledge, now());
    if (result.status === "stored" || review.ended + review.carried > 0)
      await syncKnowledgeStoreView(storage.paths.repositoryRoot, knowledge);
    // A proposal left unapplied for 7 days is recorded `aged` once. Attention reads the age from
    // the store itself, so an event this turn could not record is recorded on a later one.
    await recordAgedDocumentProposals(knowledge, storage.paths.repositoryRoot, now()).catch(
      () => 0,
    );
    return result;
  });
  return { status, harvest };
}

/**
 * The checkout's view, harvested and moved to its base, with the project storage a turn there
 * uses. `null` when the checkout's writer is below the schema harvest needs.
 */
export async function syncedKnowledgeStoreView(
  storage: ProjectStorage,
  now: () => Date = () => new Date(),
): Promise<{ location: KnowledgeStoreViewLocation; storage: ProjectStorage } | null> {
  if (
    writerEventSchemaVersion(storage.writableEventSchemaVersion) <
    KNOWLEDGE_STORE_VIEW_WRITER_SCHEMA
  )
    return null;
  const root = storage.paths.repositoryRoot;
  const location = await withProcessCostScope("view_sync", () =>
    withKnowledgeStoreAt(root, (knowledge) => syncedLocation(storage, knowledge, now)),
  );
  return { location, storage: knowledgeStoreViewStorage(storage, location) };
}

/**
 * Settles a write that stopped part-way, harvests what the previous turns finished, then moves the
 * view to its base.
 */
async function syncedLocation(
  storage: ProjectStorage,
  knowledge: KnowledgeStoreStorage,
  now: () => Date,
): Promise<KnowledgeStoreViewLocation> {
  const root = storage.paths.repositoryRoot;
  const existing = await existingLocation(root);
  if (existing !== null) {
    const transaction = await materializationTransactionState(existing.viewRoot);
    // A live transaction belongs to a convergence turn still running; the view stays as it is.
    if (transaction === "busy") return existing;
    if (transaction === "recovery_required")
      await recoverKnowledgeStoreView(
        { location: existing, storage: knowledgeStoreViewStorage(storage, existing) },
        now(),
      );
    await withProcessCostScope("harvest", () =>
      harvestKnowledgeStoreView({ location: existing, storage: knowledge, now }),
    );
  }
  return syncKnowledgeStoreView(root, knowledge);
}

/**
 * Removes the view of a checkout whose knowledge is back in the repository, such as after a
 * restore. The caller holds the worker lock, so no convergence turn is using the view.
 */
export async function retireKnowledgeStoreView(root: string): Promise<boolean> {
  const location = await existingLocation(root);
  if (location === null) return false;
  await removeKnowledgeStoreView(location);
  return true;
}

async function existingLocation(root: string): Promise<KnowledgeStoreViewLocation | null> {
  const location = knowledgeStoreViewLocation(await realpath(root));
  return (await readKnowledgeStoreViewRegistration(location)) === null ? null : location;
}
