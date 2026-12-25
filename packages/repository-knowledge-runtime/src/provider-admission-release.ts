import { openAdmissionDatabase as database } from "./provider-admission-database.js";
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

/**
 * Ends one admitted call: drops its request and, when it made no provider call, gives back the
 * foreground share grant and the pause re-probe it took, in one transaction. The re-probe goes
 * back only while the pause still holds this claim. A second release does nothing.
 */
export function admissionRelease(input: {
  directory: string;
  repositoryHash: string;
  nonce: string;
  grant: ForegroundShareGrant | null;
  reprobe: PauseReprobeClaim | null;
}): (options?: { unused?: boolean }) => Promise<void> {
  let released = false;
  return async (options) => {
    if (released) return;
    const fresh = await database(input.directory);
    try {
      fresh.exec("BEGIN IMMEDIATE");
      fresh
        .prepare("DELETE FROM requests WHERE repository_hash = ? AND nonce = ? AND owner_pid = ?")
        .run(input.repositoryHash, input.nonce, process.pid);
      if (options?.unused === true && input.grant !== null)
        returnForegroundShareGrant(fresh, input.grant);
      if (options?.unused === true && input.reprobe !== null) {
        const claim = input.reprobe;
        fresh
          .prepare(
            "UPDATE provider_pauses SET reprobe_attempts=?,last_reprobe_at=? WHERE provider=? AND reset_at IS NULL AND last_reprobe_at=? AND reprobe_attempts=MIN(32,?+1)",
          )
          .run(
            claim.attempts,
            claim.lastReprobeAt,
            claim.provider,
            claim.claimedAt,
            claim.attempts,
          );
      }
      fresh.exec("COMMIT");
      released = true;
    } catch (error) {
      fresh.exec("ROLLBACK");
      throw error;
    } finally {
      fresh.close();
    }
  };
}
