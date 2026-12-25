// Which sessions run, as the session host tells the core with a request that starts one (Lervo ADE
// rooms, "The session to continue").
import { createHash } from "node:crypto";

import { MAXIMUM_NAMED_SESSIONS } from "@lervo/session-host-contract";

/** The sessions that run while one request is answered. */
export interface RunningSessions {
  /** Whether the session host that asks runs the session. */
  readonly here: (sessionId: string) => boolean;
  /** Whether another session host of the user claims it, so it must not start or leave here. */
  readonly elsewhere: (sessionId: string) => boolean;
  /** Whether any session host runs it. */
  readonly anywhere: (sessionId: string) => boolean;
}

/** The strings of `listed`; anything but an array within the bound names none. */
function named(listed: unknown): ReadonlySet<string> {
  if (!Array.isArray(listed) || listed.length > MAXIMUM_NAMED_SESSIONS) return new Set();
  return new Set(listed.filter((item): item is string => typeof item === "string"));
}

/** How a session host names a session's claim: the SHA-256 of its ID, in lowercase hex. */
function claimDigest(sessionId: string): string {
  return createHash("sha256").update(sessionId).digest("hex");
}

/**
 * The sessions a request says run: `runningSessionIds`, every session the session host that asks
 * runs, whatever conversation each belongs to, and `claimedSessionDigests`, those other session
 * hosts claim. A list that is no array of at most {@link MAXIMUM_NAMED_SESSIONS} strings is
 * ignored, and the request goes on as without it. The lists are used for this one answer: nothing
 * stores them and no event carries them.
 */
export function runningSessions(arguments_: Record<string, unknown>): RunningSessions {
  const running = named(arguments_.runningSessionIds);
  const claimed = named(arguments_.claimedSessionDigests);
  const here = (sessionId: string) => running.has(sessionId);
  const elsewhere = (sessionId: string) => claimed.has(claimDigest(sessionId));
  return { here, elsewhere, anywhere: (sessionId) => here(sessionId) || elsewhere(sessionId) };
}
