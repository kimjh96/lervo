// Reconciliation (Lervo ADE coordination, "Reconciliation"): the paths a conversation's
// generation changed since its base are recorded as the generation's changed paths, and those
// still uncommitted hold them for every other claim (ADR-0679). The lease narrows to the
// uncommitted ones, and their conflict-free part outside the lease is claimed in one transition.
// Each conflict is reported with its holder.
import {
  conversationLeaseHolderWorkspaceIds,
  heldUncommittedPaths,
  listWorkspaces,
  newestConversationWorkspace,
  readAssignment,
  readOrCreateClaimPathKey,
  recordConversationChangedPaths,
  widenConversationLease,
  type AgentWorkspace,
  type RecordedClaimRefusal,
} from "@lervo/agent-workforce";
import { openProjectStorage } from "@lervo/project-storage";

import { listCheckoutChangedPaths } from "./checkout-changed-paths.js";
import type { ClaimHolder } from "./claim-contract.js";
import { claimWriterSessionId, type ClaimingConversation } from "./claim-conversation.js";
import { CLAIM_STORE_BUSY_MS, deferralCode, guardBeforeLock } from "./claim-deferral.js";
import { resolveClaimHolder } from "./claim-holder.js";
import { groupPaths, refusalGroups } from "./claim-refusal-groups.js";
import { reviewHeldChanges } from "./held-change-review.js";
import { reconciliationSteps, type ReconciliationSteps } from "./reconciliation-steps.js";
import {
  conversationLeaseEventRecorder,
  conversationLeaseEventsWritable,
} from "./conversation-lease-events.js";

/** One holder's conflict with the generation's changed paths. */
export interface ReconciliationConflict {
  readonly code: string;
  readonly paths: readonly string[];
  readonly holder: ClaimHolder | null;
}

export type ConversationReconciliation =
  | {
      readonly status: "reconciled";
      /** How many claimable paths the generation changed, committed or not. */
      readonly changedPathCount: number;
      readonly claimedPaths: readonly string[];
      readonly conflicts: readonly ReconciliationConflict[];
      /**
       * The changes, or their uncommitted part, fit no bound: the generation holds top-level
       * entries and claims nothing, so no path was judged and no pending claim settles.
       */
      readonly overflow: boolean;
      /** The lead reacquired the lease under the next generation first. */
      readonly leaseRegenerated: boolean;
      /** The lease entries the turn's end released, because the generation no longer changes them. */
      readonly releasedPaths: readonly string[];
      /** The entries the generation's uncommitted changes hold, as recorded. */
      readonly uncommittedPaths: readonly string[];
    }
  /** Nothing to reconcile: coordination is inactive, or the generation is no longer open. */
  | { readonly status: "skipped"; readonly code: string }
  /**
   * Lervo could not reconcile now; the next reconciliation catches up. The uncommitted paths are
   * the listing's, when it finished before the failure.
   */
  | {
      readonly status: "deferred";
      readonly code: string;
      readonly uncommittedPaths?: readonly string[];
    };

/** The states in which a generation's checkout still changes. */
const OPEN_STATES = new Set<AgentWorkspace["state"]>(["ready", "active", "paused"]);

/** What reconciliation reads besides the workforce; replaced in tests. */
export interface ReconciliationPorts {
  changedPaths: typeof listCheckoutChangedPaths;
}

const defaultPorts: ReconciliationPorts = { changedPaths: listCheckoutChangedPaths };

export interface ReconcileConversationInput {
  readonly conversation: ClaimingConversation;
  /**
   * Refusals already recorded for this session and these paths, such as this turn's hook refusals
   * and an earlier `Stop`'s conflicts, which record no event again.
   */
  readonly recordedRefusals: readonly RecordedClaimRefusal[];
  /** On the `performance.now()` clock: no scheduler lock is taken within 500 ms of it. */
  readonly deadline: number;
  readonly signal?: AbortSignal;
  readonly now?: Date;
  readonly ports?: ReconciliationPorts;
  /** How each operation is timed and bounded; by default untimed, and bounded by `deadline`. */
  readonly steps?: ReconciliationSteps;
}

type ChangedPaths = NonNullable<Awaited<ReturnType<typeof listCheckoutChangedPaths>>>;

async function conflictsOf(
  repositoryRoot: string,
  refusals: Parameters<typeof refusalGroups>[0],
  workspaces: readonly AgentWorkspace[],
): Promise<ReconciliationConflict[]> {
  return Promise.all(
    refusalGroups(refusals).map(async (group) => ({
      code: group[0]!.code,
      paths: groupPaths(group),
      holder: await resolveClaimHolder({ repositoryRoot, refusal: group[0]!, workspaces }),
    })),
  );
}

/**
 * Reconciles the conversation's newest generation: lists what its checkout changed since the
 * generation's base and what of it is uncommitted, records both on the generation, narrows the
 * lease to the entries the uncommitted paths overlap (`assignment.lease.narrowed`), and claims
 * their conflict-free part under the scheduler lock (`assignment.lease.widened` with `cause:
 * reconcile`). A committed path is neither judged nor claimed (ADR-0679). A lead whose lease expired, or which
 * another of its sessions holds, reacquires it first; a lease with less than 5 minutes left
 * renews even when nothing new is claimed. Each conflict records `assignment.claim.refused` once.
 * It never throws: a failure defers to the next reconciliation.
 */
export async function reconcileConversationCheckout(
  input: ReconcileConversationInput,
): Promise<ConversationReconciliation> {
  const steps = input.steps ?? reconciliationSteps(input.deadline);
  try {
    const listing = await steps.read("reconciliation_listing", () => listGeneration(input));
    if (listing.status !== "listed") return listing;
    // What waits on a check that failed past the listing is known, so the turn's end can name it.
    const listed = { uncommittedPaths: listing.changed.uncommittedPaths };
    return await claimChanges(input, input.now ?? new Date(), steps, listing).catch(
      (error: unknown) => ({ status: "deferred", code: deferralCode(error), ...listed }),
    );
  } catch (error) {
    return { status: "deferred", code: deferralCode(error) };
  }
}

interface GenerationListing {
  readonly status: "listed";
  readonly generation: AgentWorkspace;
  readonly assignment: Awaited<ReturnType<typeof readAssignment>>;
  readonly workspaces: readonly AgentWorkspace[];
  readonly changed: ChangedPaths;
}

/** The generation's records, and what its checkout changed since the generation's base. */
async function listGeneration(
  input: ReconcileConversationInput,
): Promise<GenerationListing | Exclude<ConversationReconciliation, { status: "reconciled" }>> {
  const { conversation } = input;
  const { repositoryRoot } = conversation;
  const workspaces = await listWorkspaces(repositoryRoot);
  const generation = newestConversationWorkspace(workspaces, conversation.workspaceId);
  if (generation === null || generation.assignmentId !== conversation.assignmentId)
    return { status: "skipped", code: "workspace_not_found" };
  if (!OPEN_STATES.has(generation.state)) return { status: "skipped", code: "workspace_not_open" };
  // Read before Git lists the changes: a claim that widens the lease after this may write a path
  // the listing misses, so its revision keeps the lease from narrowing this time.
  const assignment = await readAssignment(repositoryRoot, conversation.assignmentId);
  const changed = await (input.ports ?? defaultPorts).changedPaths(conversation.worktree, {
    baseCommit: generation.baseCommit,
    integrationTargetDigest: generation.integrationTargetDigest,
    deadline: input.deadline,
  });
  if (changed === null) return { status: "deferred", code: "reconcile_unavailable" };
  return { status: "listed", generation, assignment, workspaces, changed };
}

/**
 * Records the generation's changes and claims what of them is uncommitted: the record and the
 * lease are each one step, started only before the deadline.
 */
async function claimChanges(
  input: ReconcileConversationInput,
  now: Date,
  steps: ReconciliationSteps,
  { generation, assignment, workspaces, changed }: GenerationListing,
): Promise<ConversationReconciliation> {
  const { repositoryRoot } = input.conversation;
  const storage = await steps.write("reconciliation_record", () =>
    openProjectStorage(repositoryRoot, { busyTimeoutMs: CLAIM_STORE_BUSY_MS }),
  );
  try {
    if (!conversationLeaseEventsWritable(storage))
      return { status: "skipped", code: "coordination_inactive" };
    const recorded = await steps.write("reconciliation_record", () =>
      recordChanges(input, now, generation, workspaces, changed),
    );
    return await steps.write("reconciliation_lease", () =>
      claimHeldPaths(input, now, storage, assignment, workspaces, recorded),
    );
  } finally {
    await storage.close();
  }
}

/** The generation's changes as recorded, and the other holders' changes reviewed (#811). */
async function recordChanges(
  input: ReconcileConversationInput,
  now: Date,
  generation: AgentWorkspace,
  workspaces: readonly AgentWorkspace[],
  changed: ChangedPaths,
) {
  const { conversation } = input;
  const { repositoryRoot } = conversation;
  const recorded = await recordConversationChangedPaths({
    repositoryRoot,
    workspace: generation,
    changedPaths: changed.paths,
    uncommittedPaths: changed.uncommittedPaths,
    measuredFrom: changed.measuredFrom,
    workspaces,
    now,
  });
  // Only uncommitted paths hold, so only they are claimed and kept in the lease (ADR-0679). A
  // set past its bound holds only top-level entries and cannot tell what still changes.
  const held = heldUncommittedPaths(recorded);
  const judged = !recorded.overflow && !held.overflow;
  // Other holders' worktrees are looked at before the lock, as a claim does (#811).
  const heldChangeReviews = judged
    ? await reviewHeldChanges({
        repositoryRoot,
        claimantConversationId: conversation.workspaceId,
        claimantAgentId: conversation.agentId,
        paths: held.paths,
        deadline: input.deadline,
        now,
      })
    : [];
  return {
    changedPathCount: recorded.changedPathCount,
    uncommittedPaths: changed.uncommittedPaths,
    held,
    judged,
    heldChangeReviews,
  };
}

/** Narrows and widens the lease under the scheduler lock, and names each conflict's holder. */
async function claimHeldPaths(
  input: ReconcileConversationInput,
  now: Date,
  storage: Awaited<ReturnType<typeof openProjectStorage>>,
  assignment: Awaited<ReturnType<typeof readAssignment>>,
  workspaces: readonly AgentWorkspace[],
  recorded: Awaited<ReturnType<typeof recordChanges>>,
): Promise<ConversationReconciliation> {
  const { conversation } = input;
  const { repositoryRoot } = conversation;
  const { held, judged } = recorded;
  const result = await widenConversationLease({
    repositoryRoot,
    assignmentId: conversation.assignmentId,
    agentId: conversation.agentId,
    // The lead's live lease keeps its writer session; only an expired one is reacquired.
    sessionId: claimWriterSessionId(conversation, assignment.lease, now),
    paths: judged ? held.paths : [],
    mode: "reconcile",
    claimantWorkspaceId: conversation.workspaceId,
    heldChangeReviews: recorded.heldChangeReviews,
    regenerate: true,
    ...(judged ? { narrowing: { changedPaths: held.paths, revision: assignment.revision } } : {}),
    leaseHolderWorkspaceIds: conversationLeaseHolderWorkspaceIds(workspaces),
    recordedRefusals: input.recordedRefusals,
    claimPathKey: await readOrCreateClaimPathKey(repositoryRoot),
    recordEvent: conversationLeaseEventRecorder(storage),
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    beforeLock: guardBeforeLock(input),
    now,
  });
  if (result.status === "deferred")
    return {
      status: "deferred",
      code: "claim_deferred",
      uncommittedPaths: recorded.uncommittedPaths,
    };
  return {
    status: "reconciled",
    changedPathCount: recorded.changedPathCount,
    claimedPaths: result.addedPaths,
    conflicts: await conflictsOf(repositoryRoot, result.refusals, workspaces),
    overflow: !judged,
    leaseRegenerated: result.leaseRegenerated,
    releasedPaths: result.releasedPaths,
    uncommittedPaths: held.paths,
  };
}
