// One convergence turn under `store` authority (knowledge-store.md "Convergence under store
// authority"): carry over what the last turn left, bring the view to its base, run convergence
// there exactly as under repository authority, and harvest its verified results into the store.
// The checkout's bytes are never written.
import { realpath, rm } from "node:fs/promises";
import { dirname } from "node:path";

import { resolveProjectPaths } from "@lervo/project";
import type { KnowledgeStoreStorage, ProjectStorage } from "@lervo/project-storage";
import type { KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";

import { loadConvergenceDelegation } from "./delegation.js";
import { materializationTransactionState } from "./materialization-transaction.js";
import {
  settleKnowledgeProposals,
  type KnowledgeProposalSettlement,
} from "./knowledge-proposal-settlement.js";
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
 * Removes the view, its worktree record, and its ref. Everything in a view is rebuildable: the
 * next turn builds it again from the checkout and the store.
 */
export async function removeKnowledgeStoreView(
  location: KnowledgeStoreViewLocation,
): Promise<void> {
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
  proposals: KnowledgeProposalSettlement;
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
    // A commit that applied a proposal settles it, and the per-document cap prunes; the view's
    // base then drops what the store no longer holds. A failed settlement is tried next turn.
    const settled = await settleKnowledgeProposals({
      storage: knowledge,
      root: storage.paths.repositoryRoot,
      now: now(),
    }).catch(() => ({ applied: 0, aged: 0, pruned: 0 }));
    // Move the view to what the store now holds within this turn, so the next harvest compares
    // with the proposals as stored, and a raced group is derived again on the other writer's.
    if (result.status === "stored" || settled.applied + settled.pruned > 0)
      await syncKnowledgeStoreView(storage.paths.repositoryRoot, knowledge);
    return { result, settled };
  });
  return { status, harvest: harvest.result, proposals: harvest.settled };
}

/**
 * The checkout's view, harvested and moved to its base, with the project storage a turn there
 * uses. `null` when the checkout's writer is below the schema harvest needs.
 */
export async function syncedKnowledgeStoreView(
  storage: ProjectStorage,
  now: () => Date = () => new Date(),
): Promise<{ location: KnowledgeStoreViewLocation; storage: ProjectStorage } | null> {
  if ((storage.writableEventSchemaVersion ?? 1) < KNOWLEDGE_STORE_VIEW_WRITER_SCHEMA) return null;
  const root = storage.paths.repositoryRoot;
  const location = await withKnowledgeStoreAt(root, (knowledge) =>
    syncedLocation(root, knowledge, now),
  );
  return { location, storage: knowledgeStoreViewStorage(storage, location) };
}

/**
 * Harvests what the previous turn left, then moves the view to its base. A view whose effect
 * crashed mid-write is rebuilt rather than recovered: its bytes are rebuildable by definition.
 */
async function syncedLocation(
  root: string,
  knowledge: KnowledgeStoreStorage,
  now: () => Date,
): Promise<KnowledgeStoreViewLocation> {
  const existing = await existingLocation(root);
  if (existing !== null) {
    const transaction = await materializationTransactionState(existing.viewRoot);
    if (transaction === "recovery_required") await removeKnowledgeStoreView(existing);
    else if (transaction === "clear")
      await harvestKnowledgeStoreView({ location: existing, storage: knowledge, now });
    // A live transaction belongs to a convergence turn still running; the view stays as it is.
    else return existing;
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
