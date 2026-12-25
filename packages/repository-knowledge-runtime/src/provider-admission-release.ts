import type { DatabaseSync } from "node:sqlite";

import { isSqliteLockContention } from "@lervo/sqlite-connection";

import { openAdmissionDatabase } from "./provider-admission-database.js";
import {
  returnForegroundShareGrant,
  type ForegroundShareGrant,
} from "./foreground-share-return.js";

/** A due pause re-probe one admission claimed: the pause's backoff before the claim. */
export interface PauseReprobeClaim {
  provider: "codex" | "claude";
  attempts: number;
  lastReprobeAt: number | null;
  claimedAt: number;
}

/** How soon a release that failed is tried again; the wait doubles up to the longest one. */
const RELEASE_RETRY_MILLISECONDS = 5_000;
const LONGEST_RELEASE_RETRY_MILLISECONDS = 5 * 60_000;

interface AdmittedCall {
  directory: string;
  repositoryHash: string;
  nonce: string;
  grant: ForegroundShareGrant | null;
  reprobe: PauseReprobeClaim | null;
}

/** One transaction; closing the connection rolls back one that failed, and hides no error. */
function endCall(db: DatabaseSync, call: AdmittedCall, unused: boolean): void {
  db.exec("BEGIN IMMEDIATE");
  db.prepare("DELETE FROM requests WHERE repository_hash = ? AND nonce = ? AND owner_pid = ?").run(
    call.repositoryHash,
    call.nonce,
    process.pid,
  );
  if (unused && call.grant !== null) returnForegroundShareGrant(db, call.grant);
  if (unused && call.reprobe !== null) {
    const claim = call.reprobe;
    db.prepare(
      "UPDATE provider_pauses SET reprobe_attempts=?,last_reprobe_at=? WHERE provider=? AND reset_at IS NULL AND last_reprobe_at=? AND reprobe_attempts=MIN(32,?+1)",
    ).run(claim.attempts, claim.lastReprobeAt, claim.provider, claim.claimedAt, claim.attempts);
  }
  db.exec("COMMIT");
}

/**
 * Ends one admitted call: drops its request and, when it made no provider call, gives back the
 * foreground share grant and the pause re-probe it took, in one transaction. The re-probe goes
 * back only while the pause still holds this claim. A second release does nothing.
 *
 * Nothing else drops the request of a live process, so a release that failed is tried again until
 * it is through; the process's end makes the request a dead owner's, which any admission drops.
 * A lock another process held past the timeout is not thrown: the call is over, and its caller
 * keeps the answer. Any other failure is thrown as SQLite named it.
 */
export function admissionRelease(
  call: AdmittedCall,
): (options?: { unused?: boolean }) => Promise<void> {
  let released = false;
  const attempt = async (unused: boolean, busyTimeoutMs?: number) => {
    const db = await openAdmissionDatabase(call.directory, busyTimeoutMs);
    try {
      if (released) return;
      endCall(db, call, unused);
      released = true;
    } finally {
      db.close();
    }
  };
  const retryLater = (unused: boolean, wait = RELEASE_RETRY_MILLISECONDS) => {
    const timer = setTimeout(() => {
      if (released) return;
      // The wait for the lock is this timer, not a statement that blocks the event loop.
      attempt(unused, 0).catch(() =>
        retryLater(unused, Math.min(wait * 2, LONGEST_RELEASE_RETRY_MILLISECONDS)),
      );
    }, wait);
    timer.unref();
  };
  return async (options) => {
    if (released) return;
    const unused = options?.unused === true;
    try {
      await attempt(unused);
    } catch (error) {
      retryLater(unused);
      if (!isSqliteLockContention(error)) throw error;
    }
  };
}
