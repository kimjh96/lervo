// The forge observations of event resume (ADR-0696 part 2): what Lervo sessions' `PostToolUse`
// hooks saw their own `gh` and `git push` calls do, and the reviews and comments the forge poll
// found. One file per host, beside the hosted launch records, shared by every session, because one
// agent's session can make the review that ends another agent's wait. A rebuildable cache that
// covers the time before `agent.commitment.resumed` is recorded; it holds no command or body text.
import { dirname, resolve } from "node:path";

import {
  closeHookObservations,
  EMPTY_FORGE_OBSERVATION_LOG,
  parseForgeObservation,
  retainForgeObservations,
  type ForgeObservation,
  type ForgeObservationLog,
} from "@lervo/repository-knowledge";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";

/** 512 records of identifiers and times stay far below this. */
const MAX_FILE_BYTES = 1024 * 1024;

/** Where the observations live: beside the hosted launch records. */
export function forgeObservationsPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "forge-observations.json");
}

const TIME = (value: unknown): value is string =>
  typeof value === "string" && Number.isFinite(Date.parse(value));

/**
 * The kept log: no records when the file does not exist yet, and null when it cannot be read or
 * holds a record that is not one, which leaves review waits unchecked.
 */
export async function readForgeObservations(path: string): Promise<ForgeObservationLog | null> {
  const file = await readPrivateJsonFile(path, MAX_FILE_BYTES);
  if (file.status === "absent") return EMPTY_FORGE_OBSERVATION_LOG;
  if (file.status !== "read") return null;
  const value = file.value as {
    observations?: unknown;
    hookEvictedThrough?: unknown;
    keepHooksAfter?: unknown;
  } | null;
  if (!Array.isArray(value?.observations)) return null;
  const observations = value.observations.map(parseForgeObservation);
  const hookEvictedThrough = value.hookEvictedThrough ?? null;
  const keepHooksAfter = value.keepHooksAfter ?? null;
  if (
    !observations.every((record) => record !== null) ||
    (hookEvictedThrough !== null && !TIME(hookEvictedThrough)) ||
    (keepHooksAfter !== null && !TIME(keepHooksAfter))
  )
    return null;
  return { observations, hookEvictedThrough, keepHooksAfter };
}

/**
 * Applies `change` to the log and rewrites the file to its bound under the file's lock. A file
 * that cannot be read is replaced, with its watermark at `now`: a polled comment of the shared
 * account from before then reads as unattributed afterwards, never as someone else's.
 */
function updateForgeObservations(
  path: string,
  now: Date,
  change: (log: ForgeObservationLog) => ForgeObservationLog,
  added: readonly ForgeObservation[],
): Promise<void> {
  return withPrivateFileLock(path, async () => {
    // A replaced file lost every record it held: the watermark covers all of them.
    const log = (await readForgeObservations(path)) ?? {
      ...EMPTY_FORGE_OBSERVATION_LOG,
      hookEvictedThrough: now.toISOString(),
    };
    const kept = retainForgeObservations(change(log), added, now);
    await writePrivateJsonFile(path, { schemaVersion: 1, ...kept });
  });
}

/** Adds observations to the host's log. */
export function recordForgeObservations(
  path: string,
  added: readonly ForgeObservation[],
  now = new Date(),
): Promise<void> {
  if (added.length === 0) return Promise.resolve();
  return updateForgeObservations(path, now, (log) => log, added);
}

/**
 * Sets the oldest `since` of an open `review_commented` wait, so the bound keeps the hook records
 * after it while the log is under its cap; null when no review wait is open.
 */
export function keepForgeHookRecordsAfter(
  path: string,
  since: string | null,
  now = new Date(),
): Promise<void> {
  return updateForgeObservations(path, now, (log) => ({ ...log, keepHooksAfter: since }), []);
}

/**
 * Closes the open hook records of `toolUseId` at `endedAt`, under the file's lock. False when the
 * log holds no record of that tool call, so its end records the call instead.
 */
export function closeForgeHookRecords(
  path: string,
  toolUseId: string,
  endedAt: string,
  now = new Date(),
): Promise<boolean> {
  return withPrivateFileLock(path, async () => {
    const log = await readForgeObservations(path);
    if (log === null || !log.observations.some((record) => record.toolUseId === toolUseId))
      return false;
    const observations = closeHookObservations(log.observations, toolUseId, endedAt);
    await writePrivateJsonFile(path, {
      schemaVersion: 1,
      ...retainForgeObservations({ ...log, observations }, [], now),
    });
    return true;
  });
}
