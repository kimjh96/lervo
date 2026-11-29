import { PathScopeIndex } from "./path-scope-index.js";
import type { WorkforceAssignment } from "./types.js";

/**
 * What a reconciliation narrows its conversation's lease to (Lervo ADE coordination, "How the
 * lease narrows"): the generation's changed paths as it just recorded them, and the assignment's
 * revision read before Git listed them.
 */
export interface ConversationLeaseNarrowing {
  changedPaths: readonly string[];
  /** A claim that widened the lease after this read may write a path the listing missed. */
  revision: number;
}

export interface NarrowedConversationLease {
  assignment: WorkforceAssignment;
  /** The entries the lease gave up: none of them overlaps a changed path. */
  releasedPaths: string[];
}

/**
 * The lease without the entries that overlap none of the changed paths, or null when it keeps
 * every entry. An entry is kept or released whole, never split, so a path a session claimed under
 * a held directory stays held. Nothing narrows once the lease's revision moved past the one read
 * before the listing (`storedRevision` is the revision under the lock, before any regeneration):
 * a claim landed meanwhile, and the next reconciliation narrows instead. The generation and the
 * expiry stay; the revision advances.
 */
export function narrowConversationLease(input: {
  assignment: WorkforceAssignment;
  narrowing: ConversationLeaseNarrowing;
  storedRevision: number;
  now: Date;
}): NarrowedConversationLease | null {
  const { assignment, narrowing } = input;
  if (input.storedRevision !== narrowing.revision) return null;
  const changed = PathScopeIndex.of(narrowing.changedPaths);
  const kept = assignment.expectedPaths.filter((entry) => changed.overlaps(entry));
  if (kept.length === assignment.expectedPaths.length) return null;
  return {
    assignment: {
      ...assignment,
      expectedPaths: kept,
      revision: assignment.revision + 1,
      updatedAt: input.now.toISOString(),
    },
    releasedPaths: assignment.expectedPaths.filter((entry) => !changed.overlaps(entry)),
  };
}
