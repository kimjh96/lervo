import type { EventEnvelope } from "@lervo/schemas";

import { EventStoreError } from "./errors.js";
import type { SqliteRow } from "./sqlite-row.js";

/**
 * ADR-0602 proves every event a caller reads by its links to the stored events beside it. A page
 * of chosen types or of one run skips sequences, so each of its events is checked on both sides.
 * This reads those neighbours in the page's own statement: one query per side per event spent
 * about 11 ms of a fresh process's 60 ms ledger read of the owner's store (2,700 events,
 * pli_85f9a6da), and one statement also reads them from the page's snapshot.
 *
 * `pageSql` must select whole event rows; the result keeps its rows in `order` of sequence.
 */
export function withStoredNeighbours(pageSql: string, order: "ASC" | "DESC"): string {
  return (
    "SELECT page.*, earlier.event_hash AS neighbour_earlier_hash, " +
    "later.seq AS neighbour_later_seq, later.previous_hash AS neighbour_later_previous " +
    `FROM (${pageSql}) AS page ` +
    "LEFT JOIN events AS earlier ON earlier.project_id = page.project_id AND earlier.seq = page.seq - 1 " +
    "LEFT JOIN events AS later ON later.project_id = page.project_id AND later.seq = page.seq + 1 " +
    `ORDER BY page.seq ${order}`
  );
}

/**
 * Throws unless `event` names the stored event before it as its predecessor, or has none at the
 * first sequence, and the stored event after it, when there is one, names `event`. `row` is the
 * event's row from a statement `withStoredNeighbours` built.
 */
export function linkedToStoredNeighbours(event: EventEnvelope, row: SqliteRow): void {
  const earlier =
    event.seq === 1
      ? null
      : typeof row.neighbour_earlier_hash === "string"
        ? row.neighbour_earlier_hash
        : undefined;
  if (event.previousHash !== earlier)
    throw new EventStoreError(
      "integrity_failed",
      `The event chain coordinates break at ${event.eventId}.`,
    );
  if (row.neighbour_later_seq !== null && row.neighbour_later_previous !== event.eventHash)
    throw new EventStoreError(
      "integrity_failed",
      `The event chain coordinates break after ${event.eventId}.`,
    );
}
