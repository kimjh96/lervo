// ADR-1108: what health says of the canonical documents no other document links, and who is asked.
import type { RepositoryHealthUnlinkedV1 } from "@lervo/application-contract";
import { messageText } from "@lervo/message-catalog";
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

/** Who is asked, and why Lervo cannot say so or could not look last, as the message takes it. */
function asked(unlinked: RepositoryHealthUnlinkedV1 | null): Record<string, string | number> {
  if (unlinked === null) return { asked: "unknown", cause: "none" };
  if ("unknown" in unlinked) return { asked: "unknown", cause: "unread", code: unlinked.unknown };
  const { batch, route, failure } = unlinked;
  const cause = failure === null ? { cause: "none" } : { cause: "failed", code: failure };
  if (batch !== null) return { asked: "batch", itemId: batch.itemId, held: batch.count, ...cause };
  if (route === null) return { asked: "nobody", ...cause };
  const limit = route === "record" ? UNLINKED_RECORD_BATCH : UNLINKED_TURN_END_BATCH;
  return { asked: route, limit, ...cause };
}

/** The line of the unlinked documents, or null when each has a reason to stand alone. */
export function unlinkedLine(
  orphanCount: number,
  unlinked: RepositoryHealthUnlinkedV1 | null,
): string | null {
  const open = unlinkedWithoutReason(orphanCount, unlinked);
  return open === 0
    ? null
    : messageText("health.unlinked", { open, alone: orphanCount - open, ...asked(unlinked) });
}
