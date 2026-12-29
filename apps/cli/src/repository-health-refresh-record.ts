// What became of the last refresh of a repository's health (ADR-1126), so that a prompt that finds
// health old can say why. The resident writes it around each refresh; only the health reader reads it.
import { resolve } from "node:path";

import type { RepositoryHealthRefreshV1 } from "@lervo/application-contract";
import {
  inspectKnowledgeResidentHealth,
  readPrivateJsonFile,
  residentCycleFailure,
  RESIDENT_FAILURE_CODE,
  writePrivateJsonFile,
} from "@lervo/repository-knowledge-runtime";

import type { RefreshProjections } from "./resident-projection-process.js";

const REFRESH_RECORD_PATH = ".lervo/state/repository-health-refresh.json";
/** Three times and a code; anything longer is not this record. */
const REFRESH_RECORD_MAXIMUM_BYTES = 1024;

interface RefreshRecord {
  schemaVersion: 1;
  /** When the resident asked for the refresh; it can wait behind other repositories' first. */
  askedAt: string;
  /** Null while it waits or runs. */
  endedAt: string | null;
  /** The last failure, kept until a refresh succeeds. It holds the code alone, never a text. */
  failure: { code: string; at: string } | null;
}

const isTime = (value: unknown): value is string =>
  typeof value === "string" && Number.isFinite(Date.parse(value));

function refreshRecord(value: unknown): RefreshRecord | null {
  const record = value as Partial<RefreshRecord> | null;
  if (record?.schemaVersion !== 1 || !isTime(record.askedAt)) return null;
  if (record.endedAt !== null && !isTime(record.endedAt)) return null;
  const { failure } = record;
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
    const last = (await readRecord(root))?.failure ?? null;
    await write(root, { askedAt, endedAt: null, failure: last });
    try {
      await refresh(root, movedAt, signal);
      await write(root, { askedAt, endedAt: now().toISOString(), failure: null });
    } catch (error) {
      // A resident that stops ends its wait; that says nothing about the refresh.
      if (!signal.aborted) {
        const at = now().toISOString();
        const { code } = residentCycleFailure(error, root);
        await write(root, { askedAt, endedAt: at, failure: { code, at } });
      }
      throw error;
    }
  };
}

/** Why this repository's health is not refreshed, from the resident's presence and its record. */
export async function healthRefreshCause(
  root: string,
  now: Date,
): Promise<RepositoryHealthRefreshV1> {
  const [resident, record] = await Promise.all([
    inspectKnowledgeResidentHealth(root, now).catch(() => null),
    readRecord(root),
  ]);
  if (resident === null) return { state: "resident_unread", code: "resident_unread", since: null };
  if (resident.status === "not_running")
    return { state: "resident_not_running", code: "resident_not_running", since: null };
  if (record === null)
    return { state: "unrecorded", code: "health_refresh_unrecorded", since: null };
  if (record.failure !== null)
    return { state: "failed", code: record.failure.code, since: record.failure.at };
  return record.endedAt === null
    ? { state: "unfinished", code: "health_refresh_unfinished", since: record.askedAt }
    : { state: "not_asked", code: "health_refresh_not_asked", since: record.askedAt };
}
