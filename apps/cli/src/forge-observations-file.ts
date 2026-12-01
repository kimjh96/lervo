// The forge observations of event resume (ADR-0696 part 2): what Lervo sessions' `PostToolUse`
// hooks saw their own `gh` and `git push` calls do, and the reviews and comments the forge poll
// found. One file per host, beside the hosted launch records, shared by every session, because one
// agent's session can make the review that ends another agent's wait. A rebuildable cache that
// covers the time before `agent.commitment.resumed` is recorded; it holds no command or body text.
import { randomUUID } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import {
  closeHookObservations,
  EMPTY_FORGE_OBSERVATION_LOG,
  FORGE_OBSERVATION_AGE_MS,
  forgeObservationMarkerWindow,
  parseForgeObservation,
  parseForgeObservationMarker,
  retainForgeObservations,
  type ForgeObservation,
  type ForgeObservationLog,
  type ForgeObservationMarker,
} from "@lervo/repository-knowledge";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";

/** 512 records of identifiers and times stay far below this. */
const MAX_FILE_BYTES = 1024 * 1024;
/** A marker is two fields. */
const MAX_MARKER_BYTES = 1024;
/**
 * A handler runs within the hook's 15-second budget, so a marker older than this was left by one
 * that will never clear it, and a write folds it into the file.
 */
const MARKER_ABANDONED_MS = 60_000;

/** Where the observations live: beside the hosted launch records. */
export function forgeObservationsPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "forge-observations.json");
}

const TIME = (value: unknown): value is string =>
  typeof value === "string" && Number.isFinite(Date.parse(value));

/**
 * Where handlers leave their markers (`pli_c0efda37`): one small file each, beside the log, so a
 * handler marks its call without the log's lock, the very step that may fail.
 */
export function forgeObservationMarkersDirectory(path: string): string {
  return resolve(dirname(path), "forge-observation-markers");
}

/** Leaves a marker for a call the handler is about to record, and returns its file. */
export async function leaveForgeObservationMarker(
  path: string,
  marker: ForgeObservationMarker,
): Promise<string> {
  const file = resolve(
    forgeObservationMarkersDirectory(path),
    `${Date.parse(marker.occurredAt)}-${randomUUID()}.json`,
  );
  await writePrivateJsonFile(file, { schemaVersion: 1, ...marker });
  return file;
}

/** Removes a marker once its call is recorded. */
export async function clearForgeObservationMarker(file: string): Promise<void> {
  await rm(file, { force: true });
}

interface MarkerFile {
  readonly file: string;
  readonly marker: ForgeObservationMarker;
  /** Older than the log's 7 days: it hides nothing any more, and a write removes it. */
  readonly expired: boolean;
}

/**
 * The markers left beside the log: none when there are none, and null when one cannot be read, as
 * an unreadable log is.
 */
async function readMarkerFiles(path: string, now: Date): Promise<MarkerFile[] | null> {
  const directory = forgeObservationMarkersDirectory(path);
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    return null;
  }
  const markers: MarkerFile[] = [];
  for (const name of names.filter((entry) => entry.endsWith(".json") && !entry.startsWith("."))) {
    const file = resolve(directory, name);
    const read = await readPrivateJsonFile(file, MAX_MARKER_BYTES);
    // One cleared between the listing and the read was recorded after all.
    if (read.status === "absent") continue;
    const marker = read.status === "read" ? parseForgeObservationMarker(read.value) : null;
    if (marker === null) return null;
    const expired = now.getTime() - Date.parse(marker.occurredAt) > FORGE_OBSERVATION_AGE_MS;
    markers.push({ file, marker, expired });
  }
  return markers;
}

/** The markers still within the log's 7 days; null when one cannot be read. */
async function readMarkers(path: string, now: Date): Promise<MarkerFile[] | null> {
  const markers = await readMarkerFiles(path, now);
  return markers === null ? null : markers.filter(({ expired }) => !expired);
}

/**
 * The kept log, with each marker a handler left as an unknown session's window: no records when
 * the file does not exist yet, and null when the file or a marker cannot be read or holds a record
 * that is not one, which leaves review waits unchecked.
 */
export async function readForgeObservations(
  path: string,
  now = new Date(),
): Promise<ForgeObservationLog | null> {
  const [log, markers] = await Promise.all([readStoredObservations(path), readMarkers(path, now)]);
  if (log === null || markers === null) return null;
  if (markers.length === 0) return log;
  return {
    ...log,
    observations: [
      ...log.observations,
      ...markers.map(({ marker }) => forgeObservationMarkerWindow(marker)),
    ],
  };
}

/** The log as the file holds it, without markers; null when it cannot be read. */
async function readStoredObservations(path: string): Promise<ForgeObservationLog | null> {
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
 * account from before then reads as unattributed afterwards, never as someone else's. Markers no
 * handler will clear join the file as windows, and their files go once it is written.
 */
function updateForgeObservations(
  path: string,
  now: Date,
  change: (log: ForgeObservationLog) => ForgeObservationLog,
  added: readonly ForgeObservation[],
): Promise<void> {
  return withPrivateFileLock(path, async () => {
    // A replaced file lost every record it held: the watermark covers all of them.
    const log = (await readStoredObservations(path)) ?? {
      ...EMPTY_FORGE_OBSERVATION_LOG,
      hookEvictedThrough: now.toISOString(),
    };
    const abandoned = ((await readMarkerFiles(path, now)) ?? []).filter(
      ({ marker }) => now.getTime() - Date.parse(marker.occurredAt) > MARKER_ABANDONED_MS,
    );
    const windows = abandoned
      .filter(({ expired }) => !expired)
      .map(({ marker }) => forgeObservationMarkerWindow(marker));
    const kept = retainForgeObservations(change(log), [...added, ...windows], now);
    await writePrivateJsonFile(path, { schemaVersion: 1, ...kept });
    // Folded markers live on in the log; expired ones hide nothing. Both files go.
    await Promise.all(abandoned.map(({ file }) => clearForgeObservationMarker(file)));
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
    const log = await readStoredObservations(path);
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
