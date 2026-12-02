// The forge observations of event resume (ADR-0696 part 2): what Lervo sessions' `PostToolUse`
// hooks saw their own `gh` and `git push` calls do, and the reviews and comments the forge poll
// found. One file per host, beside the hosted launch records, shared by every session, because one
// agent's session can make the review that ends another agent's wait. A rebuildable cache that
// covers the time before `agent.commitment.resumed` is recorded; it holds no command or body text.
import { randomUUID } from "node:crypto";
import { readdir, rm, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import {
  canonicalJson,
  closeHookObservations,
  EMPTY_FORGE_OBSERVATION_LOG,
  FORGE_OBSERVATION_AGE_MS,
  forgeObservationMarkerWindow,
  OPEN_HOOK_RECORD_MS,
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

/** Removes a marker file: a write that folded or recovered it, or a handler done with it. */
export async function clearForgeObservationMarker(file: string): Promise<void> {
  await rm(file, { force: true });
}

/**
 * A marker younger than this cannot have been folded yet: a write folds only markers older than
 * `MARKER_ABANDONED_MS`, and the margin covers the time between the check and the removal.
 */
const MARKER_UNFOLDED_MS = MARKER_ABANDONED_MS - 10_000;

/**
 * Removes a marker once its call is recorded. A handler that ran past a minute, as on a host that
 * slept mid-call, may find a write already folded its marker into the log as an unknown session's
 * window; under the log's lock it then removes that window, so its real record does not sit beside
 * a window that hides the shared account's comments for 7 days (pli_7af7d4b1). The window is the
 * marker's own, matched exactly; identical windows of other markers are records of their own, and
 * one is removed per marker.
 *
 * Call once per marker; a second call can remove another call's identical window (pli_3f78ed67).
 */
export async function settleForgeObservationMarker(
  path: string,
  file: string,
  marker: ForgeObservationMarker,
  now = new Date(),
): Promise<void> {
  if (now.getTime() - Date.parse(marker.occurredAt) <= MARKER_UNFOLDED_MS)
    return clearForgeObservationMarker(file);
  await withPrivateFileLock(path, async () => {
    const removed = await rm(file).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return false;
        throw error;
      },
    );
    if (removed) return;
    const stored = await readStoredObservations(path);
    if (stored === null) return;
    const window = canonicalJson(forgeObservationMarkerWindow(marker));
    const index = stored.observations.findIndex((record) => canonicalJson(record) === window);
    if (index < 0) return;
    await writePrivateJsonFile(path, {
      schemaVersion: 1,
      ...stored,
      observations: stored.observations.filter((_, position) => position !== index),
    });
  });
}

interface MarkerFile {
  readonly file: string;
  readonly marker: ForgeObservationMarker;
  /** Older than the log's 7 days: it hides nothing any more, and a write removes it. */
  readonly expired: boolean;
}

/**
 * The markers left beside the log, and whether any could not be read: an unreadable marker, or a
 * directory that does not list, makes the log unreadable to readers until a write recovers it.
 */
async function readMarkerFiles(
  path: string,
  now: Date,
): Promise<{ markers: MarkerFile[]; unreadable: boolean; unreadableFiles: string[] }> {
  const directory = forgeObservationMarkersDirectory(path);
  let names: string[];
  try {
    names = await readdir(directory);
  } catch (error) {
    const absent = (error as NodeJS.ErrnoException).code === "ENOENT";
    return { markers: [], unreadable: !absent, unreadableFiles: [] };
  }
  const markers: MarkerFile[] = [];
  const unreadableFiles: string[] = [];
  for (const name of names.filter((entry) => entry.endsWith(".json") && !entry.startsWith("."))) {
    const file = resolve(directory, name);
    const read = await readPrivateJsonFile(file, MAX_MARKER_BYTES);
    // Gone between the listing and the read: its handler or a write had already put its record
    // or window in the log, which a reader reads after the markers.
    if (read.status === "absent") continue;
    const marker = read.status === "read" ? parseForgeObservationMarker(read.value) : null;
    if (marker === null) {
      unreadableFiles.push(file);
      continue;
    }
    const expired = now.getTime() - Date.parse(marker.occurredAt) > FORGE_OBSERVATION_AGE_MS;
    markers.push({ file, marker, expired });
  }
  return { markers, unreadable: unreadableFiles.length > 0, unreadableFiles };
}

/**
 * The kept log, with each marker a handler left as an unknown session's window: no records when
 * the file does not exist yet, and null when the file or a marker cannot be read or holds a record
 * that is not one, which leaves review waits unchecked.
 *
 * The markers are read first and the log after them. Every writer writes the log before it
 * removes a marker, so a marker gone by the time it is listed has its record or window in the log
 * read next; reading both at once could see neither. `afterMarkers` runs between the two reads,
 * for tests.
 */
export async function readForgeObservations(
  path: string,
  now = new Date(),
  afterMarkers: () => Promise<void> = async () => undefined,
): Promise<ForgeObservationLog | null> {
  const read = await readMarkerFiles(path, now);
  await afterMarkers();
  const log = await readStoredObservations(path);
  if (log === null || read.unreadable) return null;
  const markers = read.markers.filter(({ expired }) => !expired);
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
 * Where the watermark goes when markers that do not read are removed: never earlier than it is,
 * and past every window such a marker could hold. A marker is written when its call starts or
 * ends, and its window ends at most `OPEN_HOOK_RECORD_MS` after that, so its file's modification
 * time bounds it (pli_f1277f70). A file already gone was cleared by its handler after recording;
 * one whose time cannot be read otherwise counts as written now.
 */
async function unreadableMarkersThrough(
  files: readonly string[],
  stored: string | null,
  now: Date,
): Promise<string> {
  const written = await Promise.all(
    files.map((file) =>
      stat(file).then(
        (status) => status.mtimeMs + OPEN_HOOK_RECORD_MS,
        (error: NodeJS.ErrnoException) =>
          error.code === "ENOENT" ? now.getTime() : now.getTime() + OPEN_HOOK_RECORD_MS,
      ),
    ),
  );
  return new Date(
    Math.max(now.getTime(), stored === null ? 0 : Date.parse(stored), ...written),
  ).toISOString();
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
    const stored = (await readStoredObservations(path)) ?? {
      ...EMPTY_FORGE_OBSERVATION_LOG,
      hookEvictedThrough: now.toISOString(),
    };
    const read = await readMarkerFiles(path, now);
    // A marker that does not read is recovered as an unreadable log is: it goes, and the
    // watermark moves past every window it could have held, so no comment of the shared account
    // from before then is anyone's.
    const log =
      read.unreadableFiles.length === 0
        ? stored
        : {
            ...stored,
            hookEvictedThrough: await unreadableMarkersThrough(
              read.unreadableFiles,
              stored.hookEvictedThrough,
              now,
            ),
          };
    const abandoned = read.markers.filter(
      ({ marker }) => now.getTime() - Date.parse(marker.occurredAt) > MARKER_ABANDONED_MS,
    );
    const windows = abandoned
      .filter(({ expired }) => !expired)
      .map(({ marker }) => forgeObservationMarkerWindow(marker));
    const kept = retainForgeObservations(change(log), [...added, ...windows], now);
    await writePrivateJsonFile(path, { schemaVersion: 1, ...kept });
    // Folded markers live on in the log; expired ones hide nothing. All of these files go.
    await Promise.all(
      [...abandoned.map(({ file }) => file), ...read.unreadableFiles].map(
        clearForgeObservationMarker,
      ),
    );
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
