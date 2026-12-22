// `workspace.retire` and `lervo workspace retire`: removes a hosted workspace its user is done
// with (Lervo ADE sessions, "Retiring a workspace"). Retiring never loses work: it refuses a
// worktree that a process still uses, one that holds what Lervo cannot keep, and one that holds
// changes unless its owner removes it with them, when it first keeps a bounded copy of them. What
// Git ignores is kept as the close of a finished conversation keeps it (ADR-0867). It deletes the
// branch only when Lervo created it and the default branch or its upstream already holds its changes.
import type { WorkspaceRetireResult } from "@lervo/session-host-contract";

import { CommandFailure, errorCode } from "./command-error-output.js";
import type { ConversationRetirementEffects } from "./conversation-retirement-effects.js";
import type { HostedPlace } from "./hosted-launch-records.js";
import {
  assertNotOpen,
  type Closing,
  explain,
  keptBecause,
  removeOrLeave,
} from "./hosted-workspace-close-removal.js";
import {
  assertRemovable,
  hasChanges,
  type OwnerRemovalEffects,
  partlyRemoved,
  removeForOwner,
} from "./hosted-workspace-owner-removal.js";
import { assertLeft } from "./hosted-workspace-leave.js";
import type { KeptChanges } from "./retired-workspace-changes.js";

/** Branches Lervo creates for hosted workspaces; retiring never deletes any other branch. */
export const HOSTED_BRANCH = /^lervo\/[a-z0-9]+(?:-[a-z0-9]+)*-[a-f0-9]{6}$/u;

/** What retiring reads and changes, so tests can run it without Git or a process table. */
export interface WorkspaceRetireEffects extends OwnerRemovalEffects {
  latestLaunch(workspaceId: string): Promise<HostedPlace | null>;
  sessionsOf(workspaceId: string): Promise<string[]>;
  /** The member workspaces of the conversation, by their own workspace IDs (ADR-0661). */
  membersOf(workspaceId: string): Promise<string[]>;
  repositoryRoot(projectId: string): Promise<string | null>;
  /** The worktree Lervo made for the branch; never another folder that has it checked out. */
  worktreeOf(root: string, branch: string): Promise<string | null>;
  /** Folders made for the branch, or with it checked out, that stand where Lervo makes none. */
  worktreesElsewhere(root: string, branch: string): Promise<string[]>;
  branchExists(root: string, branch: string): Promise<boolean>;
  /** Whether a worktree has the branch checked out, so Git deletes it for nobody. */
  branchCheckedOut(root: string, branch: string): Promise<boolean>;
  /**
   * Whether the default branch, or its upstream, already holds every change of `branch`: the tip
   * is in one of them, or every commit beyond the upstream copies a patch one of them holds.
   */
  branchMerged(root: string, branch: string): Promise<boolean>;
  deleteBranch(root: string, branch: string): Promise<void>;
  removeSessionSettings(sessionIds: readonly string[]): Promise<void>;
  /** Marks the workspace's launch records retired, so they leave first past the records' bound. */
  markRetired(workspaceId: string): Promise<void>;
  /** The conversation's coordination: its lease, generation records, and changed paths. */
  conversation: ConversationRetirementEffects;
}

export interface WorkspaceRetireOptions {
  /** Whether the owner chose to remove the workspace with its changes, keeping a copy of them. */
  discardChanges?: boolean;
  /**
   * The interface closes a finished sub-conversation, not the owner: everything is checked first,
   * and once more right before each worktree is removed (ADR-0700).
   */
  finished?: boolean;
  /**
   * The conversation closed already, and only worktrees it left are tried again (ADR-0703). A
   * refusal then changes nothing of the report, so the conversation stays listed as closed and is
   * tried again at the next start.
   */
  again?: boolean;
  /** How long to wait for processes to leave the worktree; tests shorten it. */
  leaveWaitMs?: number;
}

/**
 * The worktree Lervo made for a workspace, also when its branch moved. Refuses when the
 * conversation last worked in a folder that stands elsewhere: it may be somebody's own, so it is
 * named and never removed.
 */
async function worktreeOf(
  effects: WorkspaceRetireEffects,
  root: string,
  launch: HostedPlace,
): Promise<string | null> {
  const made = await effects.worktreeOf(root, launch.branch);
  if (made !== null) return made;
  const { workspaceId } = launch;
  const elsewhere = await effects.conversation.worktreeOf(root, workspaceId);
  if (elsewhere === null) return null;
  throw new CommandFailure(
    "workspace_worktree_unresolved",
    `The conversation last worked in ${elsewhere}, which is not where Lervo makes its worktree, so that folder stays. Remove that folder yourself, then retry.`,
    { workspaceId, path: elsewhere },
  );
}

/** Looks at the whole conversation, every member's worktree included, before anything is removed. */
async function lookAtEach(
  effects: WorkspaceRetireEffects,
  root: string,
  workspaceIds: Iterable<string>,
  waitMs: number | undefined,
  look: (workspaceId: string, worktree: string) => Promise<unknown>,
): Promise<void> {
  for (const workspaceId of workspaceIds) {
    await effects.conversation.assertRetirable(root, workspaceId);
    const own = await effects.latestLaunch(workspaceId);
    const worktree = own === null ? null : await worktreeOf(effects, root, own);
    if (worktree === null) continue;
    await assertLeft(effects, worktree, workspaceId, waitMs);
    await look(workspaceId, worktree);
  }
}

/** The conversation and its members, which leave before it. */
async function workspacesOf(effects: WorkspaceRetireEffects, workspaceId: string) {
  return new Set([...(await effects.membersOf(workspaceId)), workspaceId]);
}

/** Refuses to close the conversation while work in any of its worktrees goes on. */
async function assertClosable(
  effects: WorkspaceRetireEffects,
  root: string,
  closing: Closing,
  waitMs: number | undefined,
): Promise<void> {
  await closing.assertDone();
  const all = await workspacesOf(effects, closing.launch.workspaceId);
  await lookAtEach(effects, root, all, waitMs, async (_workspaceId, worktree) =>
    assertNotOpen(closing, worktree, await effects.closing.state(worktree)),
  );
}

/** Closes a finished conversation, or leaves it open and says why. */
async function closeConversation(
  workspaceId: string,
  effects: WorkspaceRetireEffects,
  options: WorkspaceRetireOptions,
): Promise<WorkspaceRetireResult> {
  const { launch, root } = await locate(workspaceId, effects);
  const own = await effects.worktreeOf(root, launch.branch);
  const title = await effects.closing.title(launch, own);
  const assertDone = () => effects.closing.assertFinished(root, launch);
  const closing = { launch, title, assertDone };
  try {
    await assertClosable(effects, root, closing, options.leaveWaitMs);
    await effects.closing.keepWords(root, launch, title);
    // What the owner may discard is never discarded here.
    const kept = { ...options, discardChanges: false };
    return await removeWorkspace(workspaceId, effects, kept, closing);
  } catch (error) {
    if (options.again !== true) await explain(effects, closing, own, error).catch(() => undefined);
    throw error;
  }
}

/** A place no session works in any more, with its worktree. */
export interface UnusedPlace {
  readonly place: HostedPlace;
  readonly worktree: string;
}

/**
 * Closes one place its agent left, as a finished conversation closes: the same looks, what brings
 * it back for as long, and the same reasons to leave it. The conversation it belongs to stays as
 * it is. `assertUnused` refuses with `place_in_use` once a session works there again.
 */
export async function closeUnusedPlace(
  { place, worktree }: UnusedPlace,
  effects: WorkspaceRetireEffects,
  assertUnused: () => Promise<void>,
  options: Pick<WorkspaceRetireOptions, "leaveWaitMs"> = {},
): Promise<WorkspaceRetireResult> {
  // Only this place and this worktree, also when no launch record names it any more, or another
  // worktree has its branch checked out.
  const own: WorkspaceRetireEffects = {
    ...effects,
    latestLaunch: async () => place,
    membersOf: async () => [],
    worktreeOf: async () => worktree,
  };
  const { root } = await locate(place.workspaceId, own);
  const title = await effects.closing.title(place, worktree);
  const agentLeft = true as const;
  const closing = { launch: place, title, agentLeft, assertDone: assertUnused };
  try {
    await assertClosable(own, root, closing, options.leaveWaitMs);
    return await removeWorkspace(place.workspaceId, own, options, closing);
  } catch (error) {
    // Listed as a worktree that was left, so it leaves the list once it is gone.
    if (errorCode(error) !== "place_in_use" && errorCode(error) !== "work_not_handed_on")
      await effects.closing
        .kept(place, { path: worktree, title, closed: true, agentLeft, reason: keptBecause(error) })
        .catch(() => undefined);
    throw error;
  }
}

/** The conversation is gone; where its work goes must not be lost with it. */
async function handOn(
  effects: WorkspaceRetireEffects,
  root: string,
  launch: HostedPlace,
  finished: boolean,
): Promise<void> {
  const { workspaceId } = launch;
  await effects.closing.leave(root, launch, finished).catch(() => {
    throw new CommandFailure(
      "work_not_handed_on",
      "The workspace is removed, but Lervo could not hand its work on. The owner's list shows the work that waits; remove the workspace again to retry.",
      { workspaceId },
    );
  });
}

async function locate(workspaceId: string, effects: WorkspaceRetireEffects) {
  const launch = await effects.latestLaunch(workspaceId);
  const root = launch === null ? null : await effects.repositoryRoot(launch.projectId);
  if (launch === null || root === null)
    throw new CommandFailure(
      "workspace_not_found",
      "No hosted workspace with that ID was prepared in a registered repository on this host.",
      { workspaceId },
    );
  return { launch, root };
}

export async function retireHostedWorkspace(
  workspaceId: string,
  effects: WorkspaceRetireEffects,
  options: WorkspaceRetireOptions = {},
): Promise<WorkspaceRetireResult> {
  return options.finished === true
    ? closeConversation(workspaceId, effects, options)
    : removeConversation(workspaceId, effects, options);
}

/**
 * Removes a conversation its owner chose to remove. Every worktree is looked at before the first
 * goes, so one that cannot go keeps the others (ADR-0884). What stops it later names what went.
 */
async function removeConversation(
  workspaceId: string,
  effects: WorkspaceRetireEffects,
  options: WorkspaceRetireOptions,
): Promise<WorkspaceRetireResult> {
  const { root } = await locate(workspaceId, effects);
  const all = await workspacesOf(effects, workspaceId);
  // One worktree alone is looked at right before it goes anyway.
  if (all.size > 1)
    await lookAtEach(effects, root, all, options.leaveWaitMs, (id, worktree) =>
      assertRemovable(effects, id, worktree, options.discardChanges === true),
    );
  const removed: string[] = [];
  const noting: WorkspaceRetireEffects = {
    ...effects,
    async removeWorktree(from, worktree, force) {
      await effects.removeWorktree(from, worktree, force);
      removed.push(worktree);
    },
  };
  try {
    return await removeWorkspace(workspaceId, noting, options, null);
  } catch (error) {
    // That one says itself that the workspace is gone.
    if (removed.length === 0 || errorCode(error) === "work_not_handed_on") throw error;
    throw partlyRemoved(workspaceId, removed, error);
  }
}

async function removeWorkspace(
  workspaceId: string,
  effects: WorkspaceRetireEffects,
  options: WorkspaceRetireOptions,
  closing: Closing | null,
): Promise<WorkspaceRetireResult> {
  const { launch, root } = await locate(workspaceId, effects);
  await effects.conversation.assertRetirable(root, workspaceId);
  // Each member's workspace leaves with its conversation, by the same rules, before it; the first
  // that refuses stops the retire with its own code (ADR-0661).
  const left: NonNullable<WorkspaceRetireResult["leftWorktrees"]> = [];
  for (const joined of await effects.membersOf(workspaceId)) {
    if (joined === workspaceId) continue;
    left.push(...((await removeWorkspace(joined, effects, options, closing)).leftWorktrees ?? []));
  }
  const worktree = await worktreeOf(effects, root, launch);
  let keptChanges: KeptChanges | undefined;
  let outcome: WorkspaceRetireResult["worktree"] = "absent";
  if (worktree !== null) {
    await assertLeft(effects, worktree, workspaceId, options.leaveWaitMs);
    if (closing === null) {
      const discard = options.discardChanges === true;
      keptChanges = await removeForOwner(effects, root, launch, worktree, discard);
      outcome = "removed";
    } else {
      if (await effects.hasChanges(worktree)) throw hasChanges(workspaceId);
      outcome = await removeOrLeave(effects, root, closing, { workspaceId, worktree });
    }
  }
  let branch: WorkspaceRetireResult["branch"] = outcome === "kept" ? "kept" : "absent";
  // A worktree that was left keeps its branch, and its records until it is gone. Others may push to
  // that branch, because a closed conversation holds none.
  if (outcome !== "kept") {
    await effects.conversation.retire(root, workspaceId);
    if (await effects.branchExists(root, launch.branch)) {
      const removable =
        HOSTED_BRANCH.test(launch.branch) &&
        !(await effects.branchCheckedOut(root, launch.branch)) &&
        (await effects.branchMerged(root, launch.branch));
      if (removable) await effects.deleteBranch(root, launch.branch);
      branch = removable ? "deleted" : "kept";
    }
  }
  for (const path of await effects.worktreesElsewhere(root, launch.branch))
    left.push({ workspaceId, path });
  await effects.removeSessionSettings(await effects.sessionsOf(workspaceId));
  await effects.markRetired(workspaceId);
  if (launch.room === undefined) {
    if (closing !== null) await effects.closing.notOpen(launch);
    await handOn(effects, root, launch, closing !== null);
  }
  return {
    workspaceId,
    worktree: outcome,
    branch,
    ...(keptChanges === undefined
      ? {}
      : { keptChanges: { ref: keptChanges.ref, restore: keptChanges.restore } }),
    ...(left.length === 0 ? {} : { leftWorktrees: left }),
  };
}
