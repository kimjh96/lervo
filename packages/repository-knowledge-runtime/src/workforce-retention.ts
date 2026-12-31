import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { resolve } from "node:path";
import {
  AgentWorkforceError,
  archiveConversationAssignments,
  archiveConvergenceAssignment,
  cancelAssignment,
  createAssignmentCancellationPlan,
  listAssignments,
  listWorkspaces,
  overConversationAssignments,
  type WorkforceAssignment,
} from "@lervo/agent-workforce";
import {
  writerEventSchemaVersion,
  knowledgeConvergenceEventSchemaVersion,
} from "@lervo/event-contract";
import { inOneOrder } from "@lervo/name-order-contract";
import { resolveRepositoryCoordinationHome, type ProjectStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  CONVERGENCE_OUTCOME_RECORDED,
  sha256,
  stableId,
} from "@lervo/repository-knowledge";
import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { reportLeftAssignments, type LeftAssignment } from "./left-assignments.js";
import { recordConvergenceWorkforceEvent } from "./workforce-event.js";

/** The most assignments one cycle cancels, and the most it archives. */
const MAXIMUM_PER_CYCLE = 16;
/** Archival starts when a repository holds this many assignments, and keeps the latest ones. */
const ARCHIVE_FROM = 256;
const KEPT_RECENT = 128;

/** The event that ended the obligation, or null while it is open. */
function obligationEnd(storage: ProjectStorage, obligationId: string) {
  const terminal = storage.events.get(stableId("evt", [obligationId, "terminal"], 32));
  return terminal?.type === CONVERGENCE_OUTCOME_RECORDED &&
    terminal.payload.obligationId === obligationId
    ? terminal
    : null;
}

/**
 * The transitions one cycle makes. One the workforce refuses leaves its assignment for the next
 * cycle, so a lock that another process holds or left behind never stops the steps after retention.
 */
class RetentionTransitions {
  readonly left: LeftAssignment[] = [];

  /** Every transition takes the repository's one workforce lock, so a held one ends them all. */
  get lockHeld(): boolean {
    return this.left.some((item) => item.code === "workforce_busy");
  }

  /** Whether the transition of these assignments was made. */
  async make(
    assignmentIds: readonly string[],
    transition: () => Promise<unknown>,
  ): Promise<boolean> {
    try {
      await transition();
      return true;
    } catch (error) {
      if (!(error instanceof AgentWorkforceError)) throw error;
      const { code } = error;
      this.left.push(...assignmentIds.map((assignmentId) => ({ assignmentId, code })));
      return false;
    }
  }
}

/**
 * Cancels the unfinished stage assignments of obligations that ended. No turn runs a stage of an
 * ended obligation, so nothing else would ever finish them. The cancellation plan leaves a live
 * lease and a finished assignment alone.
 */
async function cancelEndedObligationAssignments(
  storage: ProjectStorage,
  assignments: readonly WorkforceAssignment[],
  transitions: RetentionTransitions,
): Promise<void> {
  const repositoryRoot = storage.paths.repositoryRoot;
  const now = new Date();
  let count = 0;
  for (const { assignmentId, convergence } of assignments) {
    if (count >= MAXIMUM_PER_CYCLE || transitions.lockHeld) return;
    if (convergence == null) continue;
    const request = { assignmentId, reason: "requested" as const, now };
    const plan = createAssignmentCancellationPlan({ assignments, ...request });
    if (plan.status !== "ready" || obligationEnd(storage, convergence.obligationId) === null)
      continue;
    await transitions.make([assignmentId], () =>
      cancelAssignment({
        ...request,
        repositoryRoot,
        expectedPlanId: plan.planId,
        recordEvent: (event) => recordConvergenceWorkforceEvent(storage, event),
      }),
    );
    count++;
  }
}

/** Moves the assignments of closed conversations out of the folder every write claim lists. */
async function archiveOverConversations(
  repositoryRoot: string,
  transitions: RetentionTransitions,
): Promise<void> {
  if (transitions.lockHeld) return;
  const over = await overConversationAssignments(repositoryRoot);
  if (over.length === 0) return;
  await transitions.make(over, () => archiveConversationAssignments({ repositoryRoot }));
}

/**
 * Cancels what ended obligations left, archives the assignments of closed conversations and old
 * finished ones, and reports those the workforce refused to change. Returns how many stage
 * assignments it archived.
 */
export async function compactConvergenceWorkforce(storage: ProjectStorage): Promise<number> {
  if (
    writerEventSchemaVersion(storage.writableEventSchemaVersion) <
    knowledgeConvergenceEventSchemaVersion
  )
    return 0;
  const root = storage.paths.repositoryRoot;
  const assignments = await listAssignments(root);
  const transitions = new RetentionTransitions();
  await cancelEndedObligationAssignments(storage, assignments, transitions);
  await archiveOverConversations(root, transitions);
  const archived = await archiveOldAssignments(storage, assignments, transitions);
  await reportLeftAssignments(root, transitions.left);
  return archived;
}

/** Keep recent projections and every live consumer; canonical events and private archives retain history. */
async function archiveOldAssignments(
  storage: ProjectStorage,
  assignments: readonly WorkforceAssignment[],
  transitions: RetentionTransitions,
): Promise<number> {
  if (assignments.length < ARCHIVE_FROM) return 0;
  const root = storage.paths.repositoryRoot;
  const recent = new Set(
    assignments
      .toSorted(
        (a, b) =>
          inOneOrder(b.updatedAt, a.updatedAt) || inOneOrder(a.assignmentId, b.assignmentId),
      )
      .slice(0, KEPT_RECENT)
      .map((item) => item.assignmentId),
  );
  const workspaces = await listWorkspaces(root);
  const home = await resolveRepositoryCoordinationHome(root, { readOnly: true });
  let count = 0;
  for (const assignment of assignments) {
    if (count >= MAXIMUM_PER_CYCLE || transitions.lockHeld) break;
    const provenance = assignment.convergence;
    if (
      !provenance ||
      recent.has(assignment.assignmentId) ||
      assignment.lease !== null ||
      !["completed", "failed", "cancelled"].includes(assignment.status) ||
      assignments.some((item) => item.dependencyIds.includes(assignment.assignmentId)) ||
      workspaces.some(
        (item) => item.assignmentId === assignment.assignmentId && item.state !== "removed",
      )
    )
      continue;
    const terminal = obligationEnd(storage, provenance.obligationId);
    if (terminal === null) continue;
    const file = await open(
      resolve(home.workforce, "assignments", `${assignment.assignmentId}.json`),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    let hash: string;
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 8 * 1024 * 1024)
        throw new KnowledgeConvergenceRuntimeError("knowledge_effect_uncertain");
      hash = sha256(await file.readFile());
    } finally {
      await file.close();
    }
    const eventId = stableId(
      "evt",
      ["convergence_assignment_archive", assignment.assignmentId, hash],
      32,
    );
    const previous = storage.events.get(eventId);
    const archivedAt = previous?.occurredAt ?? new Date().toISOString();
    const made = await transitions.make([assignment.assignmentId], () =>
      archiveConvergenceAssignment({
        repositoryRoot: root,
        assignmentId: assignment.assignmentId,
        expectedContentHash: hash,
        terminalEventId: terminal.eventId,
        terminalEventHash: terminal.eventHash,
        events: storage.events,
        artifacts: storage.artifacts,
        archivedAt,
        recordEvent: (event) => {
          storage.events.append({
            eventId,
            projectId: storage.manifest.projectId,
            runId: `run_${eventId.slice(4)}`,
            sessionId: `ses_${eventId.slice(4)}`,
            actor: { kind: "system" },
            schemaVersion: 4,
            type: event.type,
            occurredAt: event.occurredAt,
            policyVersion: sha256(canonicalJson(event.payload)),
            payload: event.payload,
          });
        },
      }),
    );
    if (made) count++;
  }
  return count;
}
