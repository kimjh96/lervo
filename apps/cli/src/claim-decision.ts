// The core's claim decision (Lervo ADE coordination, "The claim contract"): a branch another
// conversation holds refuses first; a write inside the conversation's own lease answers at once;
// a new path widens the lease under the scheduler lock; a conflict denies with the holder and the
// message; any failure defers to the turn's end.
import {
  conversationLeaseCovers,
  conversationLeaseHolderWorkspaceIds,
  listWorkspaces,
  readAssignment,
  readOrCreateClaimPathKey,
  recordConversationClaimRefusals,
  widenConversationLease,
  type AgentWorkspace,
  type AssignmentPathRefusal,
} from "@lervo/agent-workforce";
import { openProjectStorage } from "@lervo/project-storage";
import { withProcessCostScope as step } from "@lervo/repository-knowledge";

import { decideBranchClaim } from "./branch-claim.js";
import {
  type ClaimDecision,
  type ClaimRefusalGroup,
  type WriteClaimRequest,
} from "./claim-contract.js";
import { claimWriterSessionId, type ClaimingConversation } from "./claim-conversation.js";
import { CLAIM_STORE_BUSY_MS, deferredBy, guardBeforeLock } from "./claim-deferral.js";
import { holderConversationId, resolveClaimHolder } from "./claim-holder.js";
import { claimRefusalMessage } from "./claim-message.js";
import { reviewHeldChanges } from "./held-change-review.js";
import { groupHeldPaths, groupPaths, refusalGroups } from "./claim-refusal-groups.js";
import { shellWordsOf, withShellWords } from "./claim-shell-words.js";
import {
  locateClaimTargets,
  unignoredClaimPaths,
  type LocatedClaimTargets,
} from "./claim-targets.js";
import {
  conversationLeaseEventRecorder,
  conversationLeaseEventsWritable,
} from "./conversation-lease-events.js";
import { turnRefusals } from "./claim-turn-refusals.js";

const ALLOW: ClaimDecision = { decision: "allow" };

type ConversationClaimRequest = WriteClaimRequest<ClaimingConversation>;

function requestTurnRefusals(request: ConversationClaimRequest) {
  const { session } = request;
  return turnRefusals(session.repositoryRoot, session.provider, request.providerSessionId);
}

/** The detection an event names: a file tool's input, or a command's targets. */
function detectionOf(request: ConversationClaimRequest): "tool" | "shell" {
  return request.intent.toolClass === "shell" ? "shell" : "tool";
}

/** A group's held paths as an optional field: absent when the holder holds exactly its paths. */
function heldPathsField(group: readonly AssignmentPathRefusal[]) {
  const heldPaths = groupHeldPaths(group);
  return heldPaths === undefined ? {} : { heldPaths };
}

/**
 * A denial named for the first refusal's code and holder, with every path that holder refused.
 * The write stops for every refusal, since one request claims all or none, and the claim log keeps
 * each other holder's group too, so the turn records one refusal event per holder.
 */
async function denial(
  repositoryRoot: string,
  refusals: readonly AssignmentPathRefusal[],
  workspaces: readonly AgentWorkspace[],
  shellWords: readonly string[],
): Promise<ClaimDecision> {
  const [named, ...others] = refusalGroups(refusals);
  const first = named![0]!;
  const paths = groupPaths(named!);
  const held = heldPathsField(named!);
  const holder = await resolveClaimHolder({ repositoryRoot, refusal: first, workspaces });
  return {
    decision: "deny",
    code: first.code,
    paths,
    ...held,
    holder,
    message: withShellWords(
      claimRefusalMessage({ code: first.code, paths, ...held, holder }),
      shellWords,
    ),
    ...(others.length === 0 ? {} : { otherRefusals: await Promise.all(others.map(otherRefusal)) }),
  };
}

/** A holder's refusal the message does not name, as the claim log keeps it. */
async function otherRefusal(group: readonly AssignmentPathRefusal[]): Promise<ClaimRefusalGroup> {
  const first = group[0]!;
  return {
    code: first.code,
    paths: groupPaths(group),
    ...heldPathsField(group),
    holder:
      first.holderAgentId === null
        ? null
        : { agentId: first.holderAgentId, workspaceId: await holderConversationId(first) },
  };
}

/**
 * A target inside another checkout of the repository: the write would bypass both the claim and
 * the seal. The refusal records `assignment.claim.refused` when it can; a failed event never turns
 * it into an allowance.
 */
async function refuseOtherCheckout(
  request: ConversationClaimRequest,
  located: LocatedClaimTargets,
  now: Date,
): Promise<ClaimDecision> {
  const refusals = located.otherCheckout.map((path) => ({
    code: "path_outside_workspace" as const,
    path,
    holderAgentId: null,
    holderAssignmentId: null,
    holderWorkspaceId: null,
  }));
  await recordOtherCheckoutRefusals(request, refusals, now).catch(() => undefined);
  return denial(request.session.repositoryRoot, refusals, [], shellWordsOf(request.intent));
}

async function recordOtherCheckoutRefusals(
  request: ConversationClaimRequest,
  refusals: readonly AssignmentPathRefusal[],
  now: Date,
): Promise<void> {
  const { repositoryRoot, assignmentId } = request.session;
  const storage = await openProjectStorage(repositoryRoot, { busyTimeoutMs: CLAIM_STORE_BUSY_MS });
  try {
    if (!conversationLeaseEventsWritable(storage)) return;
    await recordConversationClaimRefusals({
      signal: request.signal,
      assignment: await readAssignment(repositoryRoot, assignmentId),
      refusals,
      detection: detectionOf(request),
      claimPathKey: await readOrCreateClaimPathKey(repositoryRoot),
      recordEvent: conversationLeaseEventRecorder(storage),
      recordedRefusals: await requestTurnRefusals(request),
      now,
    });
  } finally {
    await storage.close();
  }
}

/** Widens the lease by `paths` under the scheduler lock and answers the outcome. */
async function widen(
  request: ConversationClaimRequest,
  sessionId: string,
  paths: readonly string[],
  now: Date,
): Promise<ClaimDecision> {
  const { session } = request;
  const storage = await step("open_store", () =>
    openProjectStorage(session.repositoryRoot, { busyTimeoutMs: CLAIM_STORE_BUSY_MS }),
  );
  // A widening whose event failed restores its bytes and reports only `deferred`; its cause, such
  // as a busy store, is the deferral's code.
  let eventFailure: unknown = null;
  const recordEvent = conversationLeaseEventRecorder(storage);
  try {
    // Below schema 16 no lease grows, and the conversation writes without claims.
    if (!conversationLeaseEventsWritable(storage)) return ALLOW;
    // Every workspace record the repository ever had, read only to name a refusal's holders.
    let listed: Promise<AgentWorkspace[]> | undefined;
    const workspaces = () =>
      (listed ??= step("workspaces", () => listWorkspaces(session.repositoryRoot)));
    const [heldChangeReviews, recordedRefusals, claimPathKey] = await Promise.all([
      // The holders' worktrees are looked at first, so no Git runs under the lock (#811).
      step("held_changes", () =>
        reviewHeldChanges({
          repositoryRoot: session.repositoryRoot,
          claimantConversationId: session.workspaceId,
          claimantAgentId: session.agentId,
          paths,
          deadline: request.deadline,
          now,
        }),
      ),
      step("turn_refusals", () => requestTurnRefusals(request)),
      readOrCreateClaimPathKey(session.repositoryRoot),
    ]);
    // Other conversations' changed paths are read under the scheduler lock. A lead whose lease
    // expired, or which another of its sessions holds, reacquires it there (`lease_regenerated`).
    const result = await step("lease", () =>
      widenConversationLease({
        repositoryRoot: session.repositoryRoot,
        assignmentId: session.assignmentId,
        agentId: session.agentId,
        sessionId,
        paths,
        mode: "request",
        detection: detectionOf(request),
        claimantWorkspaceId: session.workspaceId,
        heldChangeReviews,
        regenerate: true,
        readLeaseHolderWorkspaceIds: async () =>
          conversationLeaseHolderWorkspaceIds(await workspaces()),
        recordedRefusals,
        claimPathKey,
        recordEvent: (event) => {
          try {
            return recordEvent(event);
          } catch (error) {
            eventFailure = error;
            throw error;
          }
        },
        signal: request.signal,
        beforeLock: guardBeforeLock(request),
        now,
      }),
    );
    if (result.refusals.length !== 0)
      return denial(
        session.repositoryRoot,
        result.refusals,
        await workspaces(),
        shellWordsOf(request.intent),
      );
    return result.status === "deferred" ? deferredBy(eventFailure) : ALLOW;
  } finally {
    await storage.close();
  }
}

async function decide(request: ConversationClaimRequest, now: Date): Promise<ClaimDecision> {
  const { session } = request;
  // A branch another conversation holds refuses the whole call before its paths are judged.
  const branches = request.intent.branches ?? [];
  if (branches.length !== 0) {
    const claimant = {
      repositoryRoot: session.repositoryRoot,
      conversationId: session.workspaceId,
      agentId: session.agentId,
    };
    const refused = await step("branches", () =>
      decideBranchClaim(claimant, branches, request.signal),
    );
    if (refused !== null) return refused;
  }
  const located = await step("targets", () =>
    locateClaimTargets(request.intent.targets, session.worktree),
  );
  if (located.otherCheckout.length !== 0) return refuseOtherCheckout(request, located, now);
  if (located.inside.length === 0) return ALLOW;
  const assignment = await step("assignment", () =>
    readAssignment(session.repositoryRoot, session.assignmentId),
  );
  // The lead's live lease keeps its writer session, whichever of the lead's sessions claims.
  const sessionId = claimWriterSessionId(session, assignment.lease, now);
  const covered = conversationLeaseCovers(assignment, {
    agentId: session.agentId,
    sessionId,
    paths: located.inside.map((target) => target.path),
    now,
  });
  if (covered) return ALLOW;
  const paths = await step("ignored_paths", () =>
    unignoredClaimPaths(session.worktree, located.inside),
  );
  if (paths.length === 0) return ALLOW;
  return widen(request, sessionId, paths, now);
}

/**
 * Decides a claim for a conversation whose coordination is active. A write inside the
 * conversation's own lease, with more than 30 seconds left, answers after reading only its
 * assignment. Any failure, such as `workforce_busy` after the workforce's retries, defers: the
 * write goes ahead and the turn's end claims it. It never throws.
 */
export async function decideClaim(
  request: ConversationClaimRequest,
  now: () => Date = () => new Date(),
): Promise<ClaimDecision> {
  try {
    return await decide(request, now());
  } catch (error) {
    return deferredBy(error);
  }
}
