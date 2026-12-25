import type { DatabaseSync } from "node:sqlite";

import { admissionOwnerAlive } from "./provider-admission-query.js";
import { sqliteRow } from "./sqlite-row.js";

/** One background call on the host's admission table: waiting until it has a nonce. */
export interface AdmissionRequest {
  repository_hash: string;
  owner_pid: number;
  provider: string | null;
  purpose: string | null;
  requested_at: number;
  last_seen_at: number;
  nonce: string | null;
  acquired_at: number | null;
  expires_at: number | null;
}

/** Every request, oldest first. */
export function admissionRequests(db: DatabaseSync): AdmissionRequest[] {
  return db
    .prepare("SELECT * FROM requests ORDER BY requested_at, repository_hash")
    .all() as unknown as AdmissionRequest[];
}

/** Drops the requests of dead owners and of waiters that stopped asking. */
export function pruneStaleRequests(db: DatabaseSync, now: number): void {
  for (const row of admissionRequests(db)) {
    const deadline = row.expires_at ?? row.last_seen_at + 60_000;
    if (!admissionOwnerAlive(row.owner_pid) || (row.nonce === null && deadline <= now))
      db.prepare("DELETE FROM requests WHERE repository_hash = ? AND owner_pid = ?").run(
        row.repository_hash,
        row.owner_pid,
      );
  }
}

/** The pause kept for a provider, and whether it still holds calls at `now`. */
export function keptProviderPause(
  db: DatabaseSync,
  provider: "codex" | "claude",
  now: number,
): { pause: Record<string, unknown> | undefined; holds: boolean } {
  const pause = sqliteRow(
    db.prepare("SELECT * FROM provider_pauses WHERE provider = ?").get(provider),
  );
  const holds =
    pause !== undefined &&
    (pause.reset_at === null || typeof pause.reset_at !== "number" || pause.reset_at > now);
  return { pause, holds };
}
