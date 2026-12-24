// The pull requests a restore must know about, and how it goes on without a forge when Git alone
// shows none was ever opened (ADR-0933): a move that changed only this host's store is undone on
// this host, also where `gh` is not signed in.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type { KnowledgeStoreMigrationPlan } from "@lervo/repository-knowledge";

import { baseBranchRef } from "./checkout-base-branch.js";
import { remoteHoldsBranch, repositoryHasRemote } from "./knowledge-store-migration-base.js";
import {
  knowledgeCleanupBranch,
  knowledgeRestoreBranch,
} from "./knowledge-store-migration-cleanup-pull.js";
import {
  remoteOf,
  type KnowledgeStoreMigrationContext,
} from "./knowledge-store-migration-context.js";
import type { KnowledgeStoreMigrationPullRequest } from "./knowledge-store-migration-forge.js";
import { fetchBaseRevision } from "./knowledge-store-migration-git.js";

const execute = promisify(execFile);

/** Whether a commit of the base names the plan, as every cleanup and restore commit does. */
async function baseNamesPlan(root: string, ref: string, planId: string): Promise<boolean> {
  const { stdout } = await execute("git", [
    "-C",
    root,
    "log",
    "-1",
    "--format=%H",
    "--fixed-strings",
    `--grep=${planId}`,
    ref,
  ]);
  return stdout.trim() !== "";
}

/**
 * Whether Git alone shows that neither the cleanup nor a restore of this cycle ever left the host:
 * the remote holds neither branch, and no commit of its base, read just now, names the plan.
 */
async function neverLeftHost(
  context: KnowledgeStoreMigrationContext,
  plan: KnowledgeStoreMigrationPlan,
  branches: readonly string[],
): Promise<boolean> {
  const { repositoryRoot: root } = context;
  const remote = remoteOf(context);
  if (!(await repositoryHasRemote(root, remote))) return true;
  for (const branch of branches)
    if ((await remoteHoldsBranch(root, remote, branch)) !== false) return false;
  await fetchBaseRevision(root, remote, plan.baseBranch);
  const base = await baseBranchRef(root, plan.baseBranch, remote);
  return base !== null && !(await baseNamesPlan(root, base.ref, plan.planId));
}

export interface KnowledgeRestorePullRequests {
  cleanup: KnowledgeStoreMigrationPullRequest | null;
  restore: KnowledgeStoreMigrationPullRequest | null;
  /** `false` when the forge could not answer and Git showed there is nothing to ask about. */
  forgeAnswered: boolean;
}

/** This cycle's cleanup and restore pull requests. A forge that fails fails the restore otherwise. */
export async function knowledgeRestorePullRequests(
  context: KnowledgeStoreMigrationContext,
  plan: KnowledgeStoreMigrationPlan,
  cycle: number,
): Promise<KnowledgeRestorePullRequests> {
  const cleanupBranch = knowledgeCleanupBranch(plan.planId, cycle);
  const restoreBranch = knowledgeRestoreBranch(plan.planId, cycle);
  try {
    return {
      cleanup: await context.forge.pullRequest(cleanupBranch),
      restore: await context.forge.pullRequest(restoreBranch),
      forgeAnswered: true,
    };
  } catch (error) {
    if (!(await neverLeftHost(context, plan, [cleanupBranch, restoreBranch]))) throw error;
    return { cleanup: null, restore: null, forgeAnswered: false };
  }
}
