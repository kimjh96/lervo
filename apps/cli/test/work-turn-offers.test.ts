import { mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { withPrivateFileLock } from "../src/private-file-lock.js";
import {
  MAXIMUM_OFFERS,
  OFFER_FILE_RETENTION_MS,
  type ToldOffer,
  WorkOffers,
  type WorkOffer,
} from "../src/work-turn-offers.js";

const now = "2026-12-17T01:00:00.000Z";
const later = "2026-12-17T01:00:05.000Z";
const SESSION = "sha256:session";
const OTHER = "sha256:other";
/** The hook's time left: enough for a lock nobody holds. */
const LEFT = { waitMs: 2000 };

const offerOf = (itemId: string, revision = 1): WorkOffer => ({
  itemId,
  revision,
  shown: [{ itemId: `${itemId}-below`, revision: 2 }],
  text: `The call for ${itemId}`,
  offeredAt: now,
});

/** The call as an answer told it: whole, unless said otherwise. */
const toldOf = (itemId: string, form: Partial<ToldOffer> = {}): ToldOffer => ({
  ...{ itemId, revision: 1, ownerWordsShown: [], whole: true, tells: true },
  ...form,
});

describe("the calls offered to a running turn (ADR-0700, pli_e6d6146a)", () => {
  const directories: string[] = [];
  afterEach(async () => {
    await Promise.all(
      directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
    );
  });

  async function offers(): Promise<{ offers: WorkOffers; directory: string }> {
    const directory = await mkdtemp(resolve(tmpdir(), "lervo-work-offers-"));
    directories.push(directory);
    return { offers: new WorkOffers(directory), directory };
  }

  it("keeps each call once per revision, apart for each session", async () => {
    const { offers: kept } = await offers();
    expect((await kept.of(SESSION)).has(offerOf("a"))).toBe(false);
    expect(await kept.offer(SESSION, offerOf("a"))).toBe("offered");
    expect(await kept.offer(SESSION, offerOf("a"))).toBe("kept");
    expect((await kept.of(SESSION)).has(offerOf("a", 2))).toBe(false);
    expect(await kept.offer(SESSION, offerOf("a", 2))).toBe("offered");
    expect((await kept.of(SESSION)).has(offerOf("a"))).toBe(true);
    expect((await kept.of(SESSION)).has(offerOf("a", 2))).toBe(true);
    expect((await kept.of(OTHER)).has(offerOf("a"))).toBe(false);
  });

  it("keeps no more than 32 untold calls for a session, and says when it has no place", async () => {
    const { offers: kept } = await offers();
    expect(MAXIMUM_OFFERS).toBe(32);
    for (let index = 0; index < MAXIMUM_OFFERS; index += 1)
      expect(await kept.offer(SESSION, offerOf(`item-${index}`))).toBe("offered");
    expect(await kept.offer(SESSION, offerOf("item-32"))).toBe("full");
    expect(await kept.offer(OTHER, offerOf("item-32"))).toBe("offered");
    // A told call leaves its place to the next; one only taken may still be told.
    await kept.take(SESSION, ({ itemId }) => (itemId === "item-0" ? "take" : "leave"), LEFT);
    expect(await kept.offer(SESSION, offerOf("item-32"))).toBe("full");
    await kept.shown(SESSION, [toldOf("item-0")], now);
    expect(await kept.offer(SESSION, offerOf("item-32"))).toBe("offered");
    expect(await kept.offer(SESSION, offerOf("item-0"))).toBe("kept");
    expect((await kept.told(SESSION)).map(({ itemId }) => itemId)).toEqual(["item-0"]);
  });

  it("keeps the whole text of a call told in a shorter form, and none of one told whole", async () => {
    const { offers: kept } = await offers();
    expect(await kept.readWhole(SESSION, "a", later)).toBeNull();
    for (const itemId of ["a", "b"]) await kept.offer(SESSION, offerOf(itemId));
    await kept.take(SESSION, () => "take", LEFT);
    await kept.shown(SESSION, [toldOf("a", { whole: false }), toldOf("b")], now);
    expect(await kept.readWhole(SESSION, "a", later)).toBe(offerOf("a").text);
    expect(await kept.readWhole(SESSION, "b", later)).toBeNull();
    expect(await kept.readWhole(OTHER, "a", later)).toBeNull();
    await kept.clear(SESSION);
    expect(await kept.readWhole(SESSION, "a", later)).toBeNull();
  });

  // pli_7c7f2b7e: such a reading was refused as if the turn had been told all of it.
  it("gives the whole of a call no answer had room for yet, and does not tell it again", async () => {
    const { offers: kept } = await offers();
    await kept.offer(SESSION, offerOf("a"));
    await kept.take(SESSION, () => "leave", LEFT);
    expect(await kept.readWhole(SESSION, "a", later)).toBe(offerOf("a").text);
    expect(await kept.told(SESSION)).toMatchObject([{ itemId: "a", revision: 1, toldAt: later }]);
    expect(await kept.take(SESSION, () => "take", LEFT)).toEqual([]);
  });

  // Nari on #2823: a notice that counted as the call closed results nobody had read.
  it("counts a call an answer gave notice of as told only once the agent read the whole", async () => {
    const { offers: kept } = await offers();
    const ownerWords = [{ origin: "pli_said", records: ["a"], from: 0, to: 3 }];
    await kept.offer(SESSION, { ...offerOf("a"), ownerWords, brief: "in brief" });
    await kept.take(SESSION, () => "take", LEFT);
    await kept.shown(SESSION, [toldOf("a", { whole: false, tells: false })], now);
    expect(await kept.told(SESSION)).toEqual([]);
    // It is not taken again, and leaves its place to another.
    expect(await kept.take(SESSION, () => "take", LEFT)).toEqual([]);
    for (let index = 0; index < MAXIMUM_OFFERS; index += 1)
      expect(await kept.offer(SESSION, offerOf(`item-${index}`))).toBe("offered");
    expect(await kept.readWhole(SESSION, "a", later)).toBe(offerOf("a").text);
    expect(await kept.told(SESSION)).toEqual([
      { itemId: "a", revision: 1, shown: offerOf("a").shown, toldAt: later },
    ]);
    // Read again, it says the same and keeps the first time; its owner's words count as shown.
    expect(await kept.readWhole(SESSION, "a", "2026-12-17T02:00:00.000Z")).toBe(offerOf("a").text);
    expect((await kept.told(SESSION))[0]!.toldAt).toBe(later);
    let shown: string[] = [];
    await kept.take(SESSION, (_offer, words) => ((shown = [...words]), "leave"), LEFT);
    expect(shown).toEqual(["pli_said"]);
  });

  it("reads the newest call of a record, never an older one's text in its place", async () => {
    const { offers: kept } = await offers();
    await kept.offer(SESSION, offerOf("a"));
    await kept.take(SESSION, () => "take", LEFT);
    await kept.shown(SESSION, [toldOf("a", { whole: false })], now);
    await kept.offer(SESSION, offerOf("a", 2));
    await kept.take(SESSION, () => "take", LEFT);
    await kept.shown(SESSION, [toldOf("a", { revision: 2 })], later);
    expect(await kept.readWhole(SESSION, "a", later)).toBeNull();
  });

  it("tells a later take whose owner's words the turn was shown", async () => {
    const { offers: kept } = await offers();
    const seen: string[][] = [];
    const take = () =>
      kept.take(
        SESSION,
        (_offer, shown) => {
          seen.push([...shown]);
          return "take";
        },
        LEFT,
      );
    await kept.offer(SESSION, offerOf("a"));
    await take();
    await kept.shown(SESSION, [toldOf("a", { ownerWordsShown: ["pli_said"] })], now);
    await kept.offer(SESSION, offerOf("b"));
    await take();
    expect(seen).toEqual([[], ["pli_said"]]);
  });

  // A file past its bound reads as no offers at all, so a new offer never makes one.
  it("lets go of the oldest told texts before the file outgrows its bound, and keeps every untold call", async () => {
    const { offers: kept } = await offers();
    const long = (itemId: string) => ({ ...offerOf(itemId), text: itemId.repeat(500_000) });
    for (const itemId of ["a", "b", "c", "d"])
      expect(await kept.offer(SESSION, long(itemId))).toBe("offered");
    expect(await kept.offer(SESSION, long("e"))).toBe("full");
    await kept.take(SESSION, ({ itemId }) => (itemId < "c" ? "take" : "leave"), LEFT);
    const short = { whole: false };
    await kept.shown(SESSION, [toldOf("a", short), toldOf("b", short)], now);
    expect(await kept.offer(SESSION, long("e"))).toBe("offered");
    expect(await kept.readWhole(SESSION, "a", later)).toBeNull();
    expect(await kept.readWhole(SESSION, "b", later)).toBe(long("b").text);
    expect((await kept.told(SESSION)).map(({ itemId }) => itemId)).toEqual(["a", "b"]);
    const left = await kept.take(SESSION, () => "take", LEFT);
    expect(left.map(({ itemId }) => itemId)).toEqual(["c", "d", "e"]);
  });

  // Nari on #2823 (pli_d0fcca34): a file filled to its bound outgrew it by the notices given later.
  it("leaves room for the notice an answer may give of a call, so the file can still be read", async () => {
    const BOUND = 2 * 1024 * 1024;
    const NOTICE = ',"noticed":true'.length;
    const { offers: probe, directory } = await offers();
    await probe.offer(SESSION, { ...offerOf("a"), text: "" });
    const [file] = (await readdir(directory)).filter((name) => name.endsWith(".json"));
    const room = BOUND - (await stat(resolve(directory, file!))).size;
    const { offers: kept } = await offers();
    const filling = (characters: number) => ({ ...offerOf("a"), text: "a".repeat(characters) });
    expect(await kept.offer(SESSION, filling(room - NOTICE + 1))).toBe("full");
    expect(await kept.offer(SESSION, filling(room - NOTICE))).toBe("offered");
    await kept.take(SESSION, () => "take", LEFT);
    await kept.shown(SESSION, [toldOf("a", { whole: false, tells: false })], now);
    expect(await kept.readWhole(SESSION, "a", later)).toHaveLength(room - NOTICE);
  });

  it("gives each call once at its take, and keeps it as told only once it was shown", async () => {
    const { offers: kept } = await offers();
    await kept.offer(SESSION, offerOf("a"));
    await kept.offer(SESSION, offerOf("b"));
    expect(await kept.take(SESSION, () => "take", LEFT)).toEqual([offerOf("a"), offerOf("b")]);
    // Taken, not told yet: no other hook takes them, and the turn's end would call them anew.
    expect(await kept.take(SESSION, () => "take", LEFT)).toEqual([]);
    expect(await kept.told(SESSION)).toEqual([]);
    await kept.shown(SESSION, [toldOf("a"), toldOf("b")], now);
    await kept.offer(SESSION, offerOf("c"));
    expect(await kept.take(SESSION, () => "take", LEFT)).toEqual([offerOf("c")]);
    await kept.shown(SESSION, [toldOf("c")], later);
    // A second showing keeps the first time.
    await kept.shown(SESSION, [toldOf("a")], later);
    expect(await kept.told(SESSION)).toEqual([
      { itemId: "a", revision: 1, shown: offerOf("a").shown, toldAt: now },
      { itemId: "b", revision: 1, shown: offerOf("b").shown, toldAt: now },
      { itemId: "c", revision: 1, shown: offerOf("c").shown, toldAt: later },
    ]);
  });

  it("keeps as told only a call some hook took", async () => {
    const { offers: kept } = await offers();
    await kept.offer(SESSION, offerOf("a"));
    await kept.shown(SESSION, [toldOf("a")], now);
    expect(await kept.told(SESSION)).toEqual([]);
    expect(await kept.take(SESSION, () => "take", LEFT)).toEqual([offerOf("a")]);
  });

  // pli_88758379: a call the answer has no room for stays for the next take, and the calls after it
  // are still taken.
  it("leaves a call it is told to leave for the next take", async () => {
    const { offers: kept } = await offers();
    await kept.offer(SESSION, offerOf("a"));
    await kept.offer(SESSION, offerOf("b"));
    expect(
      await kept.take(SESSION, ({ itemId }) => (itemId === "a" ? "leave" : "take"), LEFT),
    ).toEqual([offerOf("b")]);
    expect((await kept.of(SESSION)).has(offerOf("a"))).toBe(true);
    expect(await kept.take(SESSION, () => "take", LEFT)).toEqual([offerOf("a")]);
  });

  // Orin on #1714: a take that waited for the file past the hook's deadline wrote the call as told
  // after the hook had answered without it.
  it("waits for the file no longer than it is given, and then takes nothing", async () => {
    const { offers: kept, directory } = await offers();
    await kept.offer(SESSION, offerOf("a"));
    const [file] = await readdir(directory);
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    let locked!: () => void;
    const isLocked = new Promise<void>((done) => (locked = done));
    const holder = withPrivateFileLock(resolve(directory, file!), async () => {
      locked();
      await held;
    });
    await isLocked;
    const started = performance.now();
    await expect(kept.take(SESSION, () => "take", { waitMs: 50 })).rejects.toThrow();
    expect(performance.now() - started).toBeLessThan(1000);
    release();
    await holder;
    expect(await kept.told(SESSION)).toEqual([]);
    expect(await kept.take(SESSION, () => "take", LEFT)).toEqual([offerOf("a")]);
  });

  // The lock's wait and the hook's deadline run on different clocks: a take that got the file just
  // after its hook answered took the call from the turn's later tool calls. The deadline's timer can
  // fire before `performance.now()` reaches it (pli_fe059a9c), so the hook's answer decides.
  it("takes nothing once its hook answered without it, even with the file in hand", async () => {
    const { offers: kept, directory } = await offers();
    await kept.offer(SESSION, offerOf("a"));
    expect(await kept.take(SESSION, () => "take", { waitMs: 0 })).toEqual([]);
    const [file] = await readdir(directory);
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    let locked!: () => void;
    const isLocked = new Promise<void>((done) => (locked = done));
    const holder = withPrivateFileLock(resolve(directory, file!), async () => {
      locked();
      await held;
    });
    await isLocked;
    const answered = new AbortController();
    const late = kept.take(SESSION, () => "take", {
      waitMs: 2000,
      answeredWithout: answered.signal,
    });
    answered.abort();
    release();
    await holder;
    expect(await late).toEqual([]);
    expect(await kept.take(SESSION, () => "take", LEFT)).toEqual([offerOf("a")]);
  });

  // pli_fe059a9c: a take that finished after its hook answered without it left the call taken, so
  // no later tool call of the turn told it.
  it("puts back the calls a hook answered without, and only those still untold", async () => {
    const { offers: kept } = await offers();
    for (const itemId of ["a", "b", "c"]) await kept.offer(SESSION, offerOf(itemId));
    expect(
      await kept.take(SESSION, ({ itemId }) => (itemId === "c" ? "leave" : "take"), LEFT),
    ).toEqual([offerOf("a"), offerOf("b")]);
    await kept.shown(SESSION, [toldOf("a")], now);
    await kept.putBack(SESSION, [offerOf("a"), offerOf("b")]);
    await kept.putBack(OTHER, [offerOf("c")]);
    expect(await kept.told(SESSION)).toEqual([
      { itemId: "a", revision: 1, shown: offerOf("a").shown, toldAt: now },
    ]);
    expect(await kept.take(SESSION, () => "take", LEFT)).toEqual([offerOf("b"), offerOf("c")]);
  });

  it("drops a call the records no longer call for, and never tells it", async () => {
    const { offers: kept } = await offers();
    await kept.offer(SESSION, offerOf("a"));
    await kept.offer(SESSION, offerOf("b"));
    expect(
      await kept.take(SESSION, ({ itemId }) => (itemId === "b" ? "take" : "drop"), LEFT),
    ).toEqual([offerOf("b")]);
    expect((await kept.of(SESSION)).has(offerOf("a"))).toBe(false);
    await kept.shown(SESSION, [toldOf("b")], now);
    expect(await kept.told(SESSION)).toEqual([
      { itemId: "b", revision: 1, shown: offerOf("b").shown, toldAt: now },
    ]);
  });

  it("says nothing was taken, and writes nothing, for a session with no calls", async () => {
    const { offers: kept, directory } = await offers();
    expect(await kept.take(SESSION, () => "take", LEFT)).toEqual([]);
    await kept.shown(SESSION, [toldOf("a")], now);
    expect(await kept.told(SESSION)).toEqual([]);
    expect(await readdir(directory)).toEqual([]);
  });

  it("forgets a session's calls at its turn's end, and a later showing writes none back", async () => {
    const { offers: kept, directory } = await offers();
    await kept.offer(SESSION, offerOf("a"));
    await kept.take(SESSION, () => "take", LEFT);
    await kept.offer(OTHER, offerOf("a"));
    await kept.clear(SESSION);
    await kept.shown(SESSION, [toldOf("a")], now);
    expect(await kept.told(SESSION)).toEqual([]);
    expect((await kept.of(SESSION)).has(offerOf("a"))).toBe(false);
    expect((await kept.of(OTHER)).has(offerOf("a"))).toBe(true);
    expect((await readdir(directory)).filter((name) => name.endsWith(".json"))).toHaveLength(1);
  });

  // Nari on #2823 (pli_d0fcca34): a write that overlapped the end of the turn brought the file back.
  it("waits for a write that holds the file before the turn's end removes it", async () => {
    const { offers: kept, directory } = await offers();
    await kept.offer(SESSION, offerOf("a"));
    const [file] = (await readdir(directory)).filter((name) => name.endsWith(".json"));
    const path = resolve(directory, file!);
    let cleared: Promise<void> | undefined;
    await withPrivateFileLock(path, async () => {
      const read = await readFile(path, "utf8");
      cleared = kept.clear(SESSION);
      await new Promise((done) => setTimeout(done, 100));
      await writeFile(path, read);
    });
    await cleared;
    expect((await readdir(directory)).filter((name) => name.endsWith(".json"))).toEqual([]);
  });

  it("removes a session's file older than a day at the next offer", async () => {
    const { offers: kept, directory } = await offers();
    await kept.offer(SESSION, offerOf("a"));
    await kept.offer(OTHER, offerOf("a"));
    const [file] = (await readdir(directory)).filter((name) => name.includes("session"));
    const old = (Date.parse(now) - OFFER_FILE_RETENTION_MS - 1000) / 1000;
    await utimes(resolve(directory, file!), old, old);
    await kept.offer(OTHER, offerOf("b"));
    expect((await kept.of(SESSION)).has(offerOf("a"))).toBe(false);
    expect((await kept.of(OTHER)).has(offerOf("a"))).toBe(true);
  });

  it("reads a file that does not hold offers as holding none", async () => {
    const { offers: kept, directory } = await offers();
    await kept.offer(SESSION, offerOf("a"));
    const [file] = await readdir(directory);
    await writeFile(resolve(directory, file!), "not json");
    expect(await kept.told(SESSION)).toEqual([]);
    expect(await kept.offer(SESSION, offerOf("a"))).toBe("offered");
  });

  // A turn for no record counts its commits from its earliest told call (pli_8d06640b).
  it("keeps no call as told whose time is not one", async () => {
    const { offers: kept, directory } = await offers();
    await kept.offer(SESSION, offerOf("a"));
    const [file] = await readdir(directory);
    const told = (itemId: string, toldAt: string) => ({ ...offerOf(itemId), taken: true, toldAt });
    const offered = [told("a", "not a time"), told("b", now)];
    await writeFile(
      resolve(directory, file!),
      JSON.stringify({ schemaVersion: 1, offers: offered }),
    );
    expect(await kept.told(SESSION)).toEqual([
      { itemId: "b", revision: 1, shown: offerOf("b").shown, toldAt: now },
    ]);
  });
});
