// ADR-0960: a reader learns who holds the host's full-cycle admission, what it does, and who waits.
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { withProcessCostScope } from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import { acquireFullCycleAdmission } from "../src/full-cycle-admission.js";
import { readFullCycleSlot } from "../src/full-cycle-slot.js";
import { recordingFullCycleSteps } from "../src/full-cycle-step.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true })));
});
async function host(): Promise<string> {
  const path = await mkdtemp(resolve(tmpdir(), "lervo-full-cycle-slot-"));
  directories.push(path);
  return path;
}
const never = new AbortController().signal;
const roots = ["/repo/b", "/repo/a"];
const read = (directory: string, now = Date.now()) =>
  readFullCycleSlot({ repositoryRoots: roots, now, directory });

it("reads a host that never used admission as free and creates nothing there", async () => {
  const directory = await host();
  expect(await read(directory)).toEqual({ status: "free" });
  expect(existsSync(resolve(directory, "full-cycle-admission.sqlite"))).toBe(false);
});

it("names the holder, its recorded step and who waits, and is free after the release", async () => {
  const directory = await host();
  const before = Date.now();
  const held = await acquireFullCycleAdmission({
    repositoryRoot: "/repo/a",
    signal: never,
    directory,
  });
  expect(await read(directory)).toMatchObject({
    status: "held",
    holder: { repositoryRoot: "/repo/a", step: null },
    waiting: 0,
    waitingSince: null,
  });
  await held.recordStep({ name: "owner_turns/rule_report", since: 1_234 });
  const leave = new AbortController();
  const waited = new Promise<void>((resolveWait) => {
    void acquireFullCycleAdmission({
      repositoryRoot: "/repo/b",
      signal: leave.signal,
      directory,
      // An upgrade registers its turn a year back, and still reads as waiting since now.
      priority: "upgrade",
      onWait: resolveWait,
    }).catch(() => undefined);
  });
  await waited;
  await vi.waitFor(async () => expect(await read(directory)).toMatchObject({ waiting: 1 }));
  const reading = await read(directory);
  if (reading.status !== "held") throw new Error("not held");
  expect(reading.holder.step).toEqual({ name: "owner_turns/rule_report", since: 1_234 });
  expect(reading.holder.heldSince).toBeGreaterThanOrEqual(before);
  expect(reading.waitingSince).toBeGreaterThanOrEqual(before);
  leave.abort();
  await held.release();
  await vi.waitFor(async () => expect(await read(directory)).toEqual({ status: "free" }));
});

it.each([
  ["resident", true],
  ["upgrade", false],
] as const)("says whether a %s's hold is past its bound (ADR-0982)", async (priority, bounded) => {
  const directory = await host();
  const minutes = (count: number) => Date.now() + count * 60_000;
  const held = await acquireFullCycleAdmission({
    repositoryRoot: "/repo/a",
    signal: never,
    directory,
    priority,
    leaseMilliseconds: 120 * 60_000,
  });
  expect(await read(directory, minutes(30))).toMatchObject({ waiting: 0, pastBound: false });
  const leave = new AbortController();
  await new Promise<void>((resolveWait) => {
    void acquireFullCycleAdmission({
      repositoryRoot: "/repo/b",
      signal: leave.signal,
      directory,
      onWait: resolveWait,
    }).catch(() => undefined);
  });
  await vi.waitFor(async () => expect(await read(directory)).toMatchObject({ waiting: 1 }));
  expect(await read(directory, minutes(19))).toMatchObject({ waiting: 1, pastBound: false });
  // One that waits through a long hold was never asked, so it is not silent (ADR-1179).
  expect(await read(directory, minutes(21))).toMatchObject({
    waiting: 1,
    pastBound: bounded,
    silent: [],
  });
  leave.abort();
  await held.release();
});

it("never shows a former holder's step, and keeps a root it cannot name as unknown", async () => {
  const directory = await host();
  const first = await acquireFullCycleAdmission({
    repositoryRoot: "/repo/a",
    signal: never,
    directory,
  });
  await first.recordStep({ name: "convergence", since: 1 });
  await first.release();
  const second = await acquireFullCycleAdmission({
    repositoryRoot: "/repo/elsewhere",
    signal: never,
    directory,
  });
  await first.recordStep({ name: "freshness", since: 2 });
  await first.recordStep(null);
  expect(await read(directory)).toMatchObject({
    status: "held",
    holder: { repositoryRoot: null, step: null },
  });
  // Nor can a former holder's late word that it is in no step erase what this one recorded.
  await second.recordStep({ name: "retention", since: 3 });
  await first.recordStep(null);
  expect(await read(directory)).toMatchObject({ holder: { step: { name: "retention" } } });
  await second.release();
});

it.each(["upgrade", "retention"] as const)("names a %s from its admission on", async (priority) => {
  const directory = await host();
  const held = await acquireFullCycleAdmission({
    repositoryRoot: "/repo/a",
    signal: never,
    directory,
    priority,
    leaseMilliseconds: 60_000,
  });
  const reading = await read(directory);
  if (reading.status !== "held") throw new Error("not held");
  expect(reading.holder.step).toEqual({ name: priority, since: reading.holder.heldSince });
  expect(await read(directory, Date.now() + 120_000)).toEqual({ status: "free" });
  await held.release();
});

it("says the holder is unknown when the database does not read", async () => {
  const directory = await host();
  await writeFile(resolve(directory, "full-cycle-admission.sqlite"), "not a database at all");
  expect(await read(directory)).toEqual({ status: "unreadable", code: expect.any(String) });
});

it.skipIf(process.getuid?.() === 0)(
  "says a held slot is unknown, never free, while its directory or the one above is closed",
  async () => {
    const top = await host();
    const directory = resolve(top, "admission");
    await mkdir(directory);
    const held = await acquireFullCycleAdmission({
      repositoryRoot: "/repo/a",
      signal: never,
      directory,
    });
    for (const closed of [directory, top]) {
      await chmod(closed, 0o000);
      try {
        expect(await read(directory)).toEqual({ status: "unreadable", code: "EACCES" });
      } finally {
        await chmod(closed, 0o700);
      }
    }
    expect(await read(directory)).toMatchObject({ status: "held" });
    await held.release();
  },
);

it("gives a step up at once while another connection holds the write lock, and takes it after", async () => {
  const directory = await host();
  const held = await acquireFullCycleAdmission({
    repositoryRoot: "/repo/a",
    signal: never,
    directory,
  });
  await held.recordStep({ name: "convergence", since: 1 });
  const other = new DatabaseSync(resolve(directory, "full-cycle-admission.sqlite"));
  try {
    other.exec("BEGIN IMMEDIATE");
    // The write blocks the event loop, so waiting out the 5-second busy timeout would show here.
    const started = performance.now();
    await expect(held.recordStep({ name: "freshness", since: 2 })).rejects.toThrow("locked");
    await expect(held.recordStep(null)).rejects.toThrow("locked");
    expect(performance.now() - started).toBeLessThan(2_000);
    other.exec("ROLLBACK");
  } finally {
    other.close();
  }
  expect(await read(directory)).toMatchObject({ holder: { step: { name: "convergence" } } });
  await held.recordStep({ name: "freshness", since: 2 });
  expect(await read(directory)).toMatchObject({ holder: { step: { name: "freshness" } } });
  await held.recordStep(null);
  expect(await read(directory)).toMatchObject({ status: "held", holder: { step: null } });
  await held.release();
});

it("reads the admission database of an earlier release, which holds no step", async () => {
  const directory = await host();
  const held = await acquireFullCycleAdmission({
    repositoryRoot: "/repo/a",
    signal: never,
    directory,
  });
  const db = new DatabaseSync(resolve(directory, "full-cycle-admission.sqlite"));
  db.exec("DROP TABLE holder_step");
  db.close();
  expect(await read(directory)).toMatchObject({ status: "held", holder: { step: null } });
  await held.release();
});

it("records the step a cycle is in to two levels, with its start, and tries a failed write again", async () => {
  const written: [string, number][] = [];
  let refuse = true;
  let time = 100;
  const recorded = async (count: number) =>
    vi.waitFor(() => expect(written.length).toBe(count), { interval: 2 });
  await recordingFullCycleSteps(
    {
      recordStep: async (step) => {
        if (refuse) {
          refuse = false;
          throw new Error("busy");
        }
        if (step !== null) written.push([step.name, step.since]);
      },
    },
    () =>
      withProcessCostScope("owner_turns", () =>
        withProcessCostScope("rule_report", async () => {
          time = 200;
          await withProcessCostScope("scan", () => recorded(1));
          time = 300;
          await withProcessCostScope("scan", async () => undefined);
          await new Promise((done) => setTimeout(done, 20));
        }),
      ),
    { now: () => time, writeAfterMilliseconds: 2 },
  );
  expect(refuse).toBe(false);
  expect(written).toEqual([["owner_turns/rule_report", 100]]);
});

it("writes the step a cycle is in once its deadline passes and arms nothing while a step lasts", async () => {
  vi.useFakeTimers();
  try {
    const written: (string | null)[] = [];
    await recordingFullCycleSteps(
      { recordStep: async (step) => void written.push(step?.name ?? null) },
      async () => {
        await withProcessCostScope("prepare", async () => undefined);
        await withProcessCostScope("discover", async () => {
          await vi.advanceTimersByTimeAsync(5_000);
          expect(written).toEqual(["discover"]);
          expect(vi.getTimerCount()).toBe(0);
        });
        await withProcessCostScope("retention", () => vi.advanceTimersByTimeAsync(5_000));
        expect(written).toEqual(["discover", "retention"]);
        await withProcessCostScope("publish", async () => undefined);
      },
      { now: () => 1 },
    );
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(written).toEqual(["discover", "retention"]);
  } finally {
    vi.useRealTimers();
  }
});

it("writes that a cycle is in no step once one it wrote has ended, and nothing for one it never wrote", async () => {
  vi.useFakeTimers();
  try {
    const written: (string | null)[] = [];
    await recordingFullCycleSteps(
      { recordStep: async (step) => void written.push(step?.name ?? null) },
      async () => {
        await withProcessCostScope("prepare", async () => undefined);
        await vi.advanceTimersByTimeAsync(5_000);
        expect(written).toEqual([]);
        await withProcessCostScope("discover", () => vi.advanceTimersByTimeAsync(5_000));
        await vi.advanceTimersByTimeAsync(5_000);
        expect(written).toEqual(["discover", null]);
        expect(vi.getTimerCount()).toBe(0);
        await withProcessCostScope("discover", () => vi.advanceTimersByTimeAsync(5_000));
        expect(written).toEqual(["discover", null, "discover"]);
      },
      { now: () => 1 },
    );
  } finally {
    vi.useRealTimers();
  }
});
