// ADR-0700: the calls the core offers a running turn, kept in one private file per session beside
// the launch records until the turn ends. The core writes an offer; the session's pre-tool hook
// takes each once, and keeps it as told only after its answer is out; the turn's end reads what
// was told and removes the file. Only this module reads or writes these files; it stores and
// decides nothing about the records.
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

/**
 * An offer as kept: `taken` once a hook took it, so no other hook of the turn tells it again;
 * `toldAt` once that hook's answer was out. A hook whose answer came too late puts its calls back
 * untaken; one taken and never told, such as by a hook that exited first, is called after the turn.
 */
interface Kept extends WorkOffer {
  readonly taken: boolean;
  readonly toldAt: string | null;
}

/** The calls a session was offered, taken or not, as its file was read. */
export interface OfferedCalls {
  has(call: Pick<WorkOffer, "itemId" | "revision">): boolean;
}

/** What a hook does with one offer: tells it, leaves it for a later hook, or drops it. */
export type OfferTake = "take" | "leave" | "drop";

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
    typeof value.taken === "boolean" &&
    // The turn's end counts a told call's commits from this time, so it must be one.
    (value.toldAt === null ||
      (typeof value.toldAt === "string" && Number.isFinite(Date.parse(value.toldAt)))) &&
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

  /** The calls the session was offered already, taken or not. */
  async of(digest: string): Promise<OfferedCalls> {
    const path = fileOf(this.directory, digest);
    const keys = new Set((await exists(path)) ? (await readKept(path)).map(keyOf) : []);
    return { has: (call) => keys.has(keyOf(call)) };
  }

  /** Offers the call to the session's running turn, once; false when it was not kept. */
  async offer(digest: string, offer: WorkOffer): Promise<boolean> {
    await removeStale(this.directory, Date.parse(offer.offeredAt));
    const path = fileOf(this.directory, digest);
    return withPrivateFileLock(path, async () => {
      const kept = await readKept(path);
      if (kept.length >= MAXIMUM_OFFERS || kept.some((one) => keyOf(one) === keyOf(offer)))
        return false;
      await writeKept(path, [...kept, { ...offer, taken: false, toldAt: null }]);
      return true;
    });
  }

  /**
   * The hook's take: of the offers no hook took yet, in order, each `decide` takes is kept as
   * taken, each it leaves stays for a later hook, as one this answer has no room for, and each it
   * drops is gone, as one the records left behind; its record calls anew. It waits for the file no
   * longer than `waitMs`, the hook's time left, and takes nothing once `answeredWithout` aborted,
   * even with the file in hand: that hook answered without the calls, so they stay for the next
   * one. A hook whose answer went out after the take puts its calls back (`putBack`). A taken offer
   * is told only once its answer is out (`shown`); one neither shown nor put back, such as by a
   * hook that exited first, is called after the turn. With no file, it reads nothing else and takes
   * no lock.
   */
  async take(
    digest: string,
    decide: (offer: WorkOffer) => OfferTake,
    within: { readonly waitMs: number; readonly answeredWithout?: AbortSignal },
  ): Promise<WorkOffer[]> {
    const path = fileOf(this.directory, digest);
    const { waitMs, answeredWithout } = within;
    if (waitMs <= 0 || !(await exists(path))) return [];
    return withPrivateFileLock(
      path,
      async () => {
        if (answeredWithout?.aborted === true) return [];
        const kept = await readKept(path);
        const taken: WorkOffer[] = [];
        const next = kept.flatMap((one): Kept[] => {
          if (one.taken) return [one];
          const { taken: _untaken, toldAt: _untold, ...offer } = one;
          const decided = decide(offer);
          if (decided === "drop") return [];
          if (decided === "leave") return [one];
          taken.push(offer);
          return [{ ...one, taken: true }];
        });
        if (next.length !== kept.length || taken.length > 0) await writeKept(path, next);
        return taken;
      },
      { waitMs },
    );
  }

  /**
   * After the hook's answer is out: the taken calls it showed, kept as told at `now`. A file the
   * turn's end removed already stays removed; its calls were called after the turn.
   */
  shown(
    digest: string,
    calls: readonly Pick<WorkOffer, "itemId" | "revision">[],
    now: string,
  ): Promise<void> {
    return this.settleTaken(digest, calls, (one) => ({ ...one, toldAt: now }));
  }

  /**
   * A hook whose answer went out without the calls it took: each still taken and untold is no
   * longer taken, so the next take tells it (pli_fe059a9c). A file the turn's end removed already
   * stays removed; its calls were called after the turn.
   */
  putBack(digest: string, calls: readonly Pick<WorkOffer, "itemId" | "revision">[]): Promise<void> {
    return this.settleTaken(digest, calls, (one) => ({ ...one, taken: false }));
  }

  /** What one hook's answer made of the calls it took and nobody told yet, under the file's lock. */
  private async settleTaken(
    digest: string,
    calls: readonly Pick<WorkOffer, "itemId" | "revision">[],
    settle: (one: Kept) => Kept,
  ): Promise<void> {
    const path = fileOf(this.directory, digest);
    if (calls.length === 0 || !(await exists(path))) return;
    const keys = new Set(calls.map(keyOf));
    await withPrivateFileLock(path, async () => {
      const kept = await readKept(path);
      const untold = (one: Kept) => one.taken && one.toldAt === null && keys.has(keyOf(one));
      if (kept.some(untold))
        await writeKept(
          path,
          kept.map((one) => (untold(one) ? settle(one) : one)),
        );
    });
  }

  /** The turn's end: the calls the session was told while it ran. */
  async told(digest: string): Promise<WorkToldCall[]> {
    const path = fileOf(this.directory, digest);
    if (!(await exists(path))) return [];
    return (await readKept(path)).flatMap(({ itemId, revision, shown, toldAt }) =>
      toldAt === null ? [] : [{ itemId, revision, shown, toldAt }],
    );
  }

  /** After the turn's end is written: what was not told is called after the turn instead. */
  async clear(digest: string): Promise<void> {
    await rm(fileOf(this.directory, digest), { force: true });
  }
}
