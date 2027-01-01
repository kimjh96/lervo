// ADR-0821: how a launch continues an agent's session and under which ID, and the removal of the
// provider record a rotated session continues once that session has run.
import { createHash } from "node:crypto";

import {
  hasSessionRecords,
  type HostedConversationMode,
  type HostedSessionAdapter,
  type HostedSessionRecords,
} from "@lervo/adapter-contract";

import { holdEffect, releaseHeldEffects, type HeldEffectReason } from "./held-effect-debt.js";
import { contextCarry, type ContextCarry } from "./hosted-context-carry.js";
import { continuesSession, type SessionContinuation } from "./hosted-resume.js";
import { providerSessionDigest } from "./hosted-session-events.js";
import type {
  HostedTranscriptRemoval,
  NoteTranscriptRemoval,
} from "./hosted-transcript-removals.js";

/** How a launch continues a session, its ID, and the session its record names in `continues`. */
export interface SessionLaunchPlan {
  /** The session's own ID while it keeps it, otherwise the new session's. */
  readonly sessionId: string;
  /** Null when the provider resumes no session, so every launch starts a new one. */
  readonly continuation: SessionContinuation | null;
  /** The session the launch's record continues, when one is still to be removed. */
  readonly continues: string | undefined;
  /**
   * For a session that starts where another ended: whether it takes that one's context along
   * (ADR-1168).
   */
  readonly context?: ContextCarry;
}

/** The plan of a session its record prepared and nothing ran yet: it starts under its own ID. */
export const startingPlan = (own: {
  readonly sessionId: string;
  readonly continues?: string;
}): SessionLaunchPlan => ({
  sessionId: own.sessionId,
  continuation: "start",
  continues: own.continues,
});

/**
 * What the launch of `plan` names in `continues` for a session host that carries the conversation:
 * the session its own continues, until that has run. The session host may refuse the start that
 * rotated, because the continued session still runs, so each later start names it again.
 */
export function launchContinues(
  plan: SessionLaunchPlan,
  carried: boolean,
): { readonly continues?: string } {
  const starts = plan.continuation === "rotate" || plan.continuation === "start";
  return carried && starts && plan.continues !== undefined ? { continues: plan.continues } : {};
}

/** A launch of an agent's session that `planSessionLaunch` decides. */
interface SessionLaunch {
  readonly adapter: HostedSessionAdapter;
  readonly session: {
    readonly sessionId: string;
    readonly workingDirectory: string;
    readonly continues: string | undefined;
    readonly workspaceId: string;
    readonly agentId: string | undefined;
  };
  readonly mode: HostedConversationMode;
  /**
   * Whether a session runs, in any session host the launcher knows of: the launch's own, and the
   * one it continues.
   */
  readonly runs: (sessionId: string) => boolean;
  /**
   * Whether any process of this host names a session, asked before its record leaves: `runs` misses
   * a provider no session host claims. Rejects when that is unknown, and the record then stays.
   */
  readonly processNames: (sessionId: string) => Promise<boolean>;
  /** The launcher carries the conversation to a session that continues another (ADR-0821). */
  readonly carried: boolean;
  readonly repositoryRoot: string;
  readonly noteRemoval: NoteTranscriptRemoval;
}

/**
 * How a launch continues `session`, under which ID, and what its record continues.
 *
 * A session that rested with a record has run since it began, so the session it continues is
 * removed first. While that removal fails, or that session still runs, the session resumes instead
 * of rotating, so an agent's place never holds more than one record past the bound. A running
 * session, or one that never ran, keeps what it continues for a later launch.
 *
 * A session that starts where another ended starts with that one's context, also when an earlier
 * launch of it never ran.
 */
export async function planSessionLaunch(input: SessionLaunch): Promise<SessionLaunchPlan> {
  const plan = await planContinuation(input);
  const { continuation, continues } = plan;
  if (continues === undefined || continuation === "resume") return plan;
  const { workingDirectory } = input.session;
  const from = { sessionId: continues, workingDirectory };
  return { ...plan, context: await contextCarry(input.adapter, from, input.mode) };
}

async function planContinuation(input: SessionLaunch): Promise<SessionLaunchPlan> {
  const { adapter, session, carried } = input;
  const { sessionId } = session;
  const runs = input.runs(sessionId);
  const continuation = await continuesSession(adapter, session, { runs, carried });
  if (continuation === null)
    return { continuation, sessionId: await nextSessionId(adapter, session), continues: undefined };
  const rested = !runs && continuation !== "start";
  if (!rested) return { continuation, sessionId, continues: session.continues };
  if (session.continues !== undefined && !(await removeContinuedRecord(input, session.continues)))
    return { continuation: "resume", sessionId, continues: session.continues };
  return continuation === "rotate"
    ? { continuation, sessionId: await nextSessionId(adapter, session), continues: sessionId }
    : { continuation, sessionId, continues: undefined };
}

/**
 * The ID of the session that takes over from `session`: the first one derived from it that the
 * provider holds no record under. A provider refuses to start a session under an ID it holds, and
 * resuming that record would bring back another conversation's context, so a held ID is passed over
 * and its record stays as it is.
 *
 * It follows from the session and the provider's records alone, so two launches of a resting agent
 * that rotate at once choose the same session and record the same `continues`: neither leaves a
 * provider record no launch record names.
 */
async function nextSessionId(
  adapter: HostedSessionAdapter,
  session: { readonly sessionId: string; readonly workingDirectory: string },
): Promise<string> {
  const { workingDirectory } = session;
  let sessionId = derivedSessionId(session.sessionId);
  if (!hasSessionRecords(adapter)) return sessionId;
  while ((await adapter.sessionRecordBytes({ sessionId, workingDirectory })) !== null)
    sessionId = derivedSessionId(sessionId);
  return sessionId;
}

/** A UUID (version 8, RFC 9562), the form a provider takes as a session ID, from `sessionId`. */
function derivedSessionId(sessionId: string): string {
  const bytes = createHash("sha256").update(`lervo-session-rotation:${sessionId}`).digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Removes the provider record of `continued`, the session the launch's session continues, unless it
 * still runs, as one another session host kept, or one whose session host was killed, does: its
 * provider writes that record. A failure to tell whether it runs (`session_processes_unread`), or
 * to remove it or note it (`removal_failed`), is Lervo debt (`held_effect`
 * `provider_transcript_removal`), and the record keeps `continues` so the next launch after the
 * session rests tries again; a removal that succeeds clears that debt.
 */
async function removeContinuedRecord(input: SessionLaunch, continued: string): Promise<boolean> {
  const { adapter, repositoryRoot } = input;
  if (!hasSessionRecords(adapter)) return true;
  if (input.runs(continued)) return false;
  const subject = providerSessionDigest(adapter.provider, continued);
  const hold = async (reasonCode: HeldEffectReason): Promise<false> => {
    await holdEffect({
      repositoryRoot,
      effect: "provider_transcript_removal",
      subject,
      reasonCode,
    });
    return false;
  };
  let named: boolean;
  try {
    named = await input.processNames(continued);
  } catch {
    return hold("session_processes_unread");
  }
  if (named) return false;
  try {
    await removeNoted(input, adapter, continued);
  } catch {
    return hold("removal_failed");
  }
  await releaseHeldEffects(
    repositoryRoot,
    "provider_transcript_removal",
    (item) => item.subject !== subject,
  );
  return true;
}

/**
 * Removes the record and notes it. The `started` note comes first and its failure stops the
 * removal, so nothing leaves without one. Where the provider keeps nothing of the session, there is
 * nothing to remove or to note.
 */
async function removeNoted(
  { session, noteRemoval }: SessionLaunch,
  adapter: HostedSessionAdapter & HostedSessionRecords,
  continued: string,
): Promise<void> {
  const record = { sessionId: continued, workingDirectory: session.workingDirectory };
  if (!(await adapter.keepsSessionRecord(record))) return;
  const removal: HostedTranscriptRemoval = {
    workspaceId: session.workspaceId,
    agentId: session.agentId ?? null,
    provider: adapter.provider,
    sessionId: continued,
    continuedBy: session.sessionId,
    reason: "continued_session_rested",
    bytes: await adapter.sessionRecordBytes(record),
  };
  await noteRemoval("started", removal);
  try {
    await adapter.removeSessionRecord(record);
  } catch (error) {
    await noteRemoval("failed", removal);
    throw error;
  }
  await noteRemoval("removed", removal);
}
