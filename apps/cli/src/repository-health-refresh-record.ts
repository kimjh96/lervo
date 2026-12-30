// What became of the last refresh of a repository's health (ADR-1126), so that a prompt that finds
// health old can say why. The resident writes it around each refresh; only the health reader reads it.
import { resolve } from "node:path";

import type { RepositoryHealthRefreshV1 } from "@lervo/application-contract";
import {
  inspectKnowledgeResidentHealth,
  readPrivateJsonFile,
  residentCycleFailure,
  RESIDENT_FAILURE_CODE,
  RESIDENT_PROJECTION_MAXIMUM_AGE_MILLISECONDS,
  writePrivateJsonFile,
} from "@lervo/repository-knowledge-runtime";

import type { RefreshProjections } from "./resident-projection-process.js";
import { SLOW_REFRESH_CODE } from "./slow-projection-line.js";
import { SLOW_PROJECTION_MILLISECONDS } from "./slow-projection-watch.js";

const REFRESH_RECORD_PATH = ".lervo/state/repository-health-refresh.json";
/** Five times and a code; anything longer is not this record. */
const REFRESH_RECORD_MAXIMUM_BYTES = 1024;

interface RefreshRecord {
  schemaVersion: 1;
  /** When the resident asked for the refresh; it can wait behind other repositories' first. */
  askedAt: string;
  /** Null while it waits or runs. */
  endedAt: string | null;
  /** The last failure, kept until a refresh succeeds. It holds the code alone, never a text. */
  failure: { code: string; at: string } | null;
  /** The last refresh that ended well, kept while a later one waits, runs, or fails. */
  succeeded: { askedAt: string; endedAt: string } | null;
}

const isTime = (value: unknown): value is string =>
  typeof value === "string" && Number.isFinite(Date.parse(value));

function refreshRecord(value: unknown): RefreshRecord | null {
  const record = value as Partial<RefreshRecord> | null;
  if (record?.schemaVersion !== 1 || !isTime(record.askedAt)) return null;
  if (record.endedAt !== null && !isTime(record.endedAt)) return null;
  const { failure, succeeded } = record;
  if (succeeded !== null && !(isTime(succeeded?.askedAt) && isTime(succeeded.endedAt))) return null;
  if (failure === null) return record as RefreshRecord;
  return typeof failure?.code === "string" &&
    RESIDENT_FAILURE_CODE.test(failure.code) &&
    isTime(failure.at)
    ? (record as RefreshRecord)
    : null;
}

async function readRecord(root: string): Promise<RefreshRecord | null> {
  const path = resolve(root, REFRESH_RECORD_PATH);
  const read = await readPrivateJsonFile(path, REFRESH_RECORD_MAXIMUM_BYTES);
  return read.status === "read" ? refreshRecord(read.value) : null;
}

/**
 * The same refresh, with what became of it kept beside the health it refreshes. A record that
 * cannot be written never fails a refresh; `onUnrecorded` hears of each, because the record then
 * still tells of an earlier refresh.
 */
export function recordedRefresh(
  refresh: RefreshProjections,
  onUnrecorded: (root: string, error: unknown) => void,
  now: () => Date = () => new Date(),
): RefreshProjections {
  const write = (root: string, record: Omit<RefreshRecord, "schemaVersion">) =>
    writePrivateJsonFile(resolve(root, REFRESH_RECORD_PATH), { schemaVersion: 1, ...record }).catch(
      (error: unknown) => onUnrecorded(root, error),
    );
  return async (root, movedAt, signal) => {
    const askedAt = now().toISOString();
    const last = await readRecord(root);
    const succeeded = last?.succeeded ?? null;
    await write(root, { askedAt, endedAt: null, failure: last?.failure ?? null, succeeded });
    try {
      await refresh(root, movedAt, signal);
      const endedAt = now().toISOString();
      await write(root, { askedAt, endedAt, failure: null, succeeded: { askedAt, endedAt } });
    } catch (error) {
      // A resident that stops ends its wait; that says nothing about the refresh.
      if (!signal.aborted) {
        const at = now().toISOString();
        const { code } = residentCycleFailure(error, root);
        await write(root, { askedAt, endedAt: at, failure: { code, at }, succeeded });
      }
      throw error;
    }
  };
}

const span = (from: string, to: string) => Date.parse(to) - Date.parse(from);

/**
 * What a record says of health that is old. A refresh asked for long ago comes first, because no
 * other starts until it ends; one asked for just now does not hide what went wrong before it.
 */
function recordedCause(record: RefreshRecord, now: Date): RepositoryHealthRefreshV1 {
  const { askedAt, endedAt, failure, succeeded } = record;
  const unfinished = {
    state: "unfinished",
    code: "health_refresh_unfinished",
    since: askedAt,
    tookMilliseconds: null,
  } as const;
  if (endedAt === null && span(askedAt, now.toISOString()) >= SLOW_PROJECTION_MILLISECONDS)
    return unfinished;
  if (failure !== null)
    return { state: "failed", code: failure.code, since: failure.at, tookMilliseconds: null };
  // Health ages from the start of its refresh, not from its asking. Old before the resident is due
  // to ask again, it was well on its way when it was written; later, that refresh explains nothing.
  const took = succeeded === null ? 0 : span(succeeded.askedAt, succeeded.endedAt);
  if (
    succeeded !== null &&
    took >= SLOW_PROJECTION_MILLISECONDS &&
    span(succeeded.endedAt, now.toISOString()) < RESIDENT_PROJECTION_MAXIMUM_AGE_MILLISECONDS
  )
    return {
      state: "slow",
      code: SLOW_REFRESH_CODE,
      since: succeeded.askedAt,
      tookMilliseconds: took,
    };
  if (endedAt === null) return unfinished;
  return {
    state: "not_asked",
    code: "health_refresh_not_asked",
    since: askedAt,
    tookMilliseconds: null,
  };
}

/** Why this repository's health is not refreshed, from the resident's presence and its record. */
export async function healthRefreshCause(
  root: string,
  now: Date,
): Promise<RepositoryHealthRefreshV1> {
  const untimed = { since: null, tookMilliseconds: null };
  let resident;
  try {
    resident = await inspectKnowledgeResidentHealth(root, now);
  } catch (error) {
    return { state: "resident_unread", code: residentCycleFailure(error, root).code, ...untimed };
  }
  if (resident.status === "not_running")
    return { state: "resident_not_running", code: "resident_not_running", ...untimed };
  const record = await readRecord(root);
  return record === null
    ? { state: "unrecorded", code: "health_refresh_unrecorded", ...untimed }
    : recordedCause(record, now);
}
