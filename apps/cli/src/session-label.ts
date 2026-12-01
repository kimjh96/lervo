// A hosted session's Lervo session label: the name that tells two sessions of one agent apart
// wherever Lervo shows or publishes it, such as a refused branch claim or a commit trailer. It is
// the part of the session's `providerSessionDigest` that hosted session envelope IDs already
// carry, so it names the same session as the events, and the provider's own session ID, which
// only the host's launch records keep, never leaves the host.
import { providerSessionDigest, suffix } from "./hosted-session-events.js";

/** The hosted session's Lervo session label: 24 lowercase hex characters. */
export function sessionLabel(provider: string, sessionId: string): string {
  return suffix(providerSessionDigest(provider, sessionId));
}
