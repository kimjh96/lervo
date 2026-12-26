import { listAgents } from "./agent-registry.js";
import { assertAgentRoleResolved } from "./agent-role-resolution.js";
import { assignmentAccessMode } from "./assignment-access-mode.js";
import {
  isConversationTaskType,
  MAXIMUM_WIDENED_ASSIGNMENT_BYTES,
} from "./assignment-path-bounds.js";

export { MAXIMUM_WIDENED_ASSIGNMENT_BYTES } from "./assignment-path-bounds.js";
import type { AssignmentPathRefusal, ChangedPathHolder } from "./assignment-path-conflict.js";
import {
  conversationLeaseCurrent,
  conversationLeaseRegenerable,
  regenerateConversationLease,
} from "./conversation-lease-regeneration.js";
import type { HeldChangeReview } from "./conversation-held-change-review.js";
import { readConversationPathHolders } from "./conversation-path-holders.js";
import { assignmentPath, listAssignments, readAssignmentState } from "./assignment-state.js";
import {
  leaseClaimedEvent,
  leaseNarrowedEvent,
  leaseRenewedEvent,
  leaseWidenedEvent,
  type ConversationLeaseEvent,
  type ConversationLeaseEventRecorder,
} from "./conversation-lease-events.js";
import {
  narrowConversationLease,
  type ConversationLeaseNarrowing,
} from "./conversation-lease-narrowing.js";
import {
  pathLimitRefusals,
  planConversationLeaseWidening,
  type ConversationClaimMode,
} from "./conversation-lease-widening-plan.js";
import type { WorkforceAssignment } from "./types.js";
import { acquireLock } from "./workforce-lock.js";
import { atomicWrite, workforceStateFits } from "./workforce-state-io.js";
import { fail, validAssignment } from "./workforce-state-validation.js";

/** A conversation lease runs 10 minutes from its last claim or renewal. */
export const CONVERSATION_LEASE_MS = 10 * 60_000;

/** A claim of held paths renews the lease once less than this remains. */
export const CONVERSATION_RENEWAL_THRESHOLD_MS = 5 * 60_000;

export interface ConversationClaimChunk {
  repositoryRoot: string;
  assignmentId: string;
  agentId: string;
  sessionId: string;
  /** Normalized, at most `MAXIMUM_CLAIM_PATHS_PER_CALL`. */
  paths: readonly string[];
  mode: ConversationClaimMode;
  claimantWorkspaceId?: string | null;
  changedPathHolders?: readonly ChangedPathHolder[];
  /** What the holders' worktrees showed before the lock, applied to the records read under it. */
  heldChangeReviews?: readonly HeldChangeReview[];
  now: Date;
  recordEvent: ConversationLeaseEventRecorder;
  /** Aborted when the claim's answer went out without it; a chunk not yet locked stops. */
  signal?: AbortSignal;
  /** Runs immediately before the scheduler lock is taken; throwing takes no lock. */
  beforeLock?: () => void;
  /**
   * Reacquires the lease under the next generation when it is the same lead's but expired (Lervo
   * ADE coordination, "Lease lifetime").
   */
  regenerate?: boolean;
  /**
   * A reconciliation's first chunk narrows the lease to the entries its changed paths overlap,
   * before it widens (Lervo ADE coordination, "How the lease narrows").
   */
  narrowing?: ConversationLeaseNarrowing;
}

export interface ConversationClaimOutcome {
  /** `deferred` when the event failed and the bytes were restored. */
  status: "widened" | "covered" | "refused" | "deferred";
  assignment: WorkforceAssignment;
  addedPaths: string[];
  refusals: AssignmentPathRefusal[];
  leaseRenewed: boolean;
  /** Whether the lease was reacquired under the next generation before the widening. */
  leaseRegenerated: boolean;
  /** The stale lease's paths a regeneration gave up because another holder took them meanwhile. */
  droppedPaths: string[];
  /** The entries a narrowing released because the generation no longer changes them. */
  releasedPaths: string[];
}

/**
 * One scheduler lock hold: reread, judge, and widen or renew the lease for one chunk of paths.
 * Other conversations' changed and sealed paths are read under the lock unless the caller passed
 * them. A lead whose lease expired reacquires it first when `regenerate` allows, in the same hold;
 * a reconciliation then narrows the lease, and the widening judges against the result.
 */
export async function claimConversationChunk(
  input: ConversationClaimChunk,
): Promise<ConversationClaimOutcome> {
  const target = await assignmentPath(input.repositoryRoot, input.assignmentId);
  input.signal?.throwIfAborted();
  input.beforeLock?.();
  const release = await acquireLock(target.lockPath, input.now);
  try {
    const stored = await readAssignmentState(input.repositoryRoot, input.assignmentId);
    let { value: assignment, source: before } = stored;
    const storedRevision = assignment.revision;
    assertConversationLeaseHolder(assignment, input);
    const agent = (await listAgents(input.repositoryRoot)).find(
      (item) => item.agentId === input.agentId,
    );
    if (agent === undefined || agent.status !== "active")
      fail(
        // Only resuming lifts a suspension; a retired or missing agent is a stale lifecycle.
        agent?.status === "suspended" ? "agent_suspended" : "agent_state_conflict",
        "Only an active agent can widen its conversation lease.",
      );
    assertAgentRoleResolved(agent);
    const assignments = await listAssignments(input.repositoryRoot);
    const judged = {
      responsibilityPaths: agent.responsibilityPaths,
      assignments,
      now: input.now,
      changedPathHolders:
        input.changedPathHolders ??
        (await readConversationPathHolders({
          repositoryRoot: input.repositoryRoot,
          workforceDirectory: target.workforceDirectory,
          claimantConversationId: input.claimantWorkspaceId ?? null,
          claimantAgentId: input.claimantWorkspaceId === undefined ? null : input.agentId,
          assignments,
          now: input.now,
          ...(input.heldChangeReviews === undefined
            ? {}
            : { heldChangeReviews: input.heldChangeReviews }),
        })),
      ...(input.claimantWorkspaceId === undefined
        ? {}
        : { claimantWorkspaceId: input.claimantWorkspaceId }),
    };
    let droppedPaths: string[] | null = null;
    if (!conversationLeaseCurrent(assignment, input, input.now)) {
      const regenerated = regenerateConversationLease({
        ...judged,
        assignment,
        claimant: input,
        leaseMs: CONVERSATION_LEASE_MS,
      });
      const event = leaseClaimedEvent(regenerated.assignment);
      if (
        !(await commitConversationLease(target.path, before, regenerated.assignment, event, input))
      )
        return { ...unchangedOutcome(assignment, []), status: "deferred" };
      assignment = regenerated.assignment;
      before = serialized(assignment);
      droppedPaths = regenerated.droppedPaths;
    }
    let releasedPaths: string[] = [];
    const narrowed =
      input.narrowing === undefined
        ? null
        : narrowConversationLease({
            assignment,
            narrowing: input.narrowing,
            storedRevision,
            now: input.now,
          });
    if (narrowed !== null) {
      if (!validAssignment(narrowed.assignment, assignment.projectId))
        fail("assignment_invalid", "The narrowed conversation assignment is invalid.");
      // A failed narrowing event restores the bytes; the lease keeps its entries until next time.
      const event = leaseNarrowedEvent(assignment, narrowed.assignment);
      if (await commitConversationLease(target.path, before, narrowed.assignment, event, input)) {
        assignment = narrowed.assignment;
        before = serialized(assignment);
        releasedPaths = narrowed.releasedPaths;
      }
    }
    const outcome = {
      ...(await widenOrRenew(target.path, before, assignment, judged, input)),
      releasedPaths,
    };
    return droppedPaths === null ? outcome : { ...outcome, leaseRegenerated: true, droppedPaths };
  } finally {
    await release();
  }
}

function unchangedOutcome(
  assignment: WorkforceAssignment,
  refusals: AssignmentPathRefusal[],
): Omit<ConversationClaimOutcome, "status"> {
  return {
    assignment,
    addedPaths: [],
    refusals,
    leaseRenewed: false,
    leaseRegenerated: false,
    droppedPaths: [],
    releasedPaths: [],
  };
}

/** Under the lock, with the lease current: widens it by the chunk's claimable paths, or renews it. */
async function widenOrRenew(
  path: string,
  before: string,
  assignment: WorkforceAssignment,
  judged: Omit<
    Parameters<typeof planConversationLeaseWidening>[0],
    "assignment" | "paths" | "mode"
  >,
  input: ConversationClaimChunk,
): Promise<Omit<ConversationClaimOutcome, "releasedPaths">> {
  const plan = planConversationLeaseWidening({
    ...judged,
    assignment,
    paths: input.paths,
    mode: input.mode,
  });
  const unchanged = unchangedOutcome(assignment, plan.refusals);
  if (plan.entries === null) {
    if (plan.refusals.length !== 0) return { ...unchanged, status: "refused" };
    const renewed = renewedAssignment(assignment, input.now);
    if (renewed === null) return { ...unchanged, status: "covered" };
    const committed = await commitConversationLease(
      path,
      before,
      renewed,
      leaseRenewedEvent(renewed),
      input,
    );
    return committed
      ? { ...unchanged, assignment: renewed, status: "covered", leaseRenewed: true }
      : { ...unchanged, status: "deferred" };
  }
  const next = widenedAssignment(assignment, plan.entries, input.now);
  if (!workforceStateFits(serialized(next), MAXIMUM_WIDENED_ASSIGNMENT_BYTES))
    return {
      ...unchanged,
      status: "refused",
      refusals: [...plan.refusals, ...pathLimitRefusals(plan.claimedPaths)],
    };
  if (!validAssignment(next, assignment.projectId))
    fail("assignment_invalid", "The widened conversation assignment is invalid.");
  const cause = input.mode === "request" ? "claim" : "reconcile";
  const event = leaseWidenedEvent(assignment, next, cause);
  return (await commitConversationLease(path, before, next, event, input))
    ? { ...unchanged, status: "widened", assignment: next, addedPaths: plan.claimedPaths }
    : { ...unchanged, status: "deferred" };
}

function assertConversationLeaseHolder(
  assignment: WorkforceAssignment,
  input: ConversationClaimChunk,
): void {
  if (!isConversationTaskType(assignment.taskType) || assignmentAccessMode(assignment) !== "write")
    fail("assignment_invalid", "Only a writing conversation assignment widens its lease.");
  if (
    !conversationLeaseCurrent(assignment, input, input.now) &&
    !(input.regenerate === true && conversationLeaseRegenerable(assignment, input, input.now))
  )
    fail(
      "assignment_lease_conflict",
      "The conversation lease is absent, expired, or held by another agent or session.",
    );
}

function serialized(assignment: WorkforceAssignment): string {
  return `${JSON.stringify(assignment, null, 2)}\n`;
}

/**
 * Writes the next record and records its event; a failed event restores the previous bytes, so the
 * transition never commits without it. Returns whether it committed.
 */
export async function commitConversationLease(
  path: string,
  before: string,
  next: WorkforceAssignment,
  event: ConversationLeaseEvent,
  input: Pick<ConversationClaimChunk, "recordEvent">,
): Promise<boolean> {
  await atomicWrite(path, serialized(next));
  try {
    await input.recordEvent(event);
    return true;
  } catch {
    await atomicWrite(path, before);
    return false;
  }
}

/** The lease moved to 10 minutes from now when less than 5 remain, or null when it has enough. */
function renewedAssignment(assignment: WorkforceAssignment, now: Date): WorkforceAssignment | null {
  const lease = assignment.lease!;
  if (Date.parse(lease.expiresAt) - now.getTime() >= CONVERSATION_RENEWAL_THRESHOLD_MS) return null;
  // A renewal keeps the revision, as `renewAssignmentLease` does, so a responsibility binding holds.
  return {
    ...assignment,
    lease: { ...lease, expiresAt: new Date(now.getTime() + CONVERSATION_LEASE_MS).toISOString() },
    updatedAt: now.toISOString(),
  };
}

function widenedAssignment(
  assignment: WorkforceAssignment,
  entries: string[],
  now: Date,
): WorkforceAssignment {
  const lease = assignment.lease!;
  // A renewal may already run past 10 minutes; a claim never shortens the lease.
  const expiresAt = Math.max(Date.parse(lease.expiresAt), now.getTime() + CONVERSATION_LEASE_MS);
  return {
    ...assignment,
    expectedPaths: entries,
    lease: { ...lease, expiresAt: new Date(expiresAt).toISOString() },
    revision: assignment.revision + 1,
    updatedAt: now.toISOString(),
  };
}
