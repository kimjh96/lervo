// The count and content bytes of the carried execution window's members (ADR-0834), kept beside
// them so an append trims the oldest members without reading the window it keeps.
import type { DatabaseSync } from "node:sqlite";

import { iterateStatement } from "@lervo/sqlite-connection";

/** The table that holds the totals, and the members they count by their oldest and newest position. */
export const WINDOW_TOTALS_TABLE = `
  CREATE TABLE IF NOT EXISTS window_totals (
    id INTEGER PRIMARY KEY CHECK (id = 1), oldest_position INTEGER NOT NULL,
    newest_position INTEGER NOT NULL, member_count INTEGER NOT NULL,
    member_bytes INTEGER NOT NULL);`;

interface TotalsRow {
  oldest_position: number;
  newest_position: number;
  member_count: number;
  member_bytes: number;
}

/** How many members the window holds and their content bytes. */
export interface WindowTotals {
  count: number;
  bytes: number;
}

/** The event and byte bounds the window is kept within. */
interface KeptBounds {
  readonly maximumEvents: number;
  readonly maximumBytes: number;
}

/**
 * The positions of the oldest and the newest member; null for an empty window. SQLite reads a lone
 * min() or max() from one end of the position index, but scans every member for the two together,
 * so each end is its own subquery: 64,060 members took 282 ms in one query (pli_f741316a).
 */
export function memberSpan(db: DatabaseSync): { oldest: number; newest: number } | null {
  const span = db
    .prepare(
      `SELECT (SELECT min(position) FROM members) AS oldest,
         (SELECT max(position) FROM members) AS newest`,
    )
    .get() as { oldest: number | null; newest: number | null };
  return span.oldest === null || span.newest === null
    ? null
    : { oldest: Number(span.oldest), newest: Number(span.newest) };
}

/**
 * The window's count and bytes. Totals hold only for the members they were recorded with, named by
 * the oldest and the newest position: positions are never used again and every build drops only
 * the oldest members, so the members are one unbroken run, and any write that changes them moves
 * one end. A build from before ADR-0834 writes members without the totals, also under the same head
 * when its audit walks the whole history again, so totals that name other members are counted
 * again from the members (Bora's review of #1804).
 */
export function heldTotals(db: DatabaseSync): WindowTotals {
  const row = db.prepare("SELECT * FROM window_totals WHERE id = 1").get() as TotalsRow | undefined;
  const span = memberSpan(db);
  if (
    row !== undefined &&
    span !== null &&
    Number(row.oldest_position) === span.oldest &&
    Number(row.newest_position) === span.newest
  )
    return { count: Number(row.member_count), bytes: Number(row.member_bytes) };
  const counted = db
    .prepare(
      "SELECT count(*) AS count, coalesce(sum(length(CAST(content AS BLOB))), 0) AS bytes FROM members",
    )
    .get() as { count: number; bytes: number };
  return { count: Number(counted.count), bytes: Number(counted.bytes) };
}

/** Records the totals with the members they count; an empty window records none. */
export function recordTotals(db: DatabaseSync, totals: WindowTotals): void {
  const span = memberSpan(db);
  if (span === null) {
    db.exec("DELETE FROM window_totals");
    return;
  }
  db.prepare(
    `INSERT INTO window_totals (id, oldest_position, newest_position, member_count, member_bytes)
     VALUES (1, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET oldest_position = excluded.oldest_position,
       newest_position = excluded.newest_position, member_count = excluded.member_count,
       member_bytes = excluded.member_bytes`,
  ).run(span.oldest, span.newest, totals.count, totals.bytes);
}

/**
 * Drops the oldest members until the window is within `bounds`, reading only the members it
 * drops. What stays is the longest suffix within both bounds, as the collector keeps.
 */
export function dropOldestBeyond(db: DatabaseSync, totals: WindowTotals, bounds: KeptBounds): void {
  const within = () => totals.count <= bounds.maximumEvents && totals.bytes <= bounds.maximumBytes;
  if (within()) return;
  let last: number | undefined;
  for (const row of iterateStatement(
    db.prepare(
      "SELECT position, length(CAST(content AS BLOB)) AS bytes FROM members ORDER BY position",
    ),
  )) {
    const { position, bytes } = row as { position: number; bytes: number };
    totals.count -= 1;
    totals.bytes -= Number(bytes);
    last = Number(position);
    if (within()) break;
  }
  if (last !== undefined) db.prepare("DELETE FROM members WHERE position <= ?").run(last);
}
