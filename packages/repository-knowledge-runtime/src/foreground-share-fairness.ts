import type { DatabaseSync } from "node:sqlite";

import { sqliteRows } from "./sqlite-row.js";

/**
 * Who asks for the foreground share (ADR-0755). Owner-turn work runs first in every worker turn,
 * so without classes it takes every share while turns run and convergence never gets one.
 * Calls that name no class are `maintenance`.
 */
export type ForegroundShareClass = "owner_turns" | "convergence" | "maintenance";

/**
 * A refusal this recent still counts as a class waiting for the share (ADR-0810). A waiting
 * resident asks again after 1, 2 and then 4 minutes, so five minutes keeps it first in line across
 * those cycles; past them it asks without priority, and the share is open whenever no call runs.
 * A class that stops asking holds an open share at most this long.
 */
export const FOREGROUND_SHARE_WAIT_MS = 5 * 60_000;

/** One row per class, so the table never holds more rows than there are classes. */
export function createForegroundShareClassTable(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS foreground_share_classes (
    share_class TEXT PRIMARY KEY, granted_at INTEGER, refused_at INTEGER
  )`);
}

interface ClassRow {
  share_class: string;
  granted_at: number | null;
  refused_at: number | null;
}

function classRows(db: DatabaseSync): ClassRow[] {
  return sqliteRows(db.prepare("SELECT * FROM foreground_share_classes").all()).map((row) => ({
    share_class: String(row.share_class),
    granted_at: typeof row.granted_at === "number" ? row.granted_at : null,
    refused_at: typeof row.refused_at === "number" ? row.refused_at : null,
  }));
}

/**
 * Least recently served first: a class that held the share longer ago comes first. Between two
 * that held it equally long ago, or never, a waiting class comes before one that does not wait.
 */
function servedBefore(a: ClassRow | undefined, b: ClassRow | undefined): boolean {
  const granted = (row: ClassRow | undefined) => row?.granted_at ?? Number.NEGATIVE_INFINITY;
  const refused = (row: ClassRow | undefined) => row?.refused_at ?? Number.POSITIVE_INFINITY;
  if (granted(a) !== granted(b)) return granted(a) < granted(b);
  return refused(a) < refused(b);
}

/**
 * Whether an open share goes to another class instead: one that still waits for it and was served
 * less recently than `shareClass`. A refusal dated more than one wait ahead of now only follows a
 * clock step back, so it is ignored.
 */
export function foregroundShareYields(
  db: DatabaseSync,
  shareClass: ForegroundShareClass,
  now: number,
): boolean {
  const rows = classRows(db);
  const own = rows.find((row) => row.share_class === shareClass);
  return rows.some(
    (row) =>
      row.share_class !== shareClass &&
      row.refused_at !== null &&
      row.refused_at >= now - FOREGROUND_SHARE_WAIT_MS &&
      row.refused_at <= now + FOREGROUND_SHARE_WAIT_MS &&
      servedBefore(row, own),
  );
}

/** The class asked for the share and did not get it; its latest refusal keeps it waiting. */
export function recordForegroundShareRefusal(
  db: DatabaseSync,
  shareClass: ForegroundShareClass,
  now: number,
): void {
  db.prepare(
    `INSERT INTO foreground_share_classes(share_class,granted_at,refused_at) VALUES(?,NULL,?)
    ON CONFLICT(share_class) DO UPDATE SET refused_at=excluded.refused_at`,
  ).run(shareClass, now);
}

/** The class took the share: it waits no more. */
export function recordForegroundShareClassGrant(
  db: DatabaseSync,
  shareClass: ForegroundShareClass,
  now: number,
): void {
  db.prepare(
    `INSERT INTO foreground_share_classes(share_class,granted_at,refused_at) VALUES(?,?,NULL)
    ON CONFLICT(share_class) DO UPDATE SET granted_at=excluded.granted_at,refused_at=NULL`,
  ).run(shareClass, now);
}
