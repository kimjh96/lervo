import type { DatabaseSync } from "node:sqlite";

import type { ForegroundShareClass } from "./foreground-share-fairness.js";
import { sqliteRow } from "./sqlite-row.js";

/**
 * The class row one grant overwrote. An admitted call that made no provider call gives its grant
 * back with it, so the class order counts calls, never admissions (pli_d7c085ae): a held review
 * that finds nothing due once its catalog is read leaves its class as served as it found it.
 */
export interface ForegroundShareGrant {
  shareClass: ForegroundShareClass;
  grantedAt: number;
  classRow: { grantedAt: number | null; refusedAt: number | null } | null;
}

/** Reads, inside the admitting transaction, the class row the grant is about to overwrite. */
export function foregroundShareBeforeGrant(
  db: DatabaseSync,
  grant: Pick<ForegroundShareGrant, "shareClass" | "grantedAt">,
): ForegroundShareGrant {
  return { ...grant, classRow: classRowOf(db, grant.shareClass) ?? null };
}

/**
 * Restores the class row only while it still holds this grant, so a later grant is never undone.
 * A class refused while the call held the share keeps that refusal, its latest, as every refusal
 * does (`recordForegroundShareRefusal`), so it still waits; one not refused since waits again
 * from the refusal the grant cleared.
 */
export function returnForegroundShareGrant(db: DatabaseSync, grant: ForegroundShareGrant): void {
  const classRow = classRowOf(db, grant.shareClass);
  if (classRow?.grantedAt !== grant.grantedAt) return;
  const refusedAt = classRow.refusedAt ?? grant.classRow?.refusedAt ?? null;
  if (grant.classRow === null && refusedAt === null)
    db.prepare("DELETE FROM foreground_share_classes WHERE share_class=?").run(grant.shareClass);
  else
    db.prepare(
      "UPDATE foreground_share_classes SET granted_at=?, refused_at=? WHERE share_class=?",
    ).run(grant.classRow?.grantedAt ?? null, refusedAt, grant.shareClass);
}

function classRowOf(
  db: DatabaseSync,
  shareClass: ForegroundShareClass,
): { grantedAt: number | null; refusedAt: number | null } | undefined {
  const row = sqliteRow(
    db
      .prepare("SELECT granted_at, refused_at FROM foreground_share_classes WHERE share_class=?")
      .get(shareClass),
  );
  if (row === undefined) return undefined;
  return {
    grantedAt: typeof row.granted_at === "number" ? row.granted_at : null,
    refusedAt: typeof row.refused_at === "number" ? row.refused_at : null,
  };
}
