// Lervo's own branches, once their work has landed (ADR-0703): a branch `lervo workspace start`
// made for a conversation that has closed or was removed is deleted when the resident core starts,
// once the default branch or its upstream holds all of it and no worktree has it checked out.
// Before it goes, a ref under `refs/lervo/pruned/` keeps its commit, and the cleanup report records
// it with the command that brings it back, for 30 days; the owner's list says how many went. No
// other branch is ever deleted.
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import {
  conversationCleanupReportPath,
  forgetPrunedBranch,
  type PrunedBranch,
  recordPrunedBranch,
} from "./conversation-cleanup-report.js";
import { branchMergedIntoDefault } from "./hosted-branch-merged.js";
import {
  type HostedLaunchRecord,
  hostedLaunchRecordsPath,
  readHostedLaunchRecords,
} from "./hosted-launch-records.js";
import { HOSTED_BRANCH } from "./hosted-workspace-retire.js";
import { runGit } from "./workspace-base-git.js";

/** The ended Lervo branches of one repository. */
export interface EndedBranches {
  readonly projectId: string;
  readonly branches: ReadonlySet<string>;
}

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/**
 * Lervo's branches of conversations that have ended, by repository: those launch records name, in
 * Lervo's branch form, when the conversation's newest record is retired. A branch any open
 * conversation's record names is never among them.
 */
export function endedLervoBranches(
  records: readonly HostedLaunchRecord[],
  roots: ReadonlyMap<string, string>,
): Map<string, EndedBranches> {
  const newest = new Map<string, HostedLaunchRecord>();
  for (const launch of records) newest.set(launch.workspaceId, launch);
  const launches = [...newest.values()];
  const open = new Set(launches.filter((l) => l.retiredAt === undefined).map((l) => l.branch));
  const ended = new Map<string, { projectId: string; branches: Set<string> }>();
  for (const { projectId, branch, retiredAt } of launches) {
    const root = roots.get(projectId);
    if (root === undefined || retiredAt === undefined) continue;
    if (!HOSTED_BRANCH.test(branch) || open.has(branch)) continue;
    const entry = ended.get(root) ?? { projectId, branches: new Set<string>() };
    entry.branches.add(branch);
    ended.set(root, entry);
  }
  return ended;
}

/** Whether a worktree of the repository has `branch` checked out; true when Git cannot say. */
async function checkedOut(root: string, branch: string): Promise<boolean> {
  const listing = await runGit(root, ["worktree", "list", "--porcelain"]).catch(() => null);
  return listing === null || listing.split("\n").includes(`branch refs/heads/${branch}`);
}

async function deleteRef(root: string, ref: string): Promise<void> {
  await runGit(root, ["update-ref", "-d", ref]).catch(() => undefined);
}

/**
 * Deletes one ended branch the default branch holds: its commit kept under a ref and recorded
 * first, its use looked at once more right before it goes. Returns its record when it went, null
 * when it stays, and "unrecorded" when the report cannot be written, which stops every prune.
 */
async function pruneOne(
  report: string,
  { root, projectId, branch }: { root: string; projectId: string; branch: string },
  now: Date,
): Promise<PrunedBranch | null | "unrecorded"> {
  const head = `refs/heads/${branch}`;
  const commit = await runGit(root, ["rev-parse", "--verify", "--quiet", head]).catch(() => "");
  if (commit === "" || (await checkedOut(root, branch))) return null;
  if (!(await branchMergedIntoDefault(root, branch).catch(() => false))) return null;
  // A branch the default branch holds only as patch copies has a commit nothing else reaches.
  const ref = `refs/lervo/pruned/${branch}`;
  await runGit(root, ["update-ref", ref, commit]);
  const restore = `git -C ${quote(root)} branch ${quote(branch)} ${commit}`;
  const prunedAt = now.toISOString();
  const entry = { repositoryRoot: root, projectId, branch, commit, ref, prunedAt, restore };
  const { written, dropped } = await recordPrunedBranch(report, entry, now).catch(() => ({
    written: "unreadable" as const,
    dropped: [],
  }));
  if (written === "unreadable") {
    await deleteRef(root, ref);
    return "unrecorded";
  }
  for (const old of dropped) if (old.ref !== ref) await deleteRef(old.repositoryRoot, old.ref);
  // A worktree may have taken it up since the first look; only the commit looked at goes.
  const deleted =
    !(await checkedOut(root, branch)) &&
    (await runGit(root, ["update-ref", "-d", head, commit]).then(
      () => true,
      () => false,
    ));
  if (deleted) return entry;
  await forgetPrunedBranch(report, entry).catch(() => undefined);
  await deleteRef(root, ref);
  return null;
}

/** Deletes the ended branches the default branch holds; returns those it deleted. */
export async function pruneMergedLervoBranches(
  ended: ReadonlyMap<string, EndedBranches>,
  report: string,
  now = new Date(),
): Promise<PrunedBranch[]> {
  const pruned: PrunedBranch[] = [];
  for (const [root, { projectId, branches }] of ended)
    for (const branch of branches) {
      const outcome = await pruneOne(report, { root, projectId, branch }, now).catch(() => null);
      if (outcome === "unrecorded") return pruned;
      if (outcome !== null) pruned.push(outcome);
    }
  return pruned;
}

/** Prunes this host's ended Lervo branches in every registered repository. */
export async function pruneHostMergedBranches(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<PrunedBranch[]> {
  const records = await readHostedLaunchRecords(hostedLaunchRecordsPath(environment));
  const registered = await listRegisteredRepositories(defaultRepositoryRegistryPath(environment));
  const roots = new Map(registered.map((entry) => [entry.projectId, entry.repositoryRoot]));
  return pruneMergedLervoBranches(
    endedLervoBranches(records, roots),
    conversationCleanupReportPath(environment),
  );
}
