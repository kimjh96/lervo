// Lervo's own branches, once their work has landed (ADR-0703): a branch `lervo workspace start`
// made for a conversation that has closed or was removed is deleted when the resident core starts,
// once the default branch or its upstream holds all of it and no worktree has it checked out.
// Before it goes, its name and commit are recorded in `pruned-branches.json` beside the launch
// records, so `git branch <name> <commit>` brings it back for 30 days; the default branch keeps the
// commit itself. No other branch is ever deleted.
import { dirname, resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import { branchMergedIntoDefault } from "./hosted-branch-merged.js";
import {
  type HostedLaunchRecord,
  hostedLaunchRecordsPath,
  readHostedLaunchRecords,
} from "./hosted-launch-records.js";
import { HOSTED_BRANCH } from "./hosted-workspace-retire.js";
import { withPrivateFileLock } from "./private-file-lock.js";
import { runGit } from "./workspace-base-git.js";

/** How long a pruned branch stays restorable from its record. */
export const PRUNED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** A backstop, so a runaway writer cannot grow the file unbounded. */
const MAXIMUM_PRUNED = 4096;
const MAXIMUM_FILE_BYTES = 4 * 1024 * 1024;

export interface PrunedBranch {
  readonly repositoryRoot: string;
  readonly branch: string;
  readonly commit: string;
  readonly prunedAt: string;
  /** The command that brings the branch back. */
  readonly restore: string;
}

interface PrunedBranches {
  schemaVersion: 1;
  pruned: PrunedBranch[];
}

export function prunedBranchesPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "pruned-branches.json");
}

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

const isPruned = (value: unknown): value is PrunedBranch =>
  typeof value === "object" &&
  value !== null &&
  ["repositoryRoot", "branch", "commit", "prunedAt", "restore"].every(
    (key) => typeof (value as Record<string, unknown>)[key] === "string",
  );

/** Adds `entry`, dropping what is past its days; refuses a file it cannot read. */
async function record(path: string, entry: PrunedBranch, now: Date): Promise<boolean> {
  return withPrivateFileLock(path, async () => {
    const file = await readPrivateJsonFile(path, MAXIMUM_FILE_BYTES);
    if (file.status === "invalid") return false;
    const value = file.status === "read" ? (file.value as Partial<PrunedBranches>) : null;
    if (value !== null && (value.schemaVersion !== 1 || !Array.isArray(value.pruned))) return false;
    const cutoff = now.getTime() - PRUNED_RETENTION_MS;
    const kept = (value?.pruned ?? []).filter(
      (item) => isPruned(item) && Date.parse(item.prunedAt) >= cutoff,
    );
    const pruned = [...kept, entry].slice(-MAXIMUM_PRUNED);
    await writePrivateJsonFile(path, { schemaVersion: 1, pruned } satisfies PrunedBranches);
    return true;
  });
}

/**
 * Lervo's branches of conversations that have ended, by repository: those launch records name, in
 * Lervo's branch form, when the conversation's newest record is retired. A branch any open
 * conversation's record names is never among them.
 */
export function endedLervoBranches(
  records: readonly HostedLaunchRecord[],
  roots: ReadonlyMap<string, string>,
): Map<string, Set<string>> {
  const newest = new Map<string, HostedLaunchRecord>();
  for (const launch of records) newest.set(launch.workspaceId, launch);
  const open = new Set(
    [...newest.values()].filter((launch) => launch.retiredAt === undefined).map((l) => l.branch),
  );
  const ended = new Map<string, Set<string>>();
  for (const launch of newest.values()) {
    const root = roots.get(launch.projectId);
    if (root === undefined || launch.retiredAt === undefined) continue;
    if (!HOSTED_BRANCH.test(launch.branch) || open.has(launch.branch)) continue;
    ended.set(root, (ended.get(root) ?? new Set()).add(launch.branch));
  }
  return ended;
}

/** The branches a worktree of the repository has checked out. */
async function checkedOut(root: string): Promise<Set<string>> {
  const listing = await runGit(root, ["worktree", "list", "--porcelain"]);
  return new Set(
    listing
      .split("\n")
      .filter((line) => line.startsWith("branch refs/heads/"))
      .map((line) => line.slice("branch refs/heads/".length)),
  );
}

/** Deletes the ended branches the default branch holds; returns those it deleted. */
export async function pruneMergedLervoBranches(
  ended: ReadonlyMap<string, ReadonlySet<string>>,
  recordPath: string,
  now = new Date(),
): Promise<PrunedBranch[]> {
  const pruned: PrunedBranch[] = [];
  for (const [root, branches] of ended) {
    const inUse = await checkedOut(root).catch(() => null);
    if (inUse === null) continue;
    for (const branch of branches) {
      if (inUse.has(branch)) continue;
      const ref = `refs/heads/${branch}`;
      const commit = await runGit(root, ["rev-parse", "--verify", "--quiet", ref]).catch(() => "");
      if (commit === "" || !(await branchMergedIntoDefault(root, branch).catch(() => false)))
        continue;
      const restore = `git -C ${quote(root)} branch ${quote(branch)} ${commit}`;
      const entry = { repositoryRoot: root, branch, commit, prunedAt: now.toISOString(), restore };
      // Nothing is deleted that its record does not bring back.
      if (!(await record(recordPath, entry, now).catch(() => false))) return pruned;
      // Only the commit that was looked at: a branch that moved since stays.
      const deleted = await runGit(root, ["update-ref", "-d", ref, commit]).then(
        () => true,
        () => false,
      );
      if (deleted) pruned.push(entry);
    }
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
    prunedBranchesPath(environment),
  );
}
