// What a provider hook could not finish telling: how it ends, where it is kept, and who sees it
// (rule_71ba2fb3, pli_203e3eab).
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { withSqliteFileLock } from "@lervo/sqlite-connection";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  deliverWithin,
  toldOf,
  unfinishedDelivery,
  type UnfinishedCause,
  type UnfinishedDelivery,
} from "../src/hook-delivery.js";
import {
  hookDeliveryUnfinishedAttentionItems,
  readHookDeliveryAttention,
} from "../src/hook-delivery-attention.js";
import {
  HOOK_DELIVERY_MISSES,
  HOOK_DELIVERY_MISS_RETENTION_MS,
  keepHookDeliveryMisses,
  MAXIMUM_HOOK_DELIVERY_MISSES,
  readHookDeliveryMisses,
  recordHookDeliveryMisses,
  takeBackUntold,
} from "../src/hook-delivery-misses.js";
import { unfinishedDeliveriesText } from "../src/hook-delivery-words.js";
import { formatOperatingAttention } from "../src/operating-attention-format.js";
import { createOperatingAttentionReport } from "../src/operating-attention-projection.js";
import { TERMINAL_HOOK_LIMITS } from "../src/terminal-hook-limits.js";
import { clockOfTheTest } from "./hook-delivery-fixture.js";

const at = new Date("2026-12-29T09:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;
const later = (ms: number) => new Date(at.getTime() + ms);
const miss = (cause: UnfinishedCause = "deadline"): UnfinishedDelivery => ({
  delivery: "send_back",
  cause,
  kind: null,
});

async function directory(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-hook-misses-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}
const record = (root: string, missed: UnfinishedDelivery[], when = at) =>
  recordHookDeliveryMisses(root, missed, { at: when, waitMs: 1_000 });

/** Runs `use` while another process holds `path`. */
async function whileHeld<T>(path: string, use: () => Promise<T>): Promise<T> {
  await mkdir(dirname(path), { recursive: true });
  return withSqliteFileLock(path, use, { waitMs: 1_000 });
}

describe("how a bounded delivery ends", () => {
  const run = <T>(deliver: (abandoned: AbortSignal) => Promise<T | null>) =>
    deliverWithin({ delivery: "send_back", work: "send_back", limitMs: 500 }, deliver);

  it("tells what it found, or that there is nothing", async () => {
    expect(await run(async () => "words")).toEqual({ status: "told", told: "words" });
    expect(await run(async () => null)).toEqual({ status: "nothing" });
  });

  it("is unfinished past its limit, and the work learns that the hook went on", async () => {
    clockOfTheTest();
    let signal!: AbortSignal;
    let end!: () => void;
    const late = run((abandoned) => {
      signal = abandoned;
      return new Promise<null>((done) => (end = () => done(null)));
    });
    vi.advanceTimersByTime(500);
    expect(await late).toEqual({ status: "unfinished", unfinished: miss() });
    expect(signal.aborted).toBe(true);
    end();
  });

  it("tells a held record apart from a failure, which it names without its message", async () => {
    const path = resolve(await directory(), "record.lock");
    const held = await whileHeld(path, () =>
      run(() => withSqliteFileLock(path, async () => null, { waitMs: 1 })),
    );
    expect(held).toEqual({ status: "unfinished", unfinished: miss("lock") });
    const failed = await run(() => readFile(resolve(tmpdir(), "no", "such", "secret-name")));
    expect(failed).toEqual({
      status: "unfinished",
      unfinished: { delivery: "send_back", cause: "failed", kind: "Error:ENOENT" },
    });
    const missed: UnfinishedDelivery[] = [];
    expect(toldOf(failed, missed)).toBeNull();
    expect(JSON.stringify(missed)).not.toContain("secret-name");
  });
});

describe("what a tool call's answer says of it", () => {
  it("names the delivery and the cause, and nothing the agent is not to know", () => {
    const failed = unfinishedDelivery("work_change", new Error("/a/secret/path"));
    const said = unfinishedDeliveriesText([miss(), failed])!.split("\n");
    expect(said).toHaveLength(2);
    expect(said[0]).toMatch(/^hook_delivery_unfinished \(send_back: deadline\): Lervo could not /u);
    expect(said[1]).toMatch(/^hook_delivery_unfinished \(work_change: failed, Error\): /u);
    expect(said.join()).not.toContain("secret");
    // Naming the duty check would tell a control turn of its trial (ADR-0974).
    const own = (["duty_check", "written_settle"] as const).map((delivery) => ({
      ...miss(),
      delivery,
    }));
    expect(unfinishedDeliveriesText(own)).toBeNull();
    expect(unfinishedDeliveriesText([])).toBeNull();
    expect(unfinishedDeliveriesText([{ ...failed, repeated: true }])).toBeNull();
  });
});

describe("the record of what hooks left unfinished", () => {
  it("adds each miss, and writes nothing where there was none", async () => {
    const root = await directory();
    await record(root, []);
    expect(await readHookDeliveryMisses(root)).toBeNull();
    await record(root, [miss()]);
    await record(root, [miss("lock")], later(1));
    expect(await readHookDeliveryMisses(root)).toEqual({
      countedFrom: at.toISOString(),
      misses: [
        { firstAt: at.toISOString(), at: at.toISOString(), ...miss(), count: 1 },
        { firstAt: later(1).toISOString(), at: later(1).toISOString(), ...miss("lock"), count: 1 },
      ],
    });
  });

  it("stays within its bounds, and says from when it counts", async () => {
    const root = await directory();
    await record(root, [miss()]);
    const past = later(HOOK_DELIVERY_MISS_RETENTION_MS + 60_000);
    await record(root, [miss("lock")], past);
    expect(await readHookDeliveryMisses(root)).toMatchObject({
      countedFrom: later(60_000).toISOString(),
      misses: [{ cause: "lock" }],
    });
  });

  it("counts the same miss of one hour in one entry", async () => {
    const root = await directory();
    for (const minutes of [0, 10, 59, 60]) await record(root, [miss()], later(minutes * 60_000));
    expect((await readHookDeliveryMisses(root))!.misses).toMatchObject([
      { firstAt: at.toISOString(), at: later(59 * 60_000).toISOString(), count: 3 },
      { firstAt: later(60 * 60_000).toISOString(), count: 1 },
    ]);
  });

  // Orin on #3046: 520 misses of a record nobody could read pushed out what no call tells any more.
  it("drops the oldest past its bound, and what no later call tells last of all", async () => {
    const root = await directory();
    await record(root, [miss("not_taken_back"), miss()]);
    const many = Array.from({ length: MAXIMUM_HOOK_DELIVERY_MISSES }, (_, n) => ({
      ...miss("failed"),
      kind: `Error:${n}`,
    }));
    await record(root, many, later(1));
    const { misses, countedFrom } = (await readHookDeliveryMisses(root))!;
    expect(misses).toHaveLength(MAXIMUM_HOOK_DELIVERY_MISSES);
    expect(misses[0]).toMatchObject({ cause: "not_taken_back", at: at.toISOString() });
    // Two were dropped, the last of them at `later(1)`.
    expect(misses.filter(({ cause }) => cause === "deadline")).toEqual([]);
    expect(countedFrom).toBe(later(2).toISOString());
    const [item] = hookDeliveryUnfinishedAttentionItems(
      await readHookDeliveryAttention(root),
      later(1_000),
    );
    expect(item).toMatchObject({ count: MAXIMUM_HOOK_DELIVERY_MISSES, untold: 1 });
  });

  it("starts over from a file nobody can read, counting from then", async () => {
    const root = await directory();
    await record(root, [miss()]);
    await writeFile(resolve(root, HOOK_DELIVERY_MISSES), "{");
    await expect(readHookDeliveryMisses(root)).rejects.toThrow("cannot be read");
    await record(root, [miss("lock")], later(5));
    expect(await readHookDeliveryMisses(root)).toMatchObject({
      countedFrom: later(5).toISOString(),
      misses: [{ cause: "lock" }],
    });
  });

  it("holds what could not be marked untold again, since no later call tells it", async () => {
    const root = await directory();
    const path = resolve(root, "breaks.lock");
    const waited: number[] = [];
    const limits = { ...TERMINAL_HOOK_LIMITS, takeBackLock: 20 };
    const takeBack = (waitMs: number) => {
      waited.push(waitMs);
      return withSqliteFileLock(path, async () => undefined, { waitMs });
    };
    const keeping = { at, limits, tell: undefined };
    await takeBackUntold(root, "send_back", takeBack, keeping);
    expect(await readHookDeliveryMisses(root)).toBeNull();
    await whileHeld(path, () => takeBackUntold(root, "send_back", takeBack, keeping));
    expect(waited).toEqual([20, 20]);
    expect((await readHookDeliveryMisses(root))!.misses).toMatchObject([
      { delivery: "send_back", cause: "not_taken_back", kind: "lock", count: 1 },
    ]);
  });

  it("is said to be missing where it cannot be kept either", async () => {
    const said: string[] = [];
    const keep = { at, limits: TERMINAL_HOOK_LIMITS, tell: (line: string) => said.push(line) };
    const noRoot = () => Promise.reject(new Error("/a/secret/path"));
    await keepHookDeliveryMisses(noRoot, [], keep);
    expect(said).toEqual([]);
    await keepHookDeliveryMisses(noRoot, [miss()], keep);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^hook_delivery_miss_unrecorded \(Error\): .*send_back: deadline/u);
    expect(said[0]).not.toContain("secret");
  });

  // Orin on #3046: with both writes failing, the break stayed told and nothing named it.
  it("is said to be missing for what could not be marked untold, too", async () => {
    const root = await directory();
    await mkdir(resolve(root, HOOK_DELIVERY_MISSES), { recursive: true });
    const said: string[] = [];
    const keeping = { at, limits: TERMINAL_HOOK_LIMITS, tell: (line: string) => said.push(line) };
    const failing = () => Promise.reject(new Error("/a/secret/path"));
    await takeBackUntold(root, "written_send_back", failing, keeping);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^hook_delivery_miss_unrecorded .*written_send_back: not_taken_back/u);
    expect(said[0]).not.toContain("secret");
  });
});

describe("the attention report's item for it", () => {
  const items = async (root: string, now: Date) =>
    hookDeliveryUnfinishedAttentionItems(await readHookDeliveryAttention(root), now);
  /** The whole report's text over the record. */
  const reported = async (root: string, observedAt: Date) =>
    formatOperatingAttention(
      createOperatingAttentionReport({
        projectId: "prj_0123456789abcdef",
        workstream: null,
        workstreamFreshness: null,
        canonicalization: { coverage: "complete", candidates: [] },
        knowledgeLifecycle: { coverage: "cached", issues: [] },
        hookDeliveries: await readHookDeliveryAttention(root),
        observedAt,
      }),
    );

  it("counts the last day by cause from the record itself, and then ends", async () => {
    const root = await directory();
    expect(await items(root, at)).toEqual([]);
    await record(root, [miss(), miss(), miss("lock")]);
    const [item] = await items(root, later(1_000));
    expect(item).toMatchObject({
      count: 3,
      countedFrom: at.toISOString(),
      since: at.toISOString(),
      causes: { "send_back: deadline": 2, "send_back: lock": 1 },
      untold: 0,
    });
    expect(item!.instruction).not.toContain("lervo knowledge rules violations");
    expect(await reported(root, later(1_000))).toContain("send_back: deadline 2");
    expect(await items(root, later(HOOK_DELIVERY_MISS_RETENTION_MS / 2))).toEqual([]);
  });

  it("counts an hour that began before the last day whole, and from its first miss", async () => {
    const root = await directory();
    await record(root, [miss()]);
    await record(root, [miss()], later(30 * 60_000));
    const [item] = await items(root, later(DAY_MS + 60_000));
    expect(item).toMatchObject({ count: 2, countedFrom: at.toISOString() });
  });

  it("names where to read what no later call tells", async () => {
    const root = await directory();
    await record(root, [miss(), miss("not_taken_back")]);
    const [item] = await items(root, at);
    expect(item).toMatchObject({ count: 2, untold: 1 });
    expect(item!.instruction).toContain("lervo knowledge rules violations");
  });

  it("says that the number is unknown when the record cannot be read", async () => {
    const root = await directory();
    await record(root, [miss()]);
    await writeFile(resolve(root, HOOK_DELIVERY_MISSES), "{");
    const [item] = await items(root, at);
    expect(item).toMatchObject({ count: null, countedFrom: null });
    const line = (await reported(root, at)).split("\n").find((text) => text.includes(item!.kind));
    expect(line).toContain("unknown");
    expect(line).not.toMatch(/null|undefined/u);
  });
});
