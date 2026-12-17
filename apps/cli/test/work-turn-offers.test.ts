import { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { OFFER_FILE_RETENTION_MS, WorkOffers, type WorkOffer } from "../src/work-turn-offers.js";

const now = "2026-12-17T01:00:00.000Z";
const later = "2026-12-17T01:00:05.000Z";
const SESSION = "sha256:session";
const OTHER = "sha256:other";

const offerOf = (itemId: string, revision = 1): WorkOffer => ({
  itemId,
  revision,
  shown: [{ itemId: `${itemId}-below`, revision: 2 }],
  text: `The call for ${itemId}`,
  offeredAt: now,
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
    expect(await kept.has(SESSION, offerOf("a"))).toBe(false);
    expect(await kept.offer(SESSION, offerOf("a"))).toBe(true);
    expect(await kept.offer(SESSION, offerOf("a"))).toBe(false);
    expect(await kept.offer(SESSION, offerOf("a", 2))).toBe(true);
    expect(await kept.has(SESSION, offerOf("a"))).toBe(true);
    expect(await kept.has(SESSION, offerOf("a", 2))).toBe(true);
    expect(await kept.has(OTHER, offerOf("a"))).toBe(false);
  });

  it("keeps no more than 32 calls for a session; the rest wait for the turn's end", async () => {
    const { offers: kept } = await offers();
    for (let index = 0; index < 32; index += 1)
      expect(await kept.offer(SESSION, offerOf(`item-${index}`))).toBe(true);
    expect(await kept.offer(SESSION, offerOf("item-32"))).toBe(false);
    expect(await kept.offer(OTHER, offerOf("item-32"))).toBe(true);
  });

  it("gives each call once at its take, and keeps when it was taken", async () => {
    const { offers: kept } = await offers();
    await kept.offer(SESSION, offerOf("a"));
    await kept.offer(SESSION, offerOf("b"));
    expect(await kept.take(SESSION, now, () => true)).toEqual([offerOf("a"), offerOf("b")]);
    await kept.offer(SESSION, offerOf("c"));
    expect(await kept.take(SESSION, later, () => true)).toEqual([offerOf("c")]);
    expect(await kept.take(SESSION, later, () => true)).toEqual([]);
    expect(await kept.told(SESSION)).toEqual([
      { itemId: "a", revision: 1, shown: offerOf("a").shown, toldAt: now },
      { itemId: "b", revision: 1, shown: offerOf("b").shown, toldAt: now },
      { itemId: "c", revision: 1, shown: offerOf("c").shown, toldAt: later },
    ]);
  });

  it("drops a call the records no longer call for, and never tells it", async () => {
    const { offers: kept } = await offers();
    await kept.offer(SESSION, offerOf("a"));
    await kept.offer(SESSION, offerOf("b"));
    expect(await kept.take(SESSION, now, ({ itemId }) => itemId === "b")).toEqual([offerOf("b")]);
    expect(await kept.has(SESSION, offerOf("a"))).toBe(false);
    expect(await kept.told(SESSION)).toEqual([
      { itemId: "b", revision: 1, shown: offerOf("b").shown, toldAt: now },
    ]);
  });

  it("says nothing was taken, and writes nothing, for a session with no calls", async () => {
    const { offers: kept, directory } = await offers();
    expect(await kept.take(SESSION, now, () => true)).toEqual([]);
    expect(await kept.told(SESSION)).toEqual([]);
    expect(await readdir(directory)).toEqual([]);
  });

  it("forgets a session's calls at its turn's end", async () => {
    const { offers: kept } = await offers();
    await kept.offer(SESSION, offerOf("a"));
    await kept.take(SESSION, now, () => true);
    await kept.offer(OTHER, offerOf("a"));
    await kept.clear(SESSION);
    expect(await kept.told(SESSION)).toEqual([]);
    expect(await kept.has(SESSION, offerOf("a"))).toBe(false);
    expect(await kept.has(OTHER, offerOf("a"))).toBe(true);
  });

  it("removes a session's file older than a day at the next offer", async () => {
    const { offers: kept, directory } = await offers();
    await kept.offer(SESSION, offerOf("a"));
    await kept.offer(OTHER, offerOf("a"));
    const [file] = (await readdir(directory)).filter((name) => name.includes("session"));
    const old = (Date.parse(now) - OFFER_FILE_RETENTION_MS - 1000) / 1000;
    await utimes(resolve(directory, file!), old, old);
    await kept.offer(OTHER, offerOf("b"));
    expect(await kept.has(SESSION, offerOf("a"))).toBe(false);
    expect(await kept.has(OTHER, offerOf("a"))).toBe(true);
  });

  it("reads a file that does not hold offers as holding none", async () => {
    const { offers: kept, directory } = await offers();
    await kept.offer(SESSION, offerOf("a"));
    const [file] = await readdir(directory);
    await writeFile(resolve(directory, file!), "not json");
    expect(await kept.told(SESSION)).toEqual([]);
    expect(await kept.offer(SESSION, offerOf("a"))).toBe(true);
  });
});
