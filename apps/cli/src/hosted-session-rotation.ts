// ADR-0821: how a launch continues an agent's session, and the removal of the provider record a
// rotated session continues once that session has run.
import { createHash } from "node:crypto";

import { hasSessionRecords, type HostedSessionAdapter } from "@lervo/adapter-contract";

import { holdEffect, releaseHeldEffects } from "./held-effect-debt.js";
import { continuesSession, type SessionContinuation } from "./hosted-resume.js";
import { providerSessionDigest } from "./hosted-session-events.js";

/** How a launch continues a session, and the session its record names in `continues`. */
export interface SessionLaunchPlan {
  /** Null when the provider resumes no session, so every launch starts a new one. */
  readonly continuation: SessionContinuation | null;
  /** The session the launch's record continues, when one is still to be removed. */
  readonly continues: string | undefined;
}

/**
 * How a launch continues `session`, which keeps its ID, and what its record continues.
 *
 * A session that rested with a record has run since it began, so the session it continues is
 * removed first. While that removal fails, the session resumes instead of rotating, so an agent's
 * place never holds more than one record past the bound. A running session, or one that never ran,
 * keeps what it continues for a later launch.
 */
export async function planSessionLaunch(input: {
  readonly adapter: HostedSessionAdapter;
  readonly session: {
    readonly sessionId: string;
    readonly workingDirectory: string;
    readonly continues: string | undefined;
  };
  readonly runs: boolean;
  /** The launcher carries the conversation to a session that continues another (ADR-0821). */
  readonly carried: boolean;
  readonly repositoryRoot: string;
}): Promise<SessionLaunchPlan> {
  const { adapter, session, runs, carried } = input;
  const continuation = await continuesSession(adapter, session, { runs, carried });
  if (continuation === null) return { continuation, continues: undefined };
  const rested = !runs && continuation !== "start";
  if (!rested) return { continuation, continues: session.continues };
  if (session.continues !== undefined) {
    const removed = await removeContinuedRecord(input.adapter, input.repositoryRoot, {
      sessionId: session.continues,
      workingDirectory: session.workingDirectory,
    });
    if (!removed) return { continuation: "resume", continues: session.continues };
  }
  return {
    continuation,
    continues: continuation === "rotate" ? session.sessionId : undefined,
  };
}

/**
 * The ID of the session that continues `sessionId` when it rotates. It follows from the session it
 * continues alone, so two launches of a resting agent that rotate at once choose the same session
 * and record the same `continues`: neither leaves a provider record no launch record names. The
 * result is a UUID (version 8, RFC 9562), the form a provider takes as a session ID.
 */
export function rotatedSessionId(sessionId: string): string {
  const bytes = createHash("sha256").update(`lervo-session-rotation:${sessionId}`).digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Removes the provider record of a session a rotated session continues. A failure is Lervo debt
 * (`held_effect` `provider_transcript_removal`), and the record keeps `continues` so the next
 * launch after the session rests tries again; a removal that succeeds clears that debt.
 */
async function removeContinuedRecord(
  adapter: HostedSessionAdapter,
  repositoryRoot: string,
  session: { readonly sessionId: string; readonly workingDirectory: string },
): Promise<boolean> {
  if (!hasSessionRecords(adapter)) return true;
  const subject = providerSessionDigest(adapter.provider, session.sessionId);
  try {
    await adapter.removeSessionRecord(session);
  } catch {
    await holdEffect({
      repositoryRoot,
      effect: "provider_transcript_removal",
      subject,
      reasonCode: "removal_failed",
    });
    return false;
  }
  await releaseHeldEffects(
    repositoryRoot,
    "provider_transcript_removal",
    (item) => item.subject !== subject,
  );
  return true;
}
