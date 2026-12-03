// What the pre-tool hook already told each session of its work (ADR-0700, pli_98646d07), kept in
// the host's private `work-told.json` beside the launch records: the last change of the turn's own
// record, and how far the session has read its agent's other records. Digests, IDs, and times only.
import { dirname, resolve } from "node:path";

import type { WorkSeen } from "@lervo/repository-knowledge";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";

interface ToldFile {
  /** By session digest, the last change of the turn's record told: `<itemId>@<revision>`. */
  readonly told: Record<string, string>;
  /** By session digest, how far the session has read its agent's other records. */
  readonly seen: Record<string, WorkSeen>;
}

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_SESSIONS = 256;

export function workToldPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "work-told.json");
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isSeen = (value: unknown): value is WorkSeen =>
  isObject(value) &&
  typeof value.at === "string" &&
  Array.isArray(value.keys) &&
  value.keys.every((key) => typeof key === "string");

async function readTold(path: string): Promise<ToldFile> {
  const file = await readPrivateJsonFile(path, MAX_FILE_BYTES);
  const value = file.status === "read" && isObject(file.value) ? file.value : {};
  const told = isObject(value.told) ? value.told : {};
  const seen = isObject(value.seen) ? value.seen : {};
  return {
    told: Object.fromEntries(Object.entries(told).filter(([, key]) => typeof key === "string")),
    seen: Object.fromEntries(Object.entries(seen).filter(([, mark]) => isSeen(mark))),
  } as ToldFile;
}

/** Puts the session last, so the oldest sessions are the ones dropped. */
function keptLast<T>(map: Record<string, T>, digest: string, value: T): Record<string, T> {
  const { [digest]: _, ...others } = map;
  return Object.fromEntries([...Object.entries(others), [digest, value]].slice(-MAX_SESSIONS));
}

async function update(path: string, change: (file: ToldFile) => ToldFile | null): Promise<void> {
  await withPrivateFileLock(path, async () => {
    const next = change(await readTold(path));
    if (next !== null) await writePrivateJsonFile(path, { schemaVersion: 1, ...next });
  });
}

/** True once for each change of the turn's record: the first tool call after it says it. */
export async function tellOnce(path: string, digest: string, key: string): Promise<boolean> {
  let first = false;
  await update(path, (file) => {
    if (file.told[digest] === key) return null;
    first = true;
    return { ...file, told: keptLast(file.told, digest, key) };
  });
  return first;
}

/**
 * Reads what the session has not been told since it last looked, and keeps `now` as how far it has
 * read. A session that never looked starts at `now` and is told nothing.
 */
export async function readSince<T>(
  path: string,
  digest: string,
  now: WorkSeen | null,
  since: (seen: WorkSeen) => readonly T[],
): Promise<readonly T[]> {
  let unread: readonly T[] = [];
  await update(path, (file) => {
    const before = file.seen[digest];
    if (before !== undefined) unread = since(before);
    if (now === null || JSON.stringify(before) === JSON.stringify(now)) return null;
    return { ...file, seen: keptLast(file.seen, digest, now) };
  });
  return unread;
}
