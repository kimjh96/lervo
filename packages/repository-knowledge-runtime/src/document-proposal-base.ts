// The branch a stored document proposal lands on, which is also what a knowledge store view is built
// from while the checkout is on another branch.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";

import { baseBranchElsewhere, baseBranchRef } from "./checkout-base-branch.js";
import { readKnowledgeStoreMigrationPlan } from "./knowledge-store-migration-records.js";
import { revision, viewGit } from "./knowledge-store-view-git.js";
import { readKnowledgeStore } from "./knowledge-store.js";

/**
 * A checkout with an `origin` whose default branch Lervo cannot read. Its own `HEAD` may be a
 * feature branch, so no proposal is judged landed or pending there (pli_60389301, rule_71ba2fb3).
 */
export class DocumentProposalBaseUnresolved extends Error {
  readonly code = "proposal_base_ref_unresolved";
  constructor() {
    super(
      "origin names no default branch in this checkout, so no proposal can be judged landed; `git remote set-head origin --auto` records it",
    );
  }
}

/**
 * The branch a proposal's pull request lands on: the default branch the checkout's `origin` names
 * (`origin/HEAD`, else `origin/main` or `origin/master`), or `HEAD` in a checkout with no
 * `origin`, whose own history is its base. A proposal is pending while this branch still holds its
 * base, and settled once this branch holds its bytes, so a pull request abandoned before it lands
 * takes no proposal with it. An `origin` with none of those branches throws
 * `DocumentProposalBaseUnresolved` rather than read a feature branch as the base.
 */
export async function documentProposalBaseRef(
  checkoutRoot: string,
  /** The store moved under a plan read from the checkout's own branch (pli_b0304b57). */
  ownBranch = false,
): Promise<string> {
  const ownBase = (remoteRef: string) =>
    ownBranch ? localBase(checkoutRoot, remoteRef) : Promise.resolve(remoteRef);
  const named = await viewGit(
    checkoutRoot,
    ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"],
    "base",
  ).then(
    (output) => output.toString("utf8").trim(),
    () => "",
  );
  if (named !== "" && (await revision(checkoutRoot, named)) !== null) return ownBase(named);
  for (const branch of ["refs/remotes/origin/main", "refs/remotes/origin/master"])
    if ((await revision(checkoutRoot, branch)) !== null) return ownBase(branch);
  const origin = await viewGit(checkoutRoot, ["config", "--get", "remote.origin.url"], "base").then(
    () => true,
    () => false,
  );
  if (origin) throw new DocumentProposalBaseUnresolved();
  return "HEAD";
}

/** The local branch instead of origin's, when it holds commits origin lacks (pli_b0304b57). */
async function localBase(checkoutRoot: string, remoteRef: string): Promise<string> {
  const branch = remoteRef.slice("refs/remotes/origin/".length);
  return (await baseBranchRef(checkoutRoot, branch))?.ref ?? remoteRef;
}

async function movedFromOwnBranch(storage: KnowledgeStoreStorage): Promise<boolean> {
  const ledger = readKnowledgeStore(storage);
  const planId = ledger.appliedPlans.get(storage.manifest.projectId);
  const record = planId === undefined ? undefined : ledger.migrations.get(planId);
  if (record === undefined) return false;
  return (await readKnowledgeStoreMigrationPlan(storage, record)).baseSource === "local";
}

/**
 * The base of the proposals `storage` holds. A repository whose store moved from its own unpushed
 * branch lands proposals there; any other lands them only once origin holds them, so an unpushed
 * commit settles nothing.
 */
export async function storedProposalBaseRef(
  checkoutRoot: string,
  storage: KnowledgeStoreStorage,
): Promise<string> {
  return documentProposalBaseRef(checkoutRoot, await movedFromOwnBranch(storage));
}

/**
 * The commit a knowledge store view starts from: the checkout's `HEAD` on its base branch, the
 * owner's own commits included, and the base branch while the checkout is elsewhere, so a feature
 * branch's unfinished text never becomes knowledge (ADR-0610). There it is the base proposals are
 * judged against, or the local base branch when `origin` names none. Null when there is no commit.
 */
export async function knowledgeStoreViewHead(
  checkoutRoot: string,
  storage: KnowledgeStoreStorage,
): Promise<string | null> {
  const elsewhere = await baseBranchElsewhere(checkoutRoot);
  if (elsewhere === null) return revision(checkoutRoot, "HEAD");
  const proposalBase = await storedProposalBaseRef(checkoutRoot, storage).catch(
    (error: unknown) => {
      if (error instanceof DocumentProposalBaseUnresolved) return "HEAD";
      throw error;
    },
  );
  return revision(checkoutRoot, proposalBase === "HEAD" ? `refs/heads/${elsewhere}` : proposalBase);
}
