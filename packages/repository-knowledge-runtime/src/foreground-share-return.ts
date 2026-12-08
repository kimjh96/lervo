import type { DatabaseSync } from "node:sqlite";

import type { ForegroundShareClass } from "./foreground-share-fairness.js";
import { sqliteRow } from "./sqlite-row.js";

/**
 * The share rows one grant overwrote. An admitted call that made no provider call gives its grant
 * back with them, so the share's spacing counts calls, never admissions (pli_d7c085ae): a held
 * review that finds nothing due once its catalog is read leaves the share as it found it.
 */
export interface ForegroundShareGrant {
  repositoryHash: string;
  shareClass: ForegroundShareClass;
  grantedAt: number;
  share: { grantedAt: number; repositoryHash: string } | null;
  classRow: { grantedAt: number | null; refusedAt: number | null } | null;
}

/** Reads, inside the admitting transaction, the rows the grant is about to overwrite. */
export function foregroundShareBeforeGrant(
  db: DatabaseSync,
  grant: Pick<ForegroundShareGrant, "repositoryHash" | "shareClass" | "grantedAt">,
): ForegroundShareGrant {
  const share = sqliteRow(
    db.prepare("SELECT granted_at, repository_hash FROM foreground_share WHERE slot=1").get(),
  );
  const classRow = classRowOf(db, grant.shareClass);
  return {
    ...grant,
    share:
      typeof share?.granted_at === "number" && typeof share.repository_hash === "string"
        ? { grantedAt: share.granted_at, repositoryHash: share.repository_hash }
        : null,
    classRow: classRow ?? null,
  };
}

/**
 * Restores each row only while it still holds this grant, so a later grant is never undone. A
 * class refused while the call held the share keeps that refusal, its latest, as every refusal
 * does (`recordForegroundShareRefusal`), so it still waits; one not refused since waits again
 * from the refusal the grant cleared.
 */
export function returnForegroundShareGrant(db: DatabaseSync, grant: ForegroundShareGrant): void {
  const share = sqliteRow(
    db.prepare("SELECT granted_at, repository_hash FROM foreground_share WHERE slot=1").get(),
  );
  if (share?.granted_at === grant.grantedAt && share.repository_hash === grant.repositoryHash) {
    if (grant.share === null) db.prepare("DELETE FROM foreground_share WHERE slot=1").run();
    else
      db.prepare("UPDATE foreground_share SET granted_at=?, repository_hash=? WHERE slot=1").run(
        grant.share.grantedAt,
        grant.share.repositoryHash,
      );
  }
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
