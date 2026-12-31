// Keeps a checkout's convergence view at its base (knowledge-store.md "Convergence under store
// authority"). The view moves only when its base's content changes, so a harvest that already put
// convergence's result in the store moves nothing and opens no new obligation. A move resets the
// working tree and removes untracked files, never ignored ones, so convergence state stays.
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  parseRepositoryKnowledgePolicy,
  sha256,
  withProcessCostScope,
} from "@lervo/repository-knowledge";

import { writeBaseCommit } from "./knowledge-store-view-base-commit.js";
import { CONVERGENCE_DELEGATION_PATH } from "./delegation-contract.js";
import { loadConvergenceDelegation } from "./delegation.js";
import {
  holdsKnowledgeSetup,
  knowledgeStoreViewHead,
  originHoldsKnowledgeSetup,
} from "./document-proposal-base.js";
import {
  KNOWLEDGE_POLICY_PATH,
  knowledgeStoreViewBase,
  writeKnowledgeStoreViewBase,
} from "./knowledge-store-view-base.js";
import { putViewFilesAt, viewChangedPaths } from "./knowledge-store-view-files.js";
import { revision, viewGit } from "./knowledge-store-view-git.js";
import {
  knowledgeStoreViewLocation,
  readKnowledgeStoreViewRegistration,
  type KnowledgeStoreViewLocation,
  type KnowledgeStoreViewRegistration,
} from "./knowledge-store-view-location.js";
import { withdrawUndoneSplits } from "./knowledge-store-view-split-parts.js";
import { setupBoundToCommit, uncommittedKnowledgeSetup } from "./uncommitted-knowledge-setup.js";
import { recordVerificationBase } from "./verification-base.js";

/** The failure code a cycle leaves when the view finds no Lervo setup to run with. */
export const KNOWLEDGE_STORE_VIEW_SETUP_UNCOMMITTED = "knowledge_store_view_setup_uncommitted";

/**
 * No branch the view may start from holds the repository's Lervo setup, and the checkout holds no
 * uncommitted one to read instead (ADR-0987), such as when only a feature branch committed it. The
 * next step differs when origin's default branch already holds it: then the checkout needs a pull.
 */
export class KnowledgeStoreViewSetupUncommitted extends Error {
  readonly code = KNOWLEDGE_STORE_VIEW_SETUP_UNCOMMITTED;
  constructor(commit: string, originHoldsSetup: boolean) {
    super(
      `The base branch at ${commit.slice(0, 12)} has no ${KNOWLEDGE_POLICY_PATH}, so knowledge upkeep has no setup to run with; ${originHoldsSetup ? "origin's default branch has it, so pull it into the local default branch" : "commit the .lervo files there"} and the next cycle starts it.`,
    );
  }
}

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
 * The checkout's reviewed convergence delegation, byte for byte: the view runs under the same
 * review, so every hash convergence records there is one the parent reviewed. It is ignored by Git,
 * so the base cannot carry it. Its integration ref is shared with the checkout, which runs no
 * convergence under store authority; each base move resets the ref to the base, and retiring the
 * view deletes it, so repository authority starts it again from the checkout's HEAD.
 */
async function copyDelegation(location: KnowledgeStoreViewLocation): Promise<string | null> {
  const target = join(location.viewRoot, CONVERGENCE_DELEGATION_PATH);
  // An unreadable delegation authorizes nothing in the checkout, and nothing in the view either.
  const loaded = await loadConvergenceDelegation(location.checkoutRoot).catch(() => null);
  const bytes = await readFile(join(location.checkoutRoot, CONVERGENCE_DELEGATION_PATH)).catch(
    () => null,
  );
  if (loaded === null || bytes === null || sha256(bytes) !== loaded.contentHash) {
    await rm(target, { force: true });
    return null;
  }
  const current = await readFile(target).catch(() => null);
  if (current === null || !current.equals(bytes)) {
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes, { mode: 0o600 });
  }
  return loaded.delegation.integrationTarget.ref;
}

async function resetIntegrationRef(
  location: KnowledgeStoreViewLocation,
  ref: string | null,
  commit: string,
): Promise<void> {
  if (ref !== null) await viewGit(location.checkoutRoot, ["update-ref", ref, commit], "ref");
}

/**
 * The commit the view's base is built on: `head` when it holds the Lervo setup, else a commit on
 * `head` that adds the checkout's uncommitted one, which no branch names. Its files are then read,
 * proposed for, and compared exactly as committed ones. A setup that origin's default branch already
 * holds is pulled, not read here. A policy caught half written fails this cycle, and the next one
 * reads it again.
 */
async function commitWithSetup(checkoutRoot: string, head: string): Promise<string> {
  if (await holdsKnowledgeSetup(checkoutRoot, head)) return head;
  const originHoldsSetup = await originHoldsKnowledgeSetup(checkoutRoot);
  const setup = originHoldsSetup ? null : await uncommittedKnowledgeSetup(checkoutRoot, head);
  if (setup === null) throw new KnowledgeStoreViewSetupUncommitted(head, originHoldsSetup);
  parseRepositoryKnowledgePolicy(
    new TextDecoder().decode(setup.get(KNOWLEDGE_POLICY_PATH)),
    KNOWLEDGE_POLICY_PATH,
  );
  return writeBaseCommit(checkoutRoot, head, await setupBoundToCommit(checkoutRoot, head, setup));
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
  const head = await knowledgeStoreViewHead(location.checkoutRoot, storage);
  if (head === null) throw new Error("The checkout has no commit to build a convergence view on.");
  const start = await commitWithSetup(location.checkoutRoot, head);
  const readBase = () =>
    withProcessCostScope("base", () =>
      knowledgeStoreViewBase(location.checkoutRoot, storage, start),
    );
  let base = await readBase();
  if (await withdrawUndoneSplits(storage, base.undoneSplits.withdrawable)) base = await readBase();
  const registration = await readKnowledgeStoreViewRegistration(location);
  const exists = await viewExists(location);
  if (exists && registration?.baseDigest === base.digest && registration.baseCommit !== null) {
    await copyDelegation(location);
    return location;
  }
  const commit = await withProcessCostScope("base", () =>
    writeKnowledgeStoreViewBase(location.checkoutRoot, base),
  );
  let moved: boolean;
  if (!exists) {
    // A view directory removed by hand leaves a stale worktree record; prune it first.
    await viewGit(location.checkoutRoot, ["worktree", "prune"], "worktree");
    await mkdir(dirname(location.viewRoot), { recursive: true });
    await viewGit(
      location.checkoutRoot,
      ["worktree", "add", "--detach", location.viewRoot, commit],
      "worktree",
    );
    moved = true;
  } else {
    moved = await withProcessCostScope("files", async () => {
      if (await viewHolds(location, commit)) return false;
      await putViewFilesAt(location.viewRoot, commit);
      return true;
    });
  }
  // Before the registration: a sync that stops here runs again and records it again.
  await recordVerificationBase(location.viewRoot, commit);
  await register(location, {
    baseCommit: commit,
    baseDigest: base.digest,
    baseProposals: Object.fromEntries(base.proposals),
    reboundRecords: base.reboundRecords,
  });
  const ref = await copyDelegation(location);
  if (moved) await resetIntegrationRef(location, ref, commit);
  return location;
}
