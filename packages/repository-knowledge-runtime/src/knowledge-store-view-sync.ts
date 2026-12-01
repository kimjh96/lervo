// Keeps a checkout's convergence view at its base (knowledge-store.md "Convergence under store
// authority"). The view moves only when its base's content changes, so a harvest that already put
// convergence's result in the store moves nothing and opens no new obligation. A move resets the
// working tree and removes untracked files, never ignored ones, so convergence state stays.
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import { canonicalJson } from "@lervo/repository-knowledge";

import {
  CONVERGENCE_DELEGATION_PATH,
  convergenceDelegationPlanHash,
  parseConvergenceDelegation,
} from "./delegation-contract.js";
import { loadConvergenceDelegation } from "./delegation.js";
import {
  knowledgeStoreViewBase,
  writeKnowledgeStoreViewBase,
} from "./knowledge-store-view-base.js";
import { revision, viewChangedPaths, viewGit } from "./knowledge-store-view-git.js";
import {
  knowledgeStoreViewLocation,
  readKnowledgeStoreViewRegistration,
  type KnowledgeStoreViewLocation,
  type KnowledgeStoreViewRegistration,
} from "./knowledge-store-view-location.js";

async function register(
  location: KnowledgeStoreViewLocation,
  registration: Omit<KnowledgeStoreViewRegistration, "schemaVersion" | "checkoutRoot" | "viewRoot">,
): Promise<void> {
  await mkdir(dirname(location.registrationPath), { recursive: true });
  const value: KnowledgeStoreViewRegistration = {
    schemaVersion: 1,
    checkoutRoot: location.checkoutRoot,
    viewRoot: location.viewRoot,
    ...registration,
  };
  await writeFile(location.registrationPath, `${canonicalJson(value)}\n`, { mode: 0o600 });
}

async function viewExists(location: KnowledgeStoreViewLocation): Promise<boolean> {
  return (await revision(location.viewRoot, "HEAD").catch(() => null)) !== null;
}

/** Whether the view's working tree, committed or not, already holds exactly `commit`'s files. */
async function viewHolds(location: KnowledgeStoreViewLocation, commit: string): Promise<boolean> {
  return (await viewChangedPaths(location.viewRoot, commit)).length === 0;
}

/**
 * The checkout's convergence delegation with the view's own integration ref, reviewed by the same
 * parent at the same time. Canonical integration in the view therefore advances only the view's
 * ref; the checkout's integration ref keeps following the checkout.
 */
async function projectDelegation(location: KnowledgeStoreViewLocation): Promise<void> {
  const target = join(location.viewRoot, CONVERGENCE_DELEGATION_PATH);
  const loaded = await loadConvergenceDelegation(location.checkoutRoot);
  if (loaded === null) return;
  const { review, ...plan } = loaded.delegation;
  const projected = {
    ...plan,
    integrationTarget: { ...plan.integrationTarget, ref: location.integrationRef },
  };
  const bytes = `${canonicalJson(
    parseConvergenceDelegation({
      ...projected,
      review: { ...review, planHash: convergenceDelegationPlanHash(projected) },
    }),
  )}\n`;
  if ((await readFile(target, "utf8").catch(() => null)) === bytes) return;
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes, { mode: 0o600 });
}

/**
 * Builds or moves the view of `checkoutRoot` to its current base and returns where it is. The
 * checkout's working tree, index, and branches are never written.
 */
export async function syncKnowledgeStoreView(
  checkoutRoot: string,
  storage: KnowledgeStoreStorage,
): Promise<KnowledgeStoreViewLocation> {
  const location = knowledgeStoreViewLocation(await realpath(checkoutRoot));
  const head = await revision(location.checkoutRoot, "HEAD");
  if (head === null) throw new Error("The checkout has no commit to build a convergence view on.");
  const base = await knowledgeStoreViewBase(location.checkoutRoot, storage, head);
  const registration = await readKnowledgeStoreViewRegistration(location);
  const exists = await viewExists(location);
  if (exists && registration?.baseDigest === base.digest && registration.baseCommit !== null) {
    await projectDelegation(location);
    return location;
  }
  const commit = await writeKnowledgeStoreViewBase(location.checkoutRoot, base);
  if (!exists) {
    // A view directory removed by hand leaves a stale worktree record; prune it first.
    await viewGit(location.checkoutRoot, ["worktree", "prune"], "worktree");
    await mkdir(dirname(location.viewRoot), { recursive: true });
    await viewGit(
      location.checkoutRoot,
      ["worktree", "add", "--detach", location.viewRoot, commit],
      "worktree",
    );
    await viewGit(location.checkoutRoot, ["update-ref", location.integrationRef, commit], "ref");
  } else if (!(await viewHolds(location, commit))) {
    await viewGit(location.viewRoot, ["checkout", "--detach", "--force", commit], "checkout");
    // `-fd` without `-x`: untracked results go, ignored state such as `.lervo/state` stays.
    await viewGit(location.viewRoot, ["clean", "-fd"], "clean");
    await viewGit(location.checkoutRoot, ["update-ref", location.integrationRef, commit], "ref");
  }
  await register(location, { baseCommit: commit, baseDigest: base.digest });
  await projectDelegation(location);
  return location;
}
