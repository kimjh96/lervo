// What the pre-tool hook already told each session of its work (ADR-0700, pli_98646d07), kept in
// the host's private `work-told.json` beside the launch records: the last change of the turn's own
// record, and how far the session has read its agent's other records. Digests, IDs, and times only.
import { dirname, resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";

interface ToldFile {
  /** By session digest, the last change of the turn's record told: `<itemId>@<revision>`. */
  readonly told: Record<string, string>;
  /** By session digest, the place in the store's order of changes up to which the session read. */
  readonly seen: Record<string, number>;
}

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_SESSIONS = 256;

export function workToldPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "work-told.json");
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isSeen = (value: unknown): value is number => Number.isSafeInteger(value);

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

/** What a session was told: the last change of its turn's record, and how far it has read. */
export interface WorkTold {
  readonly key?: string | undefined;
  /** The number of changes in the records when it last read; undefined when it never read. */
  readonly seen?: number | undefined;
}

/** What the session at `digest` was told so far; an entry from before (a time) reads as none. */
export async function workToldSoFar(path: string, digest: string): Promise<WorkTold> {
  const { told, seen } = await readTold(path);
  return { key: told[digest], seen: seen[digest] };
}

/**
 * Keeps what an answer that is out told the session: a change of its turn's record, and how far it
 * has read. A call that another answer overtook moves the place back for nobody.
 */
export async function keepWorkTold(
  path: string,
  digest: string,
  { key, seen }: WorkTold,
  options: { readonly waitMs?: number } = {},
): Promise<void> {
  await withPrivateFileLock(
    path,
    async () => {
      const file = await readTold(path);
      const place = Math.max(seen ?? 0, file.seen[digest] ?? 0);
      const next = {
        told: key === undefined ? file.told : keptLast(file.told, digest, key),
        seen: seen === undefined ? file.seen : keptLast(file.seen, digest, place),
      };
      await writePrivateJsonFile(path, { schemaVersion: 1, ...next });
    },
    options,
  );
}
