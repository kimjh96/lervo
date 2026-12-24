// The branch a stored document proposal lands on, which is also what a knowledge store view is built
// from while the checkout is on another branch.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import type { KnowledgeStoreMigrationPlan } from "@lervo/repository-knowledge";

import { baseBranchElsewhere, baseBranchRef } from "./checkout-base-branch.js";
import { readKnowledgeStoreMigrationPlan } from "./knowledge-store-migration-records.js";
import { KNOWLEDGE_POLICY_PATH } from "./knowledge-store-view-base.js";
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

/** The plan the store's knowledge was moved under, or null when none is applied. */
async function appliedPlan(
  storage: KnowledgeStoreStorage,
): Promise<KnowledgeStoreMigrationPlan | null> {
  const ledger = readKnowledgeStore(storage);
  const planId = ledger.appliedPlans.get(storage.manifest.projectId);
  const record = planId === undefined ? undefined : ledger.migrations.get(planId);
  return record === undefined ? null : readKnowledgeStoreMigrationPlan(storage, record);
}

/** Whether the commit `ref` names holds the repository's Lervo setup, told by its policy. */
export async function holdsKnowledgeSetup(checkoutRoot: string, ref: string): Promise<boolean> {
  if ((await revision(checkoutRoot, ref)) === null) return false;
  const listed = await viewGit(
    checkoutRoot,
    ["ls-tree", "--name-only", "--full-tree", ref, "--", KNOWLEDGE_POLICY_PATH],
    "base",
  );
  return listed.length > 0;
}

/**
 * The branch the store's knowledge was moved from, when `defaultRef` never got the repository's
 * Lervo setup: Lervo was set up on a branch that has not merged (ADR-0942). Null once the default
 * branch holds the setup, or when that branch is gone.
 */
async function setupBranchRef(
  checkoutRoot: string,
  plan: KnowledgeStoreMigrationPlan | null,
  defaultRef: string,
): Promise<string | null> {
  if (plan === null || (await holdsKnowledgeSetup(checkoutRoot, defaultRef))) return null;
  const tracked = `refs/remotes/origin/${plan.baseBranch}`;
  const ref =
    plan.baseSource !== "local" && (await revision(checkoutRoot, tracked)) !== null
      ? tracked
      : (await baseBranchRef(checkoutRoot, plan.baseBranch))?.ref;
  return ref !== undefined && (await holdsKnowledgeSetup(checkoutRoot, ref)) ? ref : null;
}

/**
 * The base of the proposals `storage` holds. A repository whose store moved from its own unpushed
 * branch lands proposals there; any other lands them only once origin holds them, so an unpushed
 * commit settles nothing. While the default branch has no Lervo setup, it is the branch the store
 * was moved from.
 */
export async function storedProposalBaseRef(
  checkoutRoot: string,
  storage: KnowledgeStoreStorage,
): Promise<string> {
  const plan = await appliedPlan(storage);
  const ref = await documentProposalBaseRef(checkoutRoot, plan?.baseSource === "local");
  return (await setupBranchRef(checkoutRoot, plan, ref)) ?? ref;
}

/** Where a view starts by the default branch alone: `HEAD` on it, the branch itself elsewhere. */
async function defaultViewRef(checkoutRoot: string, ownBranch: boolean): Promise<string> {
  const elsewhere = await baseBranchElsewhere(checkoutRoot);
  if (elsewhere === null) return "HEAD";
  const proposalBase = await documentProposalBaseRef(checkoutRoot, ownBranch).catch(
    (error: unknown) => {
      if (error instanceof DocumentProposalBaseUnresolved) return "HEAD";
      throw error;
    },
  );
  return proposalBase === "HEAD" ? `refs/heads/${elsewhere}` : proposalBase;
}

/**
 * The commit a knowledge store view starts from: the checkout's `HEAD` on its base branch, the
 * owner's own commits included, and the base branch while the checkout is elsewhere, so a feature
 * branch's unfinished text never becomes knowledge (ADR-0610). There it is the base proposals are
 * judged against, or the local base branch when `origin` names none. While the default branch has
 * no Lervo setup, the base branch is the one the store was moved from. Null when there is no commit.
 */
export async function knowledgeStoreViewHead(
  checkoutRoot: string,
  storage: KnowledgeStoreStorage,
): Promise<string | null> {
  const plan = await appliedPlan(storage);
  const ref = await defaultViewRef(checkoutRoot, plan?.baseSource === "local");
  const setupRef = await setupBranchRef(checkoutRoot, plan, ref);
  if (plan === null || setupRef === null) return revision(checkoutRoot, ref);
  const checkedOut = await viewGit(
    checkoutRoot,
    ["rev-parse", "--symbolic-full-name", "HEAD"],
    "base",
  );
  const onSetupBranch = checkedOut.toString("utf8").trim() === `refs/heads/${plan.baseBranch}`;
  return revision(checkoutRoot, onSetupBranch ? "HEAD" : setupRef);
}
