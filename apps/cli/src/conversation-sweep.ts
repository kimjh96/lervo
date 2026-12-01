// The sweep of ADR-0695: judges every conversation on this host, removes the finished ones whose
// work is recoverable, and lists the rest for the owner. Where the facts come from, where the
// marks live, and how a worktree goes are effects, so the loop is tested without Git or GitHub.
import {
  type ConversationFacts,
  type Judgment,
  type KeepReason,
  judgeConversation,
  nextCheckAt,
  type PullRequests,
} from "./conversation-sweep-rules.js";
import type { WorktreeFacts } from "./conversation-sweep-worktree.js";

/** A conversation on this host the sweep may judge: its lead's record and its worktree. */
export interface SweepCandidate {
  workspaceId: string;
  projectId: string;
  title: string;
  repositoryRoot: string;
  /** The branch its record names. */
  branch: string;
  /** Its worktree's path, or null when the worktree is gone. */
  worktree: string | null;
  ownerTopLevel: boolean;
  doneAt: string | null;
}

/** What the core knows of a conversation's use, apart from Git. */
export interface SweepActivity {
  lastTurnEndedAt: string | null;
  sessionRunning: boolean;
  routed: boolean;
  answerOwedSince: string | null;
}

/** The workstream snapshot a removal keeps: found in the project's store, or copied. */
export type WorkstreamKept =
  { artifactId: string; contentHash: string } | { copy: string; contentHash: string };

/** What a `retiring` mark carries, so a join restores from the mark alone. */
export interface RetiringMark {
  path: string;
  branch: string;
  head: string;
  workstream: WorkstreamKept | null;
}

export interface SweepEffects {
  candidates(): Promise<SweepCandidate[]>;
  /** The pull request states of each head branch in the repository, or null without `gh`. */
  pullRequests(repositoryRoot: string): Promise<ReadonlyMap<string, readonly string[]> | null>;
  activity(candidate: SweepCandidate): Promise<SweepActivity>;
  worktreeFacts(candidate: SweepCandidate, worktree: string): Promise<WorktreeFacts>;
  locked(candidate: SweepCandidate, worktree: string): Promise<boolean>;
  bytes(worktree: string): Promise<number>;
  /** Finds the worktree's workstream in the store, or copies it; null when it has none. */
  keepWorkstream(candidate: SweepCandidate, worktree: string): Promise<WorkstreamKept | null>;
  /**
   * Under the launch records lock: checks again that the conversation is idle, that no launch
   * was prepared since `since`, and that `free` still holds, and marks it `retiring` with `mark`.
   * False when a check fails.
   */
  markRetiring(
    candidate: SweepCandidate,
    mark: RetiringMark,
    since: Date,
    free: () => Promise<boolean>,
  ): Promise<boolean>;
  /** Retires the conversation as `lervo workspace retire` would; answers whether its branch went. */
  remove(candidate: SweepCandidate): Promise<{ branchDeleted: boolean }>;
  markRetired(candidate: SweepCandidate): Promise<void>;
}

export interface SweptConversation {
  workspaceId: string;
  projectId: string;
  title: string;
  repositoryRoot: string;
  path: string;
  branch: string;
  head: string;
  branchDeleted: boolean;
  bytes: number;
  workstream: WorkstreamKept | null;
}

export interface KeptConversation {
  workspaceId: string;
  projectId: string;
  title: string;
  path: string;
  reason: KeepReason;
  bytes: number;
}

export interface SweepOptions {
  dryRun: boolean;
  limit: number;
  deadline: Date;
  now: Date;
  /**
   * Whether the ADE shows the conversation now. It is asked when the conversation is judged and
   * again under the lock right before it is marked `retiring`, since the owner may open it while
   * the sweep runs. A caller that cannot know answers true, so nothing is removed.
   */
  isShown: (workspaceId: string) => Promise<boolean>;
  /** Called after each removal, before the next starts, so a sweep that dies still reports it. */
  onRemoved?: (removed: SweptConversation) => Promise<void>;
}

export interface SweepOutcome {
  judgedBy: "pull_requests" | "main_only";
  removed: SweptConversation[];
  kept: KeptConversation[];
  stoppedBy: "limit" | "deadline" | null;
  nextCheckAt: string | null;
  /** Conversations only a resting session holds, whose sessions the session host may stop. */
  stoppable: string[];
  /** Conversations that wait on a pull request or the default branch, which only GitHub moves. */
  waitingOnPullRequests: number;
}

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

/** Judges one conversation; null for one whose worktree is already gone. */
async function judge(
  effects: SweepEffects,
  candidate: SweepCandidate,
  states: ReadonlyMap<string, readonly string[]> | null,
  now: number,
  isShown: (workspaceId: string) => Promise<boolean>,
): Promise<{ judgment: Judgment; worktree?: WorktreeFacts } | null> {
  const path = candidate.worktree;
  if (path === null) return null;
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

/** Sweeps this host's conversations once (ADR-0695). */
export async function sweepFinishedConversations(
  effects: SweepEffects,
  options: SweepOptions,
): Promise<SweepOutcome> {
  const startedAt = options.now.getTime();
  const candidates = await effects.candidates();
  const statesByRoot = new Map<string, ReadonlyMap<string, readonly string[]> | null>();
  for (const root of new Set(candidates.map((candidate) => candidate.repositoryRoot)))
    statesByRoot.set(root, await effects.pullRequests(root));
  const judgedBy = [...statesByRoot.values()].some((states) => states === null)
    ? "main_only"
    : "pull_requests";
  const removed: SweptConversation[] = [];
  const kept: KeptConversation[] = [];
  const judgments: Judgment[] = [];
  const stoppable: string[] = [];
  let stoppedBy: SweepOutcome["stoppedBy"] = null;
  for (const candidate of candidates) {
    const judged = await judge(
      effects,
      candidate,
      statesByRoot.get(candidate.repositoryRoot) ?? null,
      startedAt,
      options.isShown,
    );
    if (judged === null || candidate.worktree === null) continue;
    const { judgment, worktree } = judged;
    judgments.push(judgment);
    if (judgment.kind === "wait" && judgment.stoppable === true)
      stoppable.push(candidate.workspaceId);
    if (judgment.kind === "keep")
      kept.push({
        workspaceId: candidate.workspaceId,
        projectId: candidate.projectId,
        title: candidate.title,
        path: candidate.worktree,
        reason: judgment.reason,
        bytes: await effects.bytes(candidate.worktree),
      });
    if (judgment.kind !== "remove" || worktree === undefined) continue;
    if (removed.length >= options.limit) {
      stoppedBy = "limit";
      continue;
    }
    if (Date.now() >= options.deadline.getTime()) {
      stoppedBy = "deadline";
      continue;
    }
    const bytes = await effects.bytes(candidate.worktree);
    const swept: SweptConversation = {
      workspaceId: candidate.workspaceId,
      projectId: candidate.projectId,
      title: candidate.title,
      repositoryRoot: candidate.repositoryRoot,
      path: candidate.worktree,
      branch: candidate.branch,
      head: worktree.head,
      branchDeleted: false,
      bytes,
      workstream: null,
    };
    if (options.dryRun) {
      removed.push(swept);
      continue;
    }
    swept.workstream = await effects.keepWorkstream(candidate, candidate.worktree);
    const mark: RetiringMark = {
      path: swept.path,
      branch: swept.branch,
      head: swept.head,
      workstream: swept.workstream,
    };
    // Someone joined, opened, or looked at it since it was judged: it waits for the next sweep.
    const free = async () => !(await options.isShown(candidate.workspaceId));
    if (!(await effects.markRetiring(candidate, mark, options.now, free))) continue;
    swept.branchDeleted = (await effects.remove(candidate)).branchDeleted;
    // Reported before it is marked `retired`: a sweep that dies in between leaves a `retiring`
    // mark, and the next sweep reports the removal again, which the report keeps once.
    removed.push(swept);
    await options.onRemoved?.(swept);
    await effects.markRetired(candidate);
  }
  const next = nextCheckAt(judgments, startedAt);
  return {
    judgedBy,
    removed,
    kept,
    stoppedBy,
    nextCheckAt: next === null ? null : new Date(next).toISOString(),
    stoppable,
    waitingOnPullRequests: judgments.filter(
      (judgment) => judgment.kind === "wait" && judgment.outside === true,
    ).length,
  };
}
