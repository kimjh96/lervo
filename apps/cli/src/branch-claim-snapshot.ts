// What a branch claim records before its call runs (Lervo ADE coordination, "When a branch claim
// cannot decide"): each target's resolved branch, the commit a push sends, the branch checked out,
// and the remote-tracking branch's tip at that moment. A claim that defers keeps these, so the
// check afterwards judges the branch the call named and finds the push that wrote that commit
// from that tip, whatever the worktree did since.
import type { HostedBranchTarget } from "@lervo/adapter-contract";

import { resolveBranchTarget } from "./branch-claim-target.js";
import type { ClaimBranch } from "./claim-contract.js";
import { runGit } from "./workspace-base-git.js";
import { abandonTerminalWork } from "./terminal-abandoned-work.js";

/**
 * The tip of `remote`'s remote-tracking `branch` in `directory`, or null when it has none. A Git
 * failure throws rather than reading as an absent branch.
 */
export async function trackingTip(
  directory: string,
  remote: string,
  branch: string,
): Promise<string | null> {
  const ref = `refs/remotes/${remote}/${branch}`;
  const output = await runGit(directory, [
    "for-each-ref",
    "--format=%(refname)%00%(objectname)",
    ref,
  ]);
  const line = output.split("\n").find((candidate) => candidate.startsWith(`${ref}\0`));
  return line === undefined ? null : line.slice(ref.length + 1);
}

/**
 * The branches `targets` claim, resolved now, each with its remote-tracking tip; none for a target
 * that claims no branch. Null when a target cannot be read, since nothing could check it later.
 */
export async function snapshotBranches(
  targets: readonly HostedBranchTarget[],
  signal?: AbortSignal,
): Promise<ClaimBranch[] | null> {
  const snapshots: ClaimBranch[] = [];
  for (const target of targets) {
    const resolution = await resolveBranchTarget(target, signal);
    if (resolution.kind === "unresolved") return null;
    if (resolution.kind === "none") continue;
    const { remote, branch, directory, sourceCommit } = resolution.claimed;
    snapshots.push({
      target,
      remote,
      name: branch,
      trackingBefore: remote === null ? null : await trackingTip(directory, remote, branch),
      sourceCommit,
      currentBranch: await runGit(directory, ["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(
        () => null,
      ),
    });
  }
  return snapshots;
}

/** A snapshot taken in the background, read once a claim deferred. */
export interface BranchSnapshot {
  /**
   * The branches once the snapshot settles, waiting no later than `deadline` on the
   * `performance.now()` clock: null when it failed, undefined when it had not settled by then.
   */
  settledBy(deadline: number): Promise<readonly ClaimBranch[] | null | undefined>;
}

/** Starts the snapshot of `targets`, which settles on its own; a failure reads as null. */
export function startBranchSnapshot(
  targets: readonly HostedBranchTarget[],
  signal?: AbortSignal,
): BranchSnapshot {
  const taken = snapshotBranches(targets, signal).catch(() => null);
  return {
    settledBy: (deadline) => {
      let timer: NodeJS.Timeout | undefined;
      return Promise.race([
        taken,
        new Promise<undefined>((resolve) => {
          timer = setTimeout(
            () => {
              abandonTerminalWork(taken, "branch_snapshot");
              resolve(undefined);
            },
            Math.max(0, deadline - performance.now()),
          );
        }),
      ]).finally(() => clearTimeout(timer));
    },
  };
}
