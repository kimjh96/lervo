// ADR-0700: the calls the core offers a running turn, kept in one private file per session beside
// the launch records until the turn ends. The core writes an offer; the session's pre-tool hook
// takes each once and keeps when; the turn's end reads what was taken and removes the file. Only
// this module reads or writes these files; it stores and decides nothing about the records.
import { lstat, readdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { readPrivateJsonFile, writePrivateJsonFile } from "@lervo/repository-knowledge-runtime";
import type { WorkToldCall } from "@lervo/repository-knowledge";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";

/** A call offered to a running turn, with the text the call would start a turn with. */
export interface WorkOffer extends Omit<WorkToldCall, "toldAt"> {
  readonly text: string;
  readonly offeredAt: string;
}

interface Kept extends WorkOffer {
  readonly toldAt: string | null;
}

/** Offers of one session past this many are left for its turn's end to deliver as calls. */
const MAXIMUM_OFFERS = 32;
const MAXIMUM_FILE_BYTES = 2 * 1024 * 1024;
/** A session's file this old outlived every turn that could take it; the next offer removes it. */
export const OFFER_FILE_RETENTION_MS = 24 * 60 * 60 * 1000;

/** Where the offers to a host's running turns are kept. */
export function workOffersDirectory(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "work-offers");
}

const fileOf = (directory: string, digest: string): string =>
  resolve(directory, `${digest.replace(/[^a-z0-9]/giu, "-")}.json`);

const keyOf = (offer: Pick<WorkOffer, "itemId" | "revision">): string =>
  `${offer.itemId}@${offer.revision}`;

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function isKept(value: unknown): value is Kept {
  if (!isObject(value)) return false;
  return (
    typeof value.itemId === "string" &&
    Number.isSafeInteger(value.revision) &&
    typeof value.text === "string" &&
    typeof value.offeredAt === "string" &&
    (value.toldAt === null || typeof value.toldAt === "string") &&
    Array.isArray(value.shown)
  );
}

async function readKept(path: string): Promise<Kept[]> {
  const file = await readPrivateJsonFile(path, MAXIMUM_FILE_BYTES);
  if (file.status !== "read" || !isObject(file.value)) return [];
  const offers = file.value.offers;
  return Array.isArray(offers) ? offers.filter(isKept) : [];
}

const writeKept = (path: string, offers: readonly Kept[]) =>
  writePrivateJsonFile(path, { schemaVersion: 1, offers });

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

/** Removes the files of sessions whose turns ended unseen, such as while no core ran. */
async function removeStale(directory: string, nowMs: number): Promise<void> {
  const names = await readdir(directory).catch(() => [] as string[]);
  for (const name of names) {
    const path = resolve(directory, name);
    const stat = await lstat(path).catch(() => null);
    if (stat?.isFile() === true && nowMs - stat.mtimeMs > OFFER_FILE_RETENTION_MS)
      await rm(path, { force: true }).catch(() => undefined);
  }
}

/** The file of offers for each session, for the core and the session's hook alike. */
export class WorkOffers {
  constructor(private readonly directory: string = workOffersDirectory()) {}

  /** Whether the call was offered to the session already, taken or not. */
  async has(digest: string, call: Pick<WorkOffer, "itemId" | "revision">): Promise<boolean> {
    const path = fileOf(this.directory, digest);
    if (!(await exists(path))) return false;
    return (await readKept(path)).some((kept) => keyOf(kept) === keyOf(call));
  }

  /** Offers the call to the session's running turn, once; false when it was not kept. */
  async offer(digest: string, offer: WorkOffer): Promise<boolean> {
    await removeStale(this.directory, Date.parse(offer.offeredAt));
    const path = fileOf(this.directory, digest);
    return withPrivateFileLock(path, async () => {
      const kept = await readKept(path);
      if (kept.length >= MAXIMUM_OFFERS || kept.some((one) => keyOf(one) === keyOf(offer)))
        return false;
      await writeKept(path, [...kept, { ...offer, toldAt: null }]);
      return true;
    });
  }

  /**
   * The hook's take: each offer not taken yet that `current` still finds due, kept as told at
   * `now`. An offer the records left behind is dropped; its record calls anew. With no file, it
   * reads nothing else and takes no lock.
   */
  async take(
    digest: string,
    now: string,
    current: (offer: WorkOffer) => boolean,
  ): Promise<WorkOffer[]> {
    const path = fileOf(this.directory, digest);
    if (!(await exists(path))) return [];
    return withPrivateFileLock(path, async () => {
      const kept = await readKept(path);
      const taken: WorkOffer[] = [];
      const next = kept.flatMap((one): Kept[] => {
        if (one.toldAt !== null) return [one];
        const { toldAt: _untold, ...offer } = one;
        if (!current(offer)) return [];
        taken.push(offer);
        return [{ ...one, toldAt: now }];
      });
      if (next.length !== kept.length || taken.length > 0) await writeKept(path, next);
      return taken;
    });
  }

  /** The turn's end: the calls the session took while it ran. */
  async told(digest: string): Promise<WorkToldCall[]> {
    const path = fileOf(this.directory, digest);
    if (!(await exists(path))) return [];
    return (await readKept(path)).flatMap(({ itemId, revision, shown, toldAt }) =>
      toldAt === null ? [] : [{ itemId, revision, shown, toldAt }],
    );
  }

  /** After the turn's end is written: what was not taken is called after the turn instead. */
  async clear(digest: string): Promise<void> {
    await rm(fileOf(this.directory, digest), { force: true });
  }
}
