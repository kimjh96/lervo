// What the pre-tool hook already told each session of its work (ADR-0700, pli_98646d07), kept in
// the host's private `work-told.json` beside the launch records: the last change of the turn's own
// record, and how far the session has read its agent's other records. Digests, IDs, and times only.
import { dirname, resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";

interface ToldFile {
  /** By place (`workToldPlace`), the last change of the turn's record told: `<itemId>@<revision>`. */
  readonly told: Record<string, string>;
  /** By place, how many of the store's changes the session has read. */
  readonly seen: Record<string, number>;
  /** The places whose session was told that its work could not be read, and that did not read since. */
  readonly behind: readonly string[];
}

/** Written for a later version that has to tell its own file apart; this one reads every version. */
const TOLD_FILE_VERSION = 1;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_SESSIONS = 256;
/** Of the repository's digest, past its `sha256:`. */
const REPOSITORY_CHARACTERS = [7, 23] as const;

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
    behind: Array.isArray(value.behind)
      ? value.behind.filter((place) => typeof place === "string")
      : [],
  } as ToldFile;
}

/** Puts the place last, so the oldest are the ones dropped; undefined leaves it out. */
function keptLast<T>(
  map: Record<string, T>,
  place: string,
  value: T | undefined,
): Record<string, T> {
  const { [place]: _, ...others } = map;
  if (value === undefined) return others;
  return Object.fromEntries([...Object.entries(others), [place, value]].slice(-MAX_SESSIONS));
}

/**
 * Where the session's entry is kept for the repository at `evidenceRoot`. Each repository counts its
 * own changes, so a place read in one says nothing of another (Orin on #3046).
 */
export const workToldPlace = (sessionDigest: string, evidenceRoot: string): string =>
  `${sessionDigest}@${sha256(evidenceRoot).slice(...REPOSITORY_CHARACTERS)}`;

/** What a session was told: the last change of its turn's record, and how far it has read. */
export interface WorkTold {
  readonly key?: string | undefined;
  /** The number of changes in the records when it last read; undefined when it never read. */
  readonly seen?: number | undefined;
}

const toldAt = ({ told, seen }: ToldFile, place: string): WorkTold => ({
  key: told[place],
  seen: seen[place],
});

/** The file with `place` saying `now`, last; an entry that says nothing is left out. */
function withTold(file: ToldFile, place: string, now: WorkTold): ToldFile {
  return {
    told: keptLast(file.told, place, now.key),
    seen: keptLast(file.seen, place, now.seen),
    behind: file.behind.filter((each) => each !== place),
  };
}

/** What the session was told so far in the place's repository. */
export async function workToldSoFar(
  path: string,
  place: string,
): Promise<WorkTold & { readonly behind: boolean }> {
  const file = await readTold(path);
  return { ...toldAt(file, place), behind: file.behind.includes(place) };
}

/** Changes the file as one writer at a time; `next` answers what to write, or null for nothing. */
const changeTold = <T>(
  path: string,
  next: (file: ToldFile) => { readonly file: ToldFile | null; readonly result: T },
  waitMs: number,
): Promise<T> =>
  withPrivateFileLock(
    path,
    async () => {
      const { file, result } = next(await readTold(path));
      if (file !== null)
        await writePrivateJsonFile(path, { schemaVersion: TOLD_FILE_VERSION, ...file });
      return result;
    },
    { waitMs },
  );

/**
 * Takes what lies between `before` and `now` for one answer to tell, so that a call beside it does
 * not tell it too. False when another call took some of it since `before` was read.
 */
export const claimWorkTold = (
  path: string,
  place: string,
  { before, now }: { readonly before: WorkTold; readonly now: WorkTold },
  waitMs: number,
): Promise<boolean> =>
  changeTold(
    path,
    (file) => {
      const kept = toldAt(file, place);
      return kept.key === before.key && kept.seen === before.seen
        ? { file: withTold(file, place, now), result: true }
        : { file: null, result: false };
    },
    waitMs,
  );

/** The earlier of two places; none is the earliest, since the session then reads from its launch. */
const earlierPlace = (left: number | undefined, right: number | undefined): number | undefined =>
  left === undefined || right === undefined ? undefined : Math.min(left, right);

/**
 * Gives back what `claimWorkTold` took for an answer that went out without it. What another call
 * took after it is given back with it: told twice, never lost.
 */
export const returnWorkTold = (
  path: string,
  place: string,
  { before, now }: { readonly before: WorkTold; readonly now: WorkTold },
  waitMs: number,
): Promise<void> =>
  changeTold(
    path,
    (file) => {
      const kept = toldAt(file, place);
      const back: WorkTold = {
        key: kept.key === now.key ? before.key : kept.key,
        seen: earlierPlace(before.seen, kept.seen),
      };
      return { file: withTold(file, place, back), result: undefined };
    },
    waitMs,
  );

/**
 * Notes that the session was told that its work is not read yet; `claimWorkTold` clears it. A cold
 * process takes many calls to read a long history, and each would say the same line.
 */
export const noteWorkBehind = (path: string, place: string, waitMs: number): Promise<void> =>
  changeTold(
    path,
    (file) =>
      file.behind.includes(place)
        ? { file: null, result: undefined }
        : {
            file: { ...file, behind: [...file.behind, place].slice(-MAX_SESSIONS) },
            result: undefined,
          },
    waitMs,
  );
