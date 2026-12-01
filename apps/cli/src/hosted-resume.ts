// Whether a hosted launch resumes its provider session or starts it (Lervo ADE sessions).
import { hasSessionRecords, type HostedSessionAdapter } from "@lervo/adapter-contract";

/**
 * Whether a launch of `session` resumes it: only when the provider resumes sessions and, where
 * the adapter can tell, holds a record of this one. A session the core prepared but that never
 * ran, such as a newly hired agent's, has no record; resuming it fails before its first turn, so
 * it starts as a new session under the same ID instead. An adapter that cannot tell resumes as
 * before.
 */
export async function resumesSession(
  adapter: HostedSessionAdapter,
  session: { readonly sessionId: string; readonly workingDirectory: string },
): Promise<boolean> {
  if (!adapter.capabilities.resume) return false;
  return hasSessionRecords(adapter) ? adapter.hasSessionRecord(session) : true;
}
