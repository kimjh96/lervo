import { ASSIGNMENT_ID, fail, validAssignment } from "./workforce-state-validation.js";
import { state, readBounded } from "./workforce-state-io.js";
import { inspectRepositoryCoordinationHome } from "@lervo/project-storage";
import { resolve } from "node:path";
import { type AssignmentStatus, type WorkforceAssignment } from "./types.js";
import {
  createRoleContractResolver,
  RoleContractError,
  type ResolvedRoleContract,
  type RoleContractResolver,
} from "@lervo/roles";
import { readdir } from "node:fs/promises";
import { workforceLimits } from "./limits.js";

/** The file in the workforce folder whose lock serializes assignment changes (ADR-0986). */
export const WORKFORCE_LOCK_FILE = "scheduler.lock";

/** The name of a stored assignment's file. */
export const ASSIGNMENT_FILE = /^asn_[a-f0-9]{24}\.json$/u;

/** Assignment states that end its work; a record in one grants nothing and only keeps history. */
export const TERMINAL_ASSIGNMENT_STATUSES: ReadonlySet<AssignmentStatus> = new Set([
  "completed",
  "failed",
  "cancelled",
]);

/**
 * The role an assignment binds, or null for an ended assignment with an exact stored binding
 * whose role source was removed: ADR-0209 keeps a retired agent inspectable after its role goes,
 * and ADR-0662 keeps an ended assignment the same way. Every live assignment still resolves.
 */
export async function archivalAwareRole(
  assignment: WorkforceAssignment,
  resolveRole: RoleContractResolver,
): Promise<ResolvedRoleContract | null> {
  try {
    return await resolveRole(assignment.roleId);
  } catch (error) {
    if (
      error instanceof RoleContractError &&
      error.code === "role_not_found" &&
      TERMINAL_ASSIGNMENT_STATUSES.has(assignment.status) &&
      assignment.roleVersion !== undefined &&
      assignment.roleContractHash !== undefined
    )
      return null;
    throw error;
  }
}

export async function assignmentPath(
  root: string,
  assignmentId: string,
): Promise<{ path: string; lockPath: string; projectId: string; workforceDirectory: string }> {
  if (!ASSIGNMENT_ID.test(assignmentId))
    fail("assignment_invalid", "The assignment ID is invalid.");
  const current = await state(root);
  return {
    path: resolve(current.base, "assignments", `${assignmentId}.json`),
    lockPath: resolve(current.base, WORKFORCE_LOCK_FILE),
    projectId: current.manifest.projectId,
    workforceDirectory: current.base,
  };
}

export async function readAssignmentState(
  root: string,
  assignmentId: string,
): Promise<{ value: WorkforceAssignment; source: string }> {
  const target = await assignmentPath(root, assignmentId);
  const found = await readAssignmentAt(assignmentId, target, createRoleContractResolver(root));
  return found ?? fail("assignment_not_found", "The assignment does not exist.");
}

/** The assignment stored at `target`, or null when no file is there. */
async function readAssignmentAt(
  assignmentId: string,
  target: { path: string; projectId: string },
  resolveRole: RoleContractResolver,
): Promise<{ value: WorkforceAssignment; source: string } | null> {
  const source = await readBounded(target.path);
  if (source === null) return null;
  const value = JSON.parse(source) as WorkforceAssignment;
  if (!validAssignment(value, target.projectId) || value.assignmentId !== assignmentId)
    fail("workforce_state_invalid", "The assignment state is invalid.");
  const contract = await archivalAwareRole(value, resolveRole);
  if (contract === null) return { source, value };
  if (value.roleVersion === undefined || value.roleContractHash === undefined) {
    if (contract.sourceKind !== "built_in")
      fail("workforce_state_invalid", "A legacy assignment cannot bind to a repository role.");
    return {
      source,
      value: { ...value, roleVersion: contract.version, roleContractHash: contract.contractHash },
    };
  }
  if (value.roleVersion !== contract.version || value.roleContractHash !== contract.contractHash)
    fail(
      "assignment_lease_conflict",
      `Assignment ${assignmentId} is bound to a stale role contract.`,
    );
  return { source, value };
}

export interface RawAssignmentState {
  path: string;
  lockPath: string;
  source: string;
  value: WorkforceAssignment;
  projectId: string;
}

/** Every stored assignment as its file holds it; one archived after the listing is left out. */
export async function listRawAssignmentStates(root: string): Promise<RawAssignmentState[]> {
  const current = await state(root, { readOnly: true });
  const directory = resolve(current.base, "assignments");
  let names: string[];
  try {
    names = (await readdir(directory)).filter((name) => ASSIGNMENT_FILE.test(name)).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  if (names.length > workforceLimits.maximumAssignments)
    fail("workforce_state_invalid", "The assignment limit was exceeded.");
  const found = await Promise.all(
    names.map(async (name) => {
      const path = resolve(directory, name);
      const source = await readBounded(path);
      if (source === null) return null;
      const value = JSON.parse(source) as WorkforceAssignment;
      const assignmentId = name.slice(0, -5);
      if (
        !validAssignment(value, current.manifest.projectId) ||
        value.assignmentId !== assignmentId
      )
        fail("workforce_state_invalid", "The assignment state is invalid.");
      return {
        path,
        lockPath: resolve(current.base, WORKFORCE_LOCK_FILE),
        source,
        value,
        projectId: current.manifest.projectId,
      };
    }),
  );
  return found.filter((entry) => entry !== null);
}

export async function readAssignment(
  root: string,
  assignmentId: string,
): Promise<WorkforceAssignment> {
  return (await readAssignmentState(root, assignmentId)).value;
}

/**
 * Every assignment of the repository. With `readOnly`, as a reader such as a profile needs, it
 * creates nothing: a repository without a workforce home has no assignments. One archived after the
 * listing named it is no longer an assignment and is left out; a file that is there must read.
 */
export async function listAssignments(
  root: string,
  options: { readOnly?: boolean } = {},
): Promise<WorkforceAssignment[]> {
  if (options.readOnly === true && (await inspectRepositoryCoordinationHome(root)) === null)
    return [];
  const current = await state(root, options);
  let listed: string[];
  try {
    listed = await readdir(resolve(current.base, "assignments"));
  } catch (error) {
    if (options.readOnly === true && (error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const names = listed.filter((name) => ASSIGNMENT_FILE.test(name)).sort();
  if (names.length > workforceLimits.maximumAssignments)
    fail("workforce_state_invalid", "The assignment limit was exceeded.");
  // Every assignment in one listing is checked against the same read of the role sources.
  const resolveRole = createRoleContractResolver(root);
  const found = await Promise.all(
    names.map((name) =>
      readAssignmentAt(
        name.slice(0, -5),
        {
          path: resolve(current.base, "assignments", name),
          projectId: current.manifest.projectId,
        },
        resolveRole,
      ),
    ),
  );
  return found.flatMap((entry) => (entry === null ? [] : [entry.value]));
}
