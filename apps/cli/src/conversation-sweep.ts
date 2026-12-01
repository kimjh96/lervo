// The sweep of ADR-0695: judges every conversation on this host, removes the finished ones whose
// work is recoverable, and lists the rest for the owner. Where the facts come from, where the
// marks live, and how a worktree goes are effects (`conversation-sweep-effects.ts`), so the loop
// is tested without Git or GitHub.
import type {
  KeptConversation,
  PullRequestStates,
  RemovedConversation,
  RetiringMark,
  SweepCandidate,
  SweepEffects,
  SweepOptions,
  SweepOutcome,
} from "./conversation-sweep-effects.js";
import {
  type ConversationFacts,
  type Judgment,
  judgeConversation,
  nextCheckAt,
  type PullRequests,
} from "./conversation-sweep-rules.js";
import { failureCode, settleStaleMarks, undoMark } from "./conversation-sweep-settle.js";
import type { WorktreeFacts } from "./conversation-sweep-worktree.js";

/** The pull request state of a conversation's branches. */
export function pullRequestsOf(
  states: ReadonlyMap<string, readonly string[]> | null,
  branches: readonly string[],
): PullRequests {
  if (states === null) return "unknown";
  const found = branches.flatMap((branch) => states.get(branch) ?? []);
  if (found.length === 0) return "none";
  return found.some((state) => state === "OPEN") ? "open" : "done";
}

/** Judges one conversation whose worktree is at `path`. */
async function judge(
  effects: SweepEffects,
  candidate: SweepCandidate,
  path: string,
  states: ReadonlyMap<string, readonly string[]> | null,
  now: number,
  isShown: (workspaceId: string) => Promise<boolean>,
): Promise<{ judgment: Judgment; worktree?: WorktreeFacts }> {
  if (await effects.locked(candidate, path)) return { judgment: { kind: "skip" } };
  const worktree = await effects.worktreeFacts(candidate, path);
  const activity = await effects.activity(candidate);
  const facts: ConversationFacts = {
    ownerTopLevel: candidate.ownerTopLevel,
    doneAt: candidate.doneAt,
    pullRequests: pullRequestsOf(states, worktree.branches),
    allInDefaultBranch: worktree.allInDefaultBranch,
    locked: false,
    worktree: worktree.worktree,
    shown: await isShown(candidate.workspaceId),
    ...activity,
  };
  return { judgment: judgeConversation(facts, now), worktree };
}

/** Each repository's pull request states, read once, and how finished is judged from them. */
async function readPullRequests(effects: SweepEffects, candidates: readonly SweepCandidate[]) {
  const byRoot = new Map<string, PullRequestStates>();
  for (const root of new Set(candidates.map((candidate) => candidate.repositoryRoot)))
    byRoot.set(root, await effects.pullRequests(root));
  const failures = [...byRoot.values()].flatMap((read) =>
    "failure" in read ? [read.failure] : [],
  );
  return {
    states: (root: string) => {
      const read = byRoot.get(root);
      return read !== undefined && "states" in read ? read.states : null;
    },
    judgedBy: failures.length > 0 ? ("main_only" as const) : ("pull_requests" as const),
    pullRequestFailure: failures.includes("gh_failed") ? ("gh_failed" as const) : null,
  };
}

/** Sweeps this host's conversations once (ADR-0695). */
export async function sweepFinishedConversations(
  effects: SweepEffects,
  options: SweepOptions,
): Promise<SweepOutcome> {
  const clock = options.clock ?? Date.now;
  const startedAt = options.now.getTime();
  // A dry run changes nothing, so it leaves the marks of a dead sweep for the next real one.
  const { removed, failed } = options.dryRun
    ? { removed: [], failed: [] }
    : await settleStaleMarks(effects, options.onRemoved);
  const candidates = await effects.candidates();
  const pullRequests = await readPullRequests(effects, candidates);
  const kept: KeptConversation[] = [];
  const judgments: Judgment[] = [];
  const stoppable: string[] = [];
  let stoppedBy: SweepOutcome["stoppedBy"] = null;
  for (const candidate of candidates) {
    const path = candidate.worktree;
    if (path === null) continue;
    const judged = await judge(
      effects,
      candidate,
      path,
      pullRequests.states(candidate.repositoryRoot),
      startedAt,
      options.isShown,
    ).catch(() => {
      // A worktree Git cannot read, such as one with a broken `.git` file, is listed and left;
      // it never stops the sweep of the others.
      failed.push({ workspaceId: candidate.workspaceId, path, code: "worktree_unreadable" });
      return null;
    });
    if (judged === null) continue;
    const { judgment, worktree } = judged;
    judgments.push(judgment);
    if (judgment.kind === "wait" && judgment.stoppable === true && !options.dryRun)
      if (stoppable.length < options.limit) stoppable.push(candidate.workspaceId);
    if (judgment.kind === "keep" && worktree !== undefined)
      kept.push({
        workspaceId: candidate.workspaceId,
        projectId: candidate.projectId,
        title: candidate.title,
        path,
        reason: judgment.reason,
        bytes: await effects.keptBytes(candidate, worktree.head),
      });
    if (judgment.kind !== "remove" || worktree === undefined) continue;
    if (removed.length >= options.limit || clock() >= options.deadline.getTime()) {
      stoppedBy ??= removed.length >= options.limit ? "limit" : "deadline";
      // Put off, not judged otherwise: the next sweep may take it as soon as it may run.
      judgments.push({ kind: "wait", until: startedAt });
      continue;
    }
    const swept: RemovedConversation = {
      workspaceId: candidate.workspaceId,
      projectId: candidate.projectId,
      title: candidate.title,
      repositoryRoot: candidate.repositoryRoot,
      path,
      branch: candidate.branch,
      head: worktree.head,
      branchDeleted: false,
      bytes: await effects.bytes(path),
      workstreamCopy: null,
    };
    if (options.dryRun) {
      removed.push(swept);
      continue;
    }
    swept.workstreamCopy = await effects.keepWorkstream(candidate, path);
    const mark: RetiringMark = {
      path,
      branch: swept.branch,
      head: swept.head,
      workstreamCopy: swept.workstreamCopy,
    };
    // Someone joined, opened, or looked at it since it was judged: it waits for the next sweep.
    const free = async () => !(await options.isShown(candidate.workspaceId));
    if (!(await effects.markRetiring(candidate, mark, options.now, free))) {
      if (swept.workstreamCopy !== null) await effects.dropWorkstreamCopy(swept.workstreamCopy);
      continue;
    }
    try {
      swept.branchDeleted = (await effects.remove(candidate)).branchDeleted;
    } catch (error) {
      // One conversation in use, or one Git refuses, does not stop the others. It is looked at
      // again as soon as the next sweep may run.
      failed.push({ workspaceId: candidate.workspaceId, path, code: failureCode(error) });
      judgments.push({ kind: "wait", until: startedAt });
      await undoMark(effects, candidate, mark);
      continue;
    }
    // Reported before it is marked `retired`: a sweep that dies in between leaves a `retiring`
    // mark, and the next sweep settles it and reports the removal again, which the report keeps
    // once.
    removed.push(swept);
    await options.onRemoved?.(swept);
    await effects.markRetired(candidate);
  }
  const next = nextCheckAt(judgments, startedAt);
  return {
    judgedBy: pullRequests.judgedBy,
    pullRequestFailure: pullRequests.pullRequestFailure,
    removed,
    kept,
    failed,
    stoppedBy,
    nextCheckAt: next === null ? null : new Date(next).toISOString(),
    stoppable,
    waitingOnPullRequests: judgments.filter(
      (judgment) => judgment.kind === "wait" && judgment.outside === true,
    ).length,
  };
}
