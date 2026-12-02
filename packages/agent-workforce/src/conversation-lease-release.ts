import { assignmentPath, readAssignmentState } from "./assignment-state.js";
import { commitConversationLease } from "./conversation-lease-claim-transition.js";
import {
  leaseNarrowedEvent,
  type ConversationLeaseEventRecorder,
} from "./conversation-lease-events.js";
import { narrowConversationLease } from "./conversation-lease-narrowing.js";
import { listConversationWorkspaceGenerations } from "./conversation-workspace-store.js";
import { acquireLock } from "./workforce-state-io.js";
import { fail, validAssignment } from "./workforce-state-validation.js";

/** One lease of a conversation, as it was before its worktree was looked at. */
export interface ConversationLeaseReading {
  readonly assignmentId: string;
  readonly agentId: string;
  readonly revision: number;
}

/** The leases that hold paths for the conversation's lead now. */
export async function readConversationLeases(
  repositoryRoot: string,
  conversationId: string,
): Promise<ConversationLeaseReading[]> {
  const generations = await listConversationWorkspaceGenerations(repositoryRoot, conversationId);
  const leads = new Map(
    generations
      .filter((generation) => generation.state !== "removed")
      .map((generation) => [generation.assignmentId, generation.agentId]),
  );
  const readings: ConversationLeaseReading[] = [];
  for (const [assignmentId, agentId] of leads) {
    const { value } = await readAssignmentState(repositoryRoot, assignmentId);
    if (value.lease?.agentId === agentId && value.expectedPaths.length > 0)
      readings.push({ assignmentId, agentId, revision: value.revision });
  }
  return readings;
}

/**
 * Empties the leases of a conversation that closes while its worktree stays (Lervo ADE
 * coordination, "Release when closed"), as a turn's end with nothing uncommitted does. The
 * assignments stay, so a session that comes back claims again before it writes. A lease that
 * changed since it was read is left as it is, and refuses: its conversation is at work.
 */
export async function releaseConversationLeases(input: {
  repositoryRoot: string;
  readings: readonly ConversationLeaseReading[];
  now: Date;
  recordEvent: ConversationLeaseEventRecorder;
}): Promise<void> {
  for (const reading of input.readings) {
    const target = await assignmentPath(input.repositoryRoot, reading.assignmentId);
    const unlock = await acquireLock(target.lockPath, input.now);
    try {
      const { value, source } = await readAssignmentState(
        input.repositoryRoot,
        reading.assignmentId,
      );
      if (value.lease?.agentId !== reading.agentId) continue;
      if (value.revision !== reading.revision)
        fail("assignment_lease_conflict", "The conversation claimed while it was being closed.");
      const narrowed = narrowConversationLease({
        assignment: value,
        narrowing: { changedPaths: [], revision: reading.revision },
        storedRevision: value.revision,
        now: input.now,
      });
      if (narrowed === null) continue;
      if (!validAssignment(narrowed.assignment, value.projectId))
        fail("assignment_invalid", "The emptied conversation assignment is invalid.");
      const event = leaseNarrowedEvent(value, narrowed.assignment);
      if (!(await commitConversationLease(target.path, source, narrowed.assignment, event, input)))
        fail("assignment_lease_conflict", "The conversation's lease could not be emptied.");
    } finally {
      await unlock();
    }
  }
}
