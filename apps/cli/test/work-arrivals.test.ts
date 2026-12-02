import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { WorkRecordsInactiveError } from "@lervo/repository-knowledge-runtime";
import { afterEach, describe, expect, it } from "vitest";

import type { RoomContext } from "../src/room-delivery.js";
import { WorkArrivals } from "../src/work-arrivals.js";
import { WorkLink, type WorkLinkRoom } from "../src/work-link.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function file(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-arrivals-"));
  roots.push(root);
  return resolve(root, "work-arrivals.json");
}

let next = 0;
/** One core process; `records` is what outlives it. */
function core(
  path: string,
  records: string[],
  write: (itemId: string) => Promise<void> = async (itemId) => void records.push(itemId),
) {
  const reports: string[] = [];
  const arrivals = new WorkArrivals(
    path,
    () => `pli_${next++}`,
    (message) => reports.push(message),
  );
  const room = {
    ownerWrote: async (_context: RoomContext, sessionId: string, _busy: boolean, itemId: string) =>
      records.some((record) => record.startsWith(`${itemId} `))
        ? undefined
        : write(`${itemId} ${sessionId}`),
  } as unknown as WorkLinkRoom;
  const link = new WorkLink(room, async () => ({}) as RoomContext, {
    now: () => 0,
    schedule: () => () => undefined,
    notice: (_sessionId, code) => reports.push(code),
    watchRecords: async () => () => undefined,
    arrivals,
  });
  return { link, arrivals, reports };
}
const left = (path: string) =>
  new WorkArrivals(
    path,
    () => "",
    () => undefined,
  ).left.then((items) => items.map(({ sessionId }) => sessionId));

describe("the owner's messages that have no record yet (ADR-0700)", () => {
  it("records what a stopped core left, in order and once, before what comes now", async () => {
    const path = await file();
    const records: string[] = [];
    const stopped = core(path, records, () => new Promise(() => undefined));
    for (const sessionId of ["one", "two", "three"]) stopped.link.sent(sessionId, undefined, true);
    await expect.poll(() => left(path)).toEqual(["one", "two", "three"]);
    expect(records).toEqual([]);

    const started = core(path, records);
    started.link.sent("four", undefined, true);
    await started.link.settled();
    expect(records.map((record) => record.split(" ")[1])).toEqual(["one", "two", "three", "four"]);
    expect(await left(path)).toEqual([]);

    await core(path, records).link.settled();
    expect(records).toHaveLength(4);
  });

  it("does not repeat a record that was written before its message was struck", async () => {
    const path = await file();
    const records: string[] = [];
    const stopped = core(path, records, async (itemId) => {
      records.push(itemId);
      await new Promise(() => undefined);
    });
    stopped.link.sent("one", undefined, true);
    await expect.poll(() => records.length).toBe(1);
    expect(await left(path)).toEqual(["one"]);
    await core(path, records).link.settled();
    expect(records).toHaveLength(1);
    expect(await left(path)).toEqual([]);
  });

  it("keeps no message of a repository whose records are not active", async () => {
    const path = await file();
    const inactive = core(path, [], async () => {
      throw new WorkRecordsInactiveError();
    });
    inactive.link.sent("one", undefined, true);
    await inactive.link.settled();
    expect(await left(path)).toEqual([]);
  });

  it("keeps a message whose record failed, and goes on when the file cannot be read", async () => {
    const path = await file();
    const failing = core(path, [], async () => {
      throw new Error("busy");
    });
    failing.link.sent("one", undefined, true);
    await failing.link.settled();
    expect(await left(path)).toEqual(["one"]);

    await writeFile(path, "{");
    const records: string[] = [];
    const broken = core(path, records);
    broken.link.sent("two", undefined, true);
    await broken.link.settled();
    expect(records).toHaveLength(1);
    expect(broken.reports).toEqual([
      "work_arrivals_unreadable",
      "work_arrivals_unwritten",
      "work_arrivals_unwritten",
    ]);
  });
});
