import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { TURN_JUDGMENT_STATE_ROOT } from "../src/owner-rule-turn-judgments.js";
import { firstWrittenRecord, withNewCommits } from "../src/owner-rule-written-record.js";
import {
  findWrittenRecord,
  readWrittenRecord,
  readWrittenRecords,
  updateWrittenRecord,
} from "../src/owner-rule-written-store.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function root() {
  const made = await mkdtemp(resolve(tmpdir(), "lervo-written-store-"));
  roots.push(made);
  return made;
}
const now = new Date("2026-12-25T10:00:00.000Z");
const directory = (at: string) => resolve(at, TURN_JUDGMENT_STATE_ROOT, "written-breaks");
const first = (at: string, checkout: string, when = now) =>
  updateWrittenRecord(
    at,
    checkout,
    () => ({ record: firstWrittenRecord(checkout, "base", when), result: null }),
    { waitMs: 1000 },
  );

describe("where a checkout's written breaks are kept (ADR-0968)", () => {
  it("keeps each checkout's record apart, and loses no change made at once", async () => {
    const at = await root();
    expect(await readWrittenRecord(at, "/a")).toBeNull();
    await Promise.all([first(at, "/a"), first(at, "/b")]);
    await Promise.all(
      ["1", "2", "3", "4"].map((hash) =>
        updateWrittenRecord(
          at,
          "/a",
          (current) => ({
            record: withNewCommits(current!, hash, [{ hash, previous: null, branch: "main" }], now),
            result: null,
          }),
          { waitMs: 5000 },
        ),
      ),
    );
    const read = await readWrittenRecord(at, "/a");
    expect(read!.commits.map(({ hash }) => hash).sort()).toEqual(["1", "2", "3", "4"]);
    expect((await readWrittenRecord(at, "/b"))!.commits).toEqual([]);
  });

  it("finds a record from the most recently changed on, and reads none past it", async () => {
    const at = await root();
    for (const [index, checkout] of ["/new", "/middle", "/old"].entries()) {
      const before = new Set(await readdir(directory(at)).catch(() => []));
      await first(at, checkout);
      const name = (await readdir(directory(at))).find((each) => !before.has(each))!;
      const changedAt = new Date(now.getTime() - index * 60_000);
      await utimes(resolve(directory(at), name), changedAt, changedAt);
    }
    const looked: string[] = [];
    const looking = (wanted: string) =>
      findWrittenRecord(at, ({ checkout }) => {
        looked.push(checkout);
        return checkout === wanted;
      });
    expect(await looking("/middle")).toMatchObject({ record: { checkout: "/middle" } });
    expect(looked).toEqual(["/new", "/middle"]);
    await writeFile(resolve(directory(at), `${"0".repeat(32)}.json`), "{");
    expect(await looking("/none")).toEqual({ record: null, unreadable: 1 });
    expect(await findWrittenRecord(await root(), () => true)).toEqual({
      record: null,
      unreadable: 0,
    });
  });

  it("never writes over a record it cannot read, and a report counts it", async () => {
    const at = await root();
    await first(at, "/a");
    await first(at, "/b");
    const [name] = await readdir(directory(at));
    const path = resolve(directory(at), name!);
    await writeFile(path, "{");
    const checkout = (await readWrittenRecord(at, "/a").catch(() => null)) === null ? "/a" : "/b";
    await expect(first(at, checkout)).rejects.toThrow("nothing was written over it");
    expect(await readFile(path, "utf8")).toBe("{");
    const read = await readWrittenRecords(at, new Date(0));
    expect([read.records.length, read.unreadable]).toEqual([1, 1]);
  });

  it("drops breaks that do not fit in a readable file, and counts them", async () => {
    const at = await root();
    const breaks = Array.from({ length: 60 }, (_, index) => ({
      id: String(index),
      ruleId: "rule_a",
      rule: "r",
      ruleWords: "r",
      path: "a.ts",
      quote: "x".repeat(20_000),
      reason: "r",
      commit: "c1",
      branch: "main",
      foundAt: now.toISOString(),
    }));
    const record = { ...firstWrittenRecord("/a", "base", now), breaks };
    await updateWrittenRecord(at, "/a", () => ({ record, result: null }), { waitMs: 1000 });
    const read = (await readWrittenRecord(at, "/a"))!;
    expect(read.breaks.length).toBeGreaterThan(0);
    expect(read.dropped).toMatchObject({ breaks: 60 - read.breaks.length });
    expect(read.dropped!.untold).toBe(read.dropped!.breaks);
  });

  it("reports the records changed since a time, and none where no check ran", async () => {
    const at = await root();
    expect(await readWrittenRecords(at, now)).toEqual({ records: [], unreadable: 0 });
    await first(at, "/old", new Date(now.getTime() - 1000));
    await first(at, "/new");
    const { records } = await readWrittenRecords(at, now);
    expect(records.map(({ checkout }) => checkout)).toEqual(["/new"]);
  });
});
