// Turns that ended before Lervo could check their changes (Lervo ADE coordination,
// "Reconciliation", #819): host-local, owner-only state beside the claim log. The `Stop` hook
// records one when the turn ends unchecked, and the resident takes it up, checks again, and
// resumes the agent, so finished work never sits unchecked and unseen.
import { dirname, resolve } from "node:path";

import type { AgentWorkforceError } from "@lervo/agent-workforce";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";

/** The waits kept at once; the oldest is dropped past it. */
const WAIT_LIMIT = 64;
/** How long a wait stays: past it, the session's later turns have checked again. */
export const TURN_CHECK_WAIT_MS = 60 * 60 * 1000;
/**
 * The claim's refusal of a suspended agent. A wait with it stays until the agent's next check: a
 * suspension often outlasts an hour, and the agent has no later turn until it is resumed (Bora,
 * #1849).
 */
export const UNTIL_RESUMED: AgentWorkforceError["code"] = "agent_suspended";
/** A wait that could not be recorded, when the failure has no code of its own (ADR-0981). */
export const TURN_CHECK_WAIT_UNRECORDED = "turn_check_wait_unrecorded";
/** The most uncommitted paths one wait keeps; the resident's last word counts the rest. */
export const WAIT_PATHS = 32;
const MAX_FILE_BYTES = 1024 * 1024;

/** One turn that ended with its changes unchecked. */
export interface TurnCheckWait {
  readonly sessionId: string;
  /** The conversation the session writes for. */
  readonly workspaceId: string;
  /** Why the check could not run, such as `workforce_busy` or `reconcile_unavailable`. */
  readonly code: string;
  /** The uncommitted paths the turn's listing found, at most 32, or null when none finished. */
  readonly uncommittedPaths: readonly string[] | null;
  /** How many uncommitted paths there were, or null when no listing finished. */
  readonly uncommittedCount: number | null;
  readonly recordedAt: string;
  /**
   * The check at the session's exit is the one that could not run (ADR-0981). No later turn checks
   * by itself, so the wait stays until the session's next check, however late it is opened again.
   */
  readonly exited?: true;
}

/** Where the waits live: beside the hosted launch records and the claim log. */
export function turnCheckWaitsPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "turn-check-waits.json");
}

function isWait(value: unknown): value is TurnCheckWait {
  const wait = value as Partial<TurnCheckWait> | null;
  return (
    typeof wait?.sessionId === "string" &&
    typeof wait.workspaceId === "string" &&
    typeof wait.code === "string" &&
    (wait.uncommittedPaths === null ||
      (Array.isArray(wait.uncommittedPaths) &&
        wait.uncommittedPaths.every((path) => typeof path === "string"))) &&
    (wait.uncommittedCount === null || Number.isSafeInteger(wait.uncommittedCount)) &&
    typeof wait.recordedAt === "string" &&
    (wait.exited === undefined || wait.exited === true)
  );
}

async function readWaits(path: string, now: Date): Promise<TurnCheckWait[]> {
  const file = await readPrivateJsonFile(path, MAX_FILE_BYTES);
  if (file.status !== "read") return [];
  const waits = (file.value as { waits?: unknown }).waits;
  return (Array.isArray(waits) ? waits.filter(isWait) : []).filter(
    (wait) =>
      wait.code === UNTIL_RESUMED ||
      wait.exited === true ||
      now.getTime() - Date.parse(wait.recordedAt) < TURN_CHECK_WAIT_MS,
  );
}

function writeWaits(path: string, waits: readonly TurnCheckWait[]): Promise<void> {
  return writePrivateJsonFile(path, { schemaVersion: 1, waits });
}

/** Records the session's unchecked turn, replacing an earlier one of the same session. */
export function recordTurnCheckWait(
  path: string,
  wait: Omit<TurnCheckWait, "recordedAt" | "uncommittedPaths" | "uncommittedCount"> & {
    readonly uncommittedPaths: readonly string[] | null;
  },
  now = new Date(),
): Promise<void> {
  return withPrivateFileLock(path, async () => {
    const kept = (await readWaits(path, now)).filter((item) => item.sessionId !== wait.sessionId);
    const paths = wait.uncommittedPaths;
    const recorded: TurnCheckWait = {
      ...wait,
      uncommittedPaths: paths === null ? null : paths.slice(0, WAIT_PATHS),
      uncommittedCount: paths === null ? null : paths.length,
      recordedAt: now.toISOString(),
    };
    await writeWaits(path, [...kept, recorded].slice(-WAIT_LIMIT));
  });
}

/** The session's unchecked turn, or null. */
export async function turnCheckWaitOf(
  path: string,
  sessionId: string,
  now = new Date(),
): Promise<TurnCheckWait | null> {
  return (await readWaits(path, now)).find((wait) => wait.sessionId === sessionId) ?? null;
}

/**
 * Keeps the session's wait until its agent is resumed: the resident's check found it suspended, after
 * the turn's own check was deferred for another reason.
 */
export async function holdTurnCheckWaitUntilResumed(
  path: string,
  sessionId: string,
  now = new Date(),
): Promise<void> {
  await withPrivateFileLock(path, async () => {
    const waits = await readWaits(path, now);
    if (!waits.some((wait) => wait.sessionId === sessionId && wait.code !== UNTIL_RESUMED)) return;
    await writeWaits(
      path,
      waits.map((wait) => (wait.sessionId === sessionId ? { ...wait, code: UNTIL_RESUMED } : wait)),
    );
  });
}

/**
 * Drops the session's wait: a later check ran, or the resident gave its last word. A session
 * without one, as nearly every `Stop` is, reads the file and takes no lock.
 */
export async function clearTurnCheckWait(
  path: string,
  sessionId: string,
  now = new Date(),
): Promise<void> {
  if ((await turnCheckWaitOf(path, sessionId, now)) === null) return;
  await withPrivateFileLock(path, async () => {
    const waits = await readWaits(path, now);
    const kept = waits.filter((wait) => wait.sessionId !== sessionId);
    if (kept.length !== waits.length) await writeWaits(path, kept);
  });
}
