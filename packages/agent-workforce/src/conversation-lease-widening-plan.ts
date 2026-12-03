import {
  CONVERSATION_WRITE_PATH_LIMIT,
  MAXIMUM_WIDENED_ASSIGNMENT_BYTES,
} from "./assignment-path-bounds.js";
import {
  AssignmentPathHolders,
  judgeAssignmentPathConflicts,
  type AssignmentPathRefusal,
  type ChangedPathHolder,
} from "./assignment-path-conflict.js";
import { coalesceLeaseEntries } from "./conversation-lease-coalescing.js";
import { PathScopeIndex } from "./path-scope-index.js";
import type { WorkforceAssignment } from "./types.js";

/**
 * `request`: one hook request's targets, claimed all or none. `reconcile`: the paths a turn's end
 * found changed, of which the conflict-free part is claimed.
 */
export type ConversationClaimMode = "request" | "reconcile";

export interface ConversationLeaseWideningPlan {
  /** The lease's path set after widening, or null when nothing is added. */
  entries: string[] | null;
  /** The requested paths this widening claims. */
  claimedPaths: string[];
  refusals: AssignmentPathRefusal[];
}

/**
 * The pure decision of one claim: which paths the lease gains and which are refused. Every scope is
 * indexed once, so the decision costs the paths times their depth, not paths times entries.
 */
export function planConversationLeaseWidening(input: {
  assignment: WorkforceAssignment;
  paths: readonly string[];
  mode: ConversationClaimMode;
  responsibilityPaths: readonly string[];
  assignments: readonly WorkforceAssignment[];
  now: Date;
  changedPathHolders?: readonly ChangedPathHolder[];
  claimantWorkspaceId?: string | null;
}): ConversationLeaseWideningPlan {
  const held = PathScopeIndex.of(input.assignment.expectedPaths);
  const uncovered = input.paths.filter((path) => !held.covers(path));
  if (uncovered.length === 0) return { entries: null, claimedPaths: [], refusals: [] };
  const holderInput = {
    claimant: input.assignment,
    assignments: input.assignments,
    now: input.now,
    ...(input.changedPathHolders === undefined
      ? {}
      : { changedPathHolders: input.changedPathHolders }),
    ...(input.claimantWorkspaceId === undefined
      ? {}
      : { claimantWorkspaceId: input.claimantWorkspaceId }),
  };
  const holders = new AssignmentPathHolders(holderInput);
  const refusals = judgeAssignmentPathConflicts(
    { ...holderInput, paths: uncovered, responsibilityPaths: input.responsibilityPaths },
    holders,
  );
  const refused = new Set(refusals.map((item) => item.path));
  const claimable =
    input.mode === "request"
      ? refused.size === 0
        ? uncovered
        : []
      : uncovered.filter((path) => !refused.has(path));
  if (claimable.length === 0) return { entries: null, claimedPaths: [], refusals };
  const entries = fittedLeaseEntries(
    input.assignment,
    [...input.assignment.expectedPaths, ...claimable],
    {
      isHeld: (path) => holders.overlaps(path),
      responsibilityPaths: input.responsibilityPaths,
    },
  );
  if (entries === null)
    return {
      entries: null,
      claimedPaths: [],
      refusals: [...refusals, ...pathLimitRefusals(claimable)],
    };
  return { entries, claimedPaths: claimable, refusals };
}

/** Bytes one entry adds to the record: its JSON string at the array's indent, a comma, a newline. */
const entryBytes = (path: string) => Buffer.byteLength(JSON.stringify(path)) + 6;

/**
 * The lease's entries within both its bounds: 10,000 entries, and the bytes a widened record may
 * take. Long paths reach the byte bound first, so past it the entries coalesce further, to the
 * count the bytes hold, instead of the claim being refused (pli_6441dba0). Null when no candidate
 * coalesces far enough.
 */
function fittedLeaseEntries(
  assignment: WorkforceAssignment,
  paths: readonly string[],
  scope: { isHeld: (path: string) => boolean; responsibilityPaths: readonly string[] },
): string[] | null {
  // The record without its paths, with room for the fields a widening changes.
  const budget =
    MAXIMUM_WIDENED_ASSIGNMENT_BYTES -
    Buffer.byteLength(JSON.stringify({ ...assignment, expectedPaths: [] }, null, 2)) -
    256;
  const bytes = (entries: readonly string[]) =>
    entries.reduce((sum, path) => sum + entryBytes(path), 0);
  let entries = coalesceLeaseEntries({
    entries: paths,
    limit: CONVERSATION_WRITE_PATH_LIMIT,
    ...scope,
  });
  while (entries !== null && bytes(entries) > budget) {
    const limit = Math.min(
      entries.length - 1,
      Math.floor((entries.length * budget) / bytes(entries)),
    );
    if (limit < 1) return null;
    entries = coalesceLeaseEntries({ entries, limit, ...scope });
  }
  return entries;
}

export function pathLimitRefusals(paths: readonly string[]): AssignmentPathRefusal[] {
  return paths.map((path) => ({
    code: "lease_path_limit",
    path,
    holderAgentId: null,
    holderAssignmentId: null,
    holderWorkspaceId: null,
  }));
}
