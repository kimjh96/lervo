import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { resolve } from "node:path";
import {
  archiveConvergenceAssignment,
  cancelAssignment,
  createAssignmentCancellationPlan,
  listAssignments,
  listWorkspaces,
  type WorkforceAssignment,
} from "@lervo/agent-workforce";
import { resolveRepositoryCoordinationHome, type ProjectStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  CONVERGENCE_OUTCOME_RECORDED,
  sha256,
  stableId,
} from "@lervo/repository-knowledge";
import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { recordConvergenceWorkforceEvent } from "./workforce-event.js";

/** The most assignments one cycle cancels, and the most it archives. */
const MAXIMUM_PER_CYCLE = 16;

/** The event that ended the obligation, or null while it is open. */
function obligationEnd(storage: ProjectStorage, obligationId: string) {
  const terminal = storage.events.get(stableId("evt", [obligationId, "terminal"], 32));
  return terminal?.type === CONVERGENCE_OUTCOME_RECORDED &&
    terminal.payload.obligationId === obligationId
    ? terminal
    : null;
}

/**
 * Cancels the unfinished stage assignments of obligations that ended. No turn runs a stage of an
 * ended obligation, so nothing else would ever finish them. The cancellation plan leaves a live
 * lease and a finished assignment alone.
 */
async function cancelEndedObligationAssignments(
  storage: ProjectStorage,
  assignments: readonly WorkforceAssignment[],
): Promise<void> {
  const repositoryRoot = storage.paths.repositoryRoot;
  const now = new Date();
  let count = 0;
  for (const { assignmentId, convergence } of assignments) {
    if (count >= MAXIMUM_PER_CYCLE) return;
    if (convergence == null) continue;
    const request = { assignmentId, reason: "requested" as const, now };
    const plan = createAssignmentCancellationPlan({ assignments, ...request });
    if (plan.status !== "ready" || obligationEnd(storage, convergence.obligationId) === null)
      continue;
    await cancelAssignment({
      ...request,
      repositoryRoot,
      expectedPlanId: plan.planId,
      recordEvent: (event) => recordConvergenceWorkforceEvent(storage, event),
    });
    count++;
  }
}

/** Keep recent projections and every live consumer; canonical events and private archives retain history. */
export async function compactConvergenceWorkforce(storage: ProjectStorage): Promise<number> {
  if ((storage.writableEventSchemaVersion ?? 1) < 4) return 0;
  const root = storage.paths.repositoryRoot;
  const assignments = await listAssignments(root);
  await cancelEndedObligationAssignments(storage, assignments);
  if (assignments.length < 256) return 0;
  const recent = new Set(
    assignments
      .toSorted(
        (a, b) =>
          b.updatedAt.localeCompare(a.updatedAt) || a.assignmentId.localeCompare(b.assignmentId),
      )
      .slice(0, 128)
      .map((item) => item.assignmentId),
  );
  const workspaces = await listWorkspaces(root);
  const home = await resolveRepositoryCoordinationHome(root, { readOnly: true });
  let count = 0;
  for (const assignment of assignments) {
    if (count >= MAXIMUM_PER_CYCLE) break;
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
    await archiveConvergenceAssignment({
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
    });
    count++;
  }
  return count;
}
