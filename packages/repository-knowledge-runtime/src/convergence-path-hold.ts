import {
  listAssignments,
  readAssignmentClaimRefusals,
  type AssignmentPathRefusal,
} from "@lervo/agent-workforce";

/** The stage a convergence failure record names, when it names one. */
export interface ConvergencePathConflictDependency {
  obligationId?: string;
  stage?: string;
}

const FINISHED = new Set(["completed", "failed", "cancelled"]);

/**
 * Whether a convergence stage that a claim refused with `assignment_path_conflict` still waits
 * (Lervo ADE coordination, "Conflicts"). It waits only while a holder overlaps the stage's own
 * paths, judged as the claim judges them: another assignment's live write lease, or a
 * conversation's unsealed change. A stage whose unfinished assignment overlaps nothing retries
 * now. A failure record that names no such assignment keeps the earlier, broader
 * hold: any live write lease.
 */
export async function convergencePathConflictHolds(
  repositoryRoot: string,
  dependency: ConvergencePathConflictDependency,
  now: Date = new Date(),
): Promise<boolean> {
  const assignments = await listAssignments(repositoryRoot);
  const stageAssignments = assignments.filter(
    (assignment) =>
      dependency.obligationId !== undefined &&
      assignment.convergence?.obligationId === dependency.obligationId &&
      assignment.convergence.stage === dependency.stage &&
      assignment.accessMode !== "read_only" &&
      !FINISHED.has(assignment.status),
  );
  if (stageAssignments.length === 0)
    return assignments.some(
      (assignment) =>
        assignment.status === "leased" &&
        assignment.accessMode !== "read_only" &&
        Date.parse(assignment.lease?.expiresAt ?? "") > now.getTime(),
    );
  for (const assignment of stageAssignments)
    if (
      (await readAssignmentClaimRefusals({ repositoryRoot, assignment, assignments, now })).length >
      0
    )
      return true;
  return false;
}

/** Names a claim nobody made yet, so no holder is mistaken for the claimant itself. */
const PROSPECTIVE_CLAIM = "asn_prospective";

/**
 * What would refuse a write claim of `paths` by the obligation now, before it creates an
 * assignment. The obligation's own assignments, such as one a stopped worker left leased, hold
 * nothing against it.
 */
export async function convergenceHeldPaths(input: {
  repositoryRoot: string;
  obligationId: string;
  paths: readonly string[];
  now?: Date;
}): Promise<AssignmentPathRefusal[]> {
  if (input.paths.length === 0) return [];
  const assignments = (await listAssignments(input.repositoryRoot)).filter(
    (assignment) => assignment.convergence?.obligationId !== input.obligationId,
  );
  return readAssignmentClaimRefusals({
    repositoryRoot: input.repositoryRoot,
    assignment: {
      assignmentId: PROSPECTIVE_CLAIM,
      accessMode: "write",
      expectedPaths: [...input.paths],
    },
    assignments,
    now: input.now ?? new Date(),
  });
}

/** How many held paths one stage proof names; the proof counts the rest. */
const MAXIMUM_PROOF_HELD_PATHS = 20;

/** The held paths and their holders as a stage proof records them. */
export function heldPathProof(held: readonly AssignmentPathRefusal[]) {
  return {
    count: held.length,
    first: held
      .slice(0, MAXIMUM_PROOF_HELD_PATHS)
      .map(({ path, code, holderAgentId, holderAssignmentId, holderWorkspaceId }) => ({
        path,
        code,
        holderAgentId,
        holderAssignmentId,
        holderWorkspaceId,
      })),
  };
}
