// How a hosted launch continues its provider session (Lervo ADE sessions, ADR-0821).
import {
  hasSessionRecords,
  HOSTED_TRANSCRIPT_BOUND_BYTES,
  type HostedSessionAdapter,
} from "@lervo/adapter-contract";

/**
 * How a launch continues a session that keeps its ID:
 * - `resume`: the provider continues the session it holds.
 * - `start`: the provider holds no record, as for a session the core prepared that never ran,
 *   such as a newly hired agent's; resuming it fails before its first turn, so it starts under
 *   its own ID.
 * - `rotate`: the provider's record reached `HOSTED_TRANSCRIPT_BOUND_BYTES`; a new session starts
 *   under a new ID and continues this one (ADR-0821). Only a launcher that carries the conversation
 *   to the session that continues it gets one: the provider's record of the old session is the
 *   only source its conversation is rebuilt from, and it is removed after the new one runs.
 */
export type SessionContinuation = "resume" | "start" | "rotate";

/**
 * The continuation for a session the provider can resume. A running session resumes whatever its
 * record holds, since its process keeps writing it. A resting one is decided by its record's size:
 * none starts, one at or past the bound rotates when its launcher carries the conversation and
 * resumes otherwise, any other resumes. An adapter that cannot measure resumes as before.
 */
export function sessionContinuation(input: {
  readonly runs: boolean;
  readonly recordBytes: number | null | "unmeasured";
  readonly carried: boolean;
}): SessionContinuation {
  if (input.runs || input.recordBytes === "unmeasured") return "resume";
  if (input.recordBytes === null) return "start";
  return input.carried && input.recordBytes >= HOSTED_TRANSCRIPT_BOUND_BYTES ? "rotate" : "resume";
}

/**
 * How a launch of `session`, which keeps its ID, continues it; null when the provider resumes no
 * session. The record is measured only for a resting session. `carried` says the launcher carries
 * the conversation to a session that continues this one.
 */
export async function continuesSession(
  adapter: HostedSessionAdapter,
  session: { readonly sessionId: string; readonly workingDirectory: string },
  launch: { readonly runs: boolean; readonly carried: boolean },
): Promise<SessionContinuation | null> {
  if (!adapter.capabilities.resume) return null;
  const { runs, carried } = launch;
  const recordBytes =
    runs || !hasSessionRecords(adapter) ? "unmeasured" : await adapter.sessionRecordBytes(session);
  return sessionContinuation({ runs, recordBytes, carried });
}
