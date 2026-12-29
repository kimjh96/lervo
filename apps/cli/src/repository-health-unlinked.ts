// ADR-1108: what health says of the canonical documents no other document links, and who is asked.
import type { RepositoryHealthUnlinkedV1 } from "@lervo/application-contract";
import { UNLINKED_RECORD_BATCH, UNLINKED_TURN_END_BATCH } from "@lervo/repository-knowledge";

/** The unlinked documents nobody gave a reason for; all of them when the reasons are unknown. */
export function unlinkedWithoutReason(
  orphanCount: number,
  unlinked: RepositoryHealthUnlinkedV1 | null,
): number {
  return unlinked === null || "unknown" in unlinked
    ? orphanCount
    : Math.max(0, orphanCount - unlinked.aloneCount);
}

function handler(unlinked: RepositoryHealthUnlinkedV1 | null): string {
  if (unlinked === null) return "who is asked is unknown";
  if ("unknown" in unlinked) return `who is asked is unknown (${unlinked.unknown})`;
  const { batch, route, failure } = unlinked;
  const failed = failure === null ? "" : ` (last look failed: ${failure})`;
  if (batch !== null)
    return `${batch.itemId} holds ${batch.count}, the others wait for the next batch${failed}`;
  if (route === "record")
    return `the owner's delegate gets up to ${UNLINKED_RECORD_BATCH} a day${failed}`;
  if (route === "turn_end")
    return `turns that change a file here are asked about up to ${UNLINKED_TURN_END_BATCH} a day${failed}`;
  return `nobody is asked yet${failed}`;
}

/** The line of the unlinked documents, or null when each has a reason to stand alone. */
export function unlinkedLine(
  orphanCount: number,
  unlinked: RepositoryHealthUnlinkedV1 | null,
): string | null {
  const open = unlinkedWithoutReason(orphanCount, unlinked);
  if (open === 0) return null;
  const alone = orphanCount - open;
  const reasons = alone === 0 ? "" : ` (${alone} more stand alone for a stated reason)`;
  return `Lervo health: no other document links ${open} canonical document${open === 1 ? "" : "s"}${reasons}; ${handler(unlinked)}.`;
}
