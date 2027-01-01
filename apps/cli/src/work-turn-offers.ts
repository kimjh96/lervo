// ADR-0700: the calls the core offers a running turn, kept in one private file per session beside
// the launch records until the turn ends. The core writes an offer; the session's pre-tool hook
// takes each once, and keeps it as told only after its answer is out; the turn's end reads what
// was told and removes the file. Only this module reads or writes these files; it stores and
// decides nothing about the records.
import { lstat, readdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { readPrivateJsonFile, writePrivateTextFile } from "@lervo/repository-knowledge-runtime";
import type { WorkToldCall } from "@lervo/repository-knowledge";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { withPrivateFileLock } from "./private-file-lock.js";
import type { CallForm, CallText } from "./work-call-forms.js";

/**
 * A call offered to a running turn, with the text the call would start a turn with and what its
 * shorter forms need, which an offer of an older core does not have.
 */
export interface WorkOffer
  extends Omit<WorkToldCall, "toldAt">, Pick<CallText, "text">, Partial<Omit<CallText, "text">> {
  readonly offeredAt: string;
}

/**
 * An offer as kept: `taken` once a hook took it, so no other hook of the turn tells it again;
 * `toldAt` once that hook's answer was out. A hook whose answer came too late puts its calls back
 * untaken; one taken and never told, such as by a hook that exited first, is called after the turn.
 * Once told, it no longer needs its short form, and keeps its text only while the turn was told less
 * than that: the agent then reads the whole from here (`readWhole`). One an answer only gave notice
 * of stays taken and untold until the agent reads the whole, so a turn that ends without reading it
 * is called again, with all of it.
 */
interface Kept extends WorkOffer {
  readonly taken: boolean;
  readonly toldAt: string | null;
  /** Whether the turn was given notice of the call, and not the call itself. */
  readonly noticed?: true;
  /** The messages whose owner's words the turn was shown with this call. */
  readonly ownerWordsShown?: readonly string[];
}

/** A call as a hook's answer told it. */
export interface ToldOffer
  extends
    Pick<WorkOffer, "itemId" | "revision">,
    Pick<CallForm, "ownerWordsShown" | "whole" | "tells"> {}

/**
 * What became of an offer: `offered` now, `kept` from before, or `full`, when the session has no
 * place for it and its call waits.
 */
export type OfferKept = "offered" | "kept" | "full";

/** The calls a session was offered, taken or not, as its file was read. */
export interface OfferedCalls {
  has(call: Pick<WorkOffer, "itemId" | "revision">): boolean;
}

/** What a hook does with one offer: tells it, leaves it for a later hook, or drops it. */
export type OfferTake = "take" | "leave" | "drop";

/** Untold offers of one session past this many wait until it was told some, or its turn ends. */
export const MAXIMUM_OFFERS = 32;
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

const isTexts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((text) => typeof text === "string");

const isOwnerWordsAt = (value: unknown): boolean =>
  isObject(value) &&
  typeof value.origin === "string" &&
  isTexts(value.records) &&
  Number.isSafeInteger(value.from) &&
  Number.isSafeInteger(value.to);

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
    Array.isArray(value.shown) &&
    (value.brief === undefined || typeof value.brief === "string") &&
    (value.ownerWords === undefined ||
      (Array.isArray(value.ownerWords) && value.ownerWords.every(isOwnerWordsAt))) &&
    (value.noticed === undefined || value.noticed === true) &&
    (value.ownerWordsShown === undefined || isTexts(value.ownerWordsShown))
  );
}

async function readKept(path: string): Promise<Kept[]> {
  const file = await readPrivateJsonFile(path, MAXIMUM_FILE_BYTES);
  if (file.status !== "read" || !isObject(file.value)) return [];
  const offers = file.value.offers;
  return Array.isArray(offers) ? offers.filter(isKept) : [];
}

/** A session's file as it is written, the one form whose size an offer measures. */
const fileText = (offers: readonly Kept[]): string =>
  `${JSON.stringify({ schemaVersion: 1, offers })}\n`;

const writeKept = (path: string, offers: readonly Kept[]) =>
  writePrivateTextFile(path, fileText(offers));

/**
 * The offer in the largest form a later write can give it: untaken, with a notice given of it. An
 * offer once told only gets smaller.
 */
const atItsLargest = (one: Kept): Kept =>
  one.toldAt === null ? { ...one, taken: false, noticed: true } : one;

/**
 * The offers as they fit the file, or null when they do not. A new offer comes before the text of
 * one told already: the oldest such texts go first. Each is measured at its largest, so a file that
 * fits here can still be read after whatever a hook or the agent's reading changes in it.
 */
function fitting(offers: readonly Kept[]): readonly Kept[] | null {
  let next = offers;
  while (Buffer.byteLength(fileText(next.map(atItsLargest))) > MAXIMUM_FILE_BYTES) {
    const oldest = next.findIndex(({ toldAt, text }) => toldAt !== null && text !== "");
    if (oldest < 0) return null;
    next = next.map((one, index) => (index === oldest ? { ...one, text: "" } : one));
  }
  return next;
}

/** An offer as an answer told it, or gave notice of it: what the turn can still need of it stays. */
function asTold(one: Kept, { ownerWordsShown, whole, tells }: ToldOffer, toldAt: string): Kept {
  if (!tells) return { ...one, noticed: true };
  const { brief: _brief, ownerWords: _ownerWords, ...rest } = one;
  return {
    ...rest,
    text: whole ? "" : one.text,
    toldAt,
    ...(ownerWordsShown.length === 0 ? {} : { ownerWordsShown }),
  };
}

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

  /** Offers the call to the session's running turn, once, and says whether it was kept. */
  async offer(digest: string, offer: WorkOffer): Promise<OfferKept> {
    await removeStale(this.directory, Date.parse(offer.offeredAt));
    const path = fileOf(this.directory, digest);
    return withPrivateFileLock(path, async () => {
      const kept = await readKept(path);
      if (kept.some((one) => keyOf(one) === keyOf(offer))) return "kept";
      const unseen = kept.filter(({ toldAt, noticed }) => toldAt === null && noticed !== true);
      if (unseen.length >= MAXIMUM_OFFERS) return "full";
      const next = fitting([...kept, { ...offer, taken: false, toldAt: null }]);
      if (next === null) return "full";
      await writeKept(path, next);
      return "offered";
    });
  }

  /**
   * The agent reads, at `now`, the whole text of the newest call of the record that its running turn
   * was offered, which is then told, also when no answer had room to name it yet (pli_7c7f2b7e).
   * Null when none is kept: the turn was told all of it, none was offered to it, or the turn's end
   * removed it.
   */
  async readWhole(digest: string, itemId: string, now: string): Promise<string | null> {
    const path = fileOf(this.directory, digest);
    if (!(await exists(path))) return null;
    return withPrivateFileLock(path, async () => {
      const kept = await readKept(path);
      const read = kept.findLast((one) => one.itemId === itemId);
      if (read === undefined || read.text === "") return null;
      const { noticed, ...rest } = read;
      if (noticed === true || !read.taken) {
        const ownerWordsShown = (read.ownerWords ?? []).map(({ origin }) => origin);
        const told = asTold(
          { ...rest, taken: true },
          { ...read, ownerWordsShown, whole: false, tells: true },
          now,
        );
        await writeKept(
          path,
          kept.map((one) => (one === read ? told : one)),
        );
      }
      return read.text;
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
   * no lock. `decide` is told the messages whose owner's words the turn was shown already.
   */
  async take(
    digest: string,
    decide: (offer: WorkOffer, ownerWordsShown: ReadonlySet<string>) => OfferTake,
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
        const wordsShown = new Set(kept.flatMap(({ ownerWordsShown = [] }) => ownerWordsShown));
        const taken: WorkOffer[] = [];
        const next = kept.flatMap((one): Kept[] => {
          if (one.taken) return [one];
          const { taken: _untaken, toldAt: _untold, ...offer } = one;
          const decided = decide(offer, wordsShown);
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
  shown(digest: string, calls: readonly ToldOffer[], now: string): Promise<void> {
    const told = new Map(calls.map((call) => [keyOf(call), call]));
    return this.settleTaken(digest, calls, (one) => asTold(one, told.get(keyOf(one))!, now));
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

  /**
   * After the turn's end is written: what was not told is called after the turn instead. It waits
   * for a hook or a reading that holds the file, whose write would bring the file back.
   */
  async clear(digest: string): Promise<void> {
    const path = fileOf(this.directory, digest);
    if (!(await exists(path))) return;
    await withPrivateFileLock(path, () => rm(path, { force: true }));
  }
}
