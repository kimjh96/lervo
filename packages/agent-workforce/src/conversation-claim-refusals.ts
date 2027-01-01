import type { AssignmentPathRefusal } from "./assignment-path-conflict.js";
import { validLeaseHolderWorkspaceIds } from "./conversation-claim-input.js";
import {
  claimRefusedEvent,
  type ConversationLeaseEventRecorder,
} from "./conversation-lease-events.js";
import type { WorkforceAssignment } from "./types.js";
import { fail } from "./workforce-state-validation.js";

/** The most `assignment.claim.refused` events one call records; the rest are counted. */
export const MAXIMUM_REFUSAL_EVENTS_PER_CALL = 32;

/** A refusal the session's turn already recorded: its path and its holder's agent, if any. */
export interface RecordedClaimRefusal {
  readonly path: string;
  readonly holderAgentId: string | null;
}

export interface ConversationClaimRefusalRecording {
  /** The claiming conversation assignment; one without a lease records nothing. */
  assignment: WorkforceAssignment;
  refusals: readonly AssignmentPathRefusal[];
  detection: "tool" | "shell" | "reconcile";
  claimPathKey: Uint8Array;
  recordEvent: ConversationLeaseEventRecorder;
  now: Date;
  /**
   * Refusals already recorded in this session's turn. Lervo records at most one event per
   * session, holder, and path in a turn (Lervo ADE coordination, "Event schema 16").
   */
  recordedRefusals?: readonly RecordedClaimRefusal[];
  /**
   * Aborted when the hook answered without the claim and the write went ahead: a refusal it never
   * delivered records no event.
   */
  signal?: AbortSignal;
}

export interface ConversationClaimRefusalRecordingResult {
  /** False when an event failed; the refusals stand regardless. */
  recorded: boolean;
  /** New refusals that recorded no event: past the first 32, or every one left after an abort. */
  omitted: number;
}

function refusalKey(path: string, holderAgentId: string | null): string {
  return `${path}\0${holderAgentId ?? ""}`;
}

/**
 * Records one `assignment.claim.refused` per refusal the turn has not recorded yet, at most 32. A
 * refusal already stopped its write, so a failed event never turns it into an allowance: the result
 * reports it instead.
 */
export async function recordConversationClaimRefusals(
  input: ConversationClaimRefusalRecording,
): Promise<ConversationClaimRefusalRecordingResult> {
  if (input.assignment.lease === null) return { recorded: true, omitted: 0 };
  const seen = new Set(
    (input.recordedRefusals ?? []).map((item) => refusalKey(item.path, item.holderAgentId)),
  );
  const fresh = input.refusals.filter((refusal) => {
    const key = refusalKey(refusal.path, refusal.holderAgentId);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const recording = fresh.slice(0, MAXIMUM_REFUSAL_EVENTS_PER_CALL);
  let recorded = true;
  for (const refusal of recording) {
    if (input.signal?.aborted === true)
      return { recorded, omitted: fresh.length - recording.indexOf(refusal) };
    try {
      await input.recordEvent(
        claimRefusedEvent({
          assignment: input.assignment,
          refusal,
          detection: input.detection,
          claimPathKey: input.claimPathKey,
          occurredAt: input.now.toISOString(),
        }),
      );
    } catch {
      recorded = false;
    }
  }
  return { recorded, omitted: fresh.length - recording.length };
}

/**
 * `refusals` with each `path_leased` holder's conversation workspace filled in, when the holder's
 * assignment is a conversation's: the lease alone names no workspace.
 */
export async function withLeaseHolderWorkspaces(
  refusals: readonly AssignmentPathRefusal[],
  readWorkspaceIds: (() => Promise<ReadonlyMap<string, string>>) | undefined,
): Promise<AssignmentPathRefusal[]> {
  const unnamedHolder = (refusal: AssignmentPathRefusal): string | null =>
    refusal.code === "path_leased" && refusal.holderWorkspaceId === null
      ? refusal.holderAssignmentId
      : null;
  if (readWorkspaceIds === undefined || refusals.every((item) => unnamedHolder(item) === null))
    return [...refusals];
  const workspaceIds = await readWorkspaceIds();
  if (!validLeaseHolderWorkspaceIds(workspaceIds))
    fail("assignment_invalid", "The workspaces of the lease holders are invalid.");
  return refusals.map((refusal) => {
    const workspaceId = workspaceIds.get(unnamedHolder(refusal) ?? "");
    return workspaceId === undefined ? refusal : { ...refusal, holderWorkspaceId: workspaceId };
  });
}
