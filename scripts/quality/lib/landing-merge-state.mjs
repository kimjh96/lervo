// What GitHub says about merging a pull request, as the landing queue reads it.

/** `UNSTABLE` is a failed check that `main` does not require. */
export const MERGEABLE = new Set(["CLEAN", "UNSTABLE", "HAS_HOOKS"]);
/** A required check is missing, running, failed, or held. */
export const BLOCKED = "BLOCKED";
export const CONFLICTING = "DIRTY";
/** GitHub computes the state in seconds, and no event tells when it is there. */
export const NOT_COMPUTED = "UNKNOWN";
