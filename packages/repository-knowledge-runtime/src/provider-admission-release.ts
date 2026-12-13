import { openAdmissionDatabase as database } from "./provider-admission-database.js";
import {
  returnForegroundShareGrant,
  type ForegroundShareGrant,
} from "./foreground-share-return.js";

/**
 * Ends one admitted call: drops its request and, when it made no provider call, gives back the
 * foreground share grant it took, in one transaction. A second release does nothing.
 */
export function admissionRelease(input: {
  directory: string;
  repositoryHash: string;
  nonce: string;
  grant: ForegroundShareGrant | null;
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
