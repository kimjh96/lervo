// ADR-1179: a waiter ahead that gets no signal, or answers none, never keeps the slot from the others.
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { acquireFullCycleAdmission } from "../src/full-cycle-admission.js";
import { watchFreeSlot } from "../src/full-cycle-admission-silence.js";
import { DATABASE_NAME } from "../src/full-cycle-admission-store.js";
import { readFullCycleSlot } from "../src/full-cycle-slot.js";
import {
  admissionDirectory,
  freeSlotWithWaiterAhead,
  waitInChild,
} from "./full-cycle-admission-fixture.js";

const ANSWER_MILLISECONDS = 200;
const rowsOf = (path: string) => {
  const db = new DatabaseSync(resolve(path, DATABASE_NAME), { readOnly: true });
  try {
    return db.prepare("SELECT nonce FROM waiters ORDER BY since").all();
  } finally {
    db.close();
  }
};
/** Since when the slot is recorded as free, or null. */
const freeSinceIn = (path: string) => {
  const db = new DatabaseSync(resolve(path, DATABASE_NAME), { readOnly: true });
  try {
    const row = db.prepare("SELECT since FROM slot_free").get() as { since: number } | undefined;
    return row?.since ?? null;
  } finally {
    db.close();
  }
};
/** What a waiter's attempt writes: it asks for the slot now. */
const asksAgain = (path: string) => {
  const db = new DatabaseSync(resolve(path, DATABASE_NAME));
  try {
    db.prepare("UPDATE waiters SET heartbeat=?").run(Date.now());
  } finally {
    db.close();
  }
};
const behind = (path: string, repositoryRoot: string, onWait?: () => void) =>
  acquireFullCycleAdmission({
    repositoryRoot,
    directory: path,
    signal: AbortSignal.timeout(40_000),
    // Only the rule under test may end the wait: no retry falls into the test's time.
    pollMilliseconds: 60_000,
    answerMilliseconds: ANSWER_MILLISECONDS,
    ...(onWait === undefined ? {} : { onWait }),
  });

it(
  "passes the slot through a waiter of another state directory, both ways",
  { timeout: 60_000 },
  async () => {
    const path = await admissionDirectory();
    const signal = AbortSignal.timeout(50_000);
    const holder = await acquireFullCycleAdmission({
      repositoryRoot: "/holder",
      directory: path,
      signal,
    });
    // Its presence stands in a directory of its own, so no wake crosses between it and this process.
    const child = waitInChild(path, 40_000, {
      priority: "resident",
      stateDirectory: await admissionDirectory(),
    });
    try {
      await child.saw("waiting");
      const last = acquireFullCycleAdmission({ repositoryRoot: "/last", directory: path, signal });
      await expect.poll(() => rowsOf(path).length).toBe(2);
      await holder.release();
      await child.saw("admitted");
      const admitted = await last;
      await admitted.release();
      expect(await child.exited).toBe(0);
    } finally {
      child.child.kill("SIGKILL");
    }
  },
);

it("goes past a live waiter that does not answer, wakes it once, and leaves it its place", async () => {
  let wakes = 0;
  const { path, depart } = await freeSlotWithWaiterAhead(() => (wakes += 1));
  try {
    const started = performance.now();
    const admitted = await behind(path, "/behind");
    // The waiter ahead had its time to take the slot, and then its time to answer the wake.
    expect(performance.now() - started).toBeGreaterThanOrEqual(2 * ANSWER_MILLISECONDS);
    expect(wakes).toBe(1);
    expect(rowsOf(path)).toEqual([{ nonce: "ahead" }]);
    await admitted.release();
  } finally {
    depart();
  }
});

it("keeps the order of the waiters that do answer", async () => {
  const { path, depart } = await freeSlotWithWaiterAhead();
  const order: string[] = [];
  const take = async (repositoryRoot: string, onWait: () => void) => {
    const admitted = await behind(path, repositoryRoot, onWait);
    order.push(repositoryRoot);
    await admitted.release();
  };
  try {
    let second: Promise<void> | null = null;
    const first = new Promise<void>((settle, fail) => {
      take("/first", () => (second = take("/second", () => undefined))).then(settle, fail);
    });
    await first;
    await second;
    expect(order).toEqual(["/first", "/second"]);
  } finally {
    depart();
  }
});

it("goes past one that answers every wake and never takes the slot, after its own time", async () => {
  // As a waiter of an earlier release behind a silent one, or one that stops right after it asked.
  let path = "";
  const ahead = await freeSlotWithWaiterAhead(() => asksAgain(path));
  path = ahead.path;
  try {
    const started = performance.now();
    const admitted = await behind(path, "/behind");
    expect(performance.now() - started).toBeGreaterThanOrEqual(3 * ANSWER_MILLISECONDS);
    expect(rowsOf(path)).toEqual([{ nonce: "ahead" }]);
    await admitted.release();
  } finally {
    ahead.depart();
  }
});

it("does not give way to one it went past until that one asks again, also an upgrade", async () => {
  // The fixture's waiter registered before any other, as an upgrade does.
  const { path, depart } = await freeSlotWithWaiterAhead();
  try {
    const admitted = await behind(path, "/behind");
    expect([await admitted.preempted(), await admitted.contended()]).toEqual([false, false]);
    asksAgain(path);
    expect([await admitted.preempted(), await admitted.contended()]).toEqual([true, true]);
    await admitted.release();
  } finally {
    depart();
  }
});

describe("the watch of a free slot", () => {
  const asked = (nonce: string, heartbeat: number) => ({ nonce, heartbeat });
  let clock = 0;
  beforeEach(() => {
    clock = 0;
    vi.spyOn(performance, "now").mockImplementation(() => clock);
    vi.spyOn(Date, "now").mockImplementation(() => 1_000 + clock);
  });
  afterEach(() => vi.restoreAllMocks());
  const watching = () => {
    const watch = watchFreeSlot(100);
    return {
      watch,
      at: (time: number, ahead: Parameters<typeof watch.mayTake>[0]) => {
        clock = time;
        return { may: watch.mayTake(ahead), wake: watch.toWake(), again: watch.lookAgainIn() };
      },
    };
  };

  it("wakes those ahead once, and passes the ones that did not ask since", () => {
    const { at } = watching();
    const silent = [asked("s", 1_000)];
    expect(at(0, silent)).toEqual({ may: false, wake: false, again: 100 });
    expect(at(99, silent)).toEqual({ may: false, wake: false, again: 1 });
    expect(at(100, silent)).toEqual({ may: false, wake: true, again: 100 });
    expect(at(199, silent)).toEqual({ may: false, wake: false, again: 1 });
    expect(at(200, silent).may).toBe(true);
  });

  it("gives each that answered a time of its own, and no more however often it asks", () => {
    const { at } = watching();
    at(0, [asked("s", 1_000), asked("a", 1_000), asked("b", 1_000)]);
    at(100, [asked("s", 1_000), asked("a", 1_000), asked("b", 1_000)]);
    const now = (time: number) =>
      at(time, [asked("s", 1_000), asked("a", 1_000 + time), asked("b", 1_100)]);
    expect(now(200)).toMatchObject({ may: false, again: 100 });
    expect(now(399)).toMatchObject({ may: false, again: 1 });
    expect(now(400).may).toBe(true);
  });

  it("counts that time again once one ahead took the slot, and goes past the silent one at once", () => {
    const { at } = watching();
    const s = asked("s", 1_000);
    at(0, [s, asked("a", 1_000), asked("b", 1_000)]);
    at(100, [s, asked("a", 1_000), asked("b", 1_000)]);
    // It never saw the slot held: "a" took it and gave it back between two looks.
    expect(at(290, [s, asked("b", 1_290)]).may).toBe(false);
    expect(at(389, [s, asked("b", 1_290)]).may).toBe(false);
    expect(at(395, [s]).may).toBe(true);
  });

  it("starts over at the next free slot, and is first with nobody ahead", () => {
    const { at } = watching();
    at(0, [asked("s", 1_000)]);
    at(100, [asked("s", 1_000)]);
    expect(at(210, null)).toMatchObject({ may: false, wake: false });
    expect(at(220, [asked("s", 1_000)])).toEqual({ may: false, wake: false, again: 100 });
    expect(at(320, [asked("s", 1_000)])).toMatchObject({ may: false, wake: true });
    expect(at(330, []).may).toBe(true);
  });
});

it("shows a free slot that nobody takes, and who did not ask for it, also under a later hold", async () => {
  const { path, depart } = await freeSlotWithWaiterAhead();
  const read = (now: number) =>
    readFullCycleSlot({ repositoryRoots: ["/behind"], now, directory: path });
  const minute = 60_000;
  const run = (sql: string, ...values: number[]) => {
    const db = new DatabaseSync(resolve(path, DATABASE_NAME));
    try {
      db.prepare(sql).run(...values);
    } finally {
      db.close();
    }
  };
  const setHeartbeat = (at: number) => run("UPDATE waiters SET heartbeat=?", at);
  try {
    const now = Date.now();
    // Just asked: the slot is only passing on.
    expect(await read(now)).toMatchObject({ status: "untaken", waiting: 1, silent: [] });
    const silent = [{ repositoryRoot: null, pid: process.pid }];
    expect(await read(now + minute)).toMatchObject({ status: "untaken", waiting: 1, silent });
    // Neither is one silent that no wake can have reached yet, nor when it is unknown since when.
    setHeartbeat(now - minute);
    expect(await read(now)).toMatchObject({ freeSince: expect.any(Number), silent: [] });
    run("DELETE FROM slot_free");
    expect(await read(now + minute)).toMatchObject({ freeSince: null, waiting: 1, silent: [] });

    // Whoever finds the slot free records since when, as after a holder that was killed.
    let freeSince: number | null = null;
    const admitted = await behind(path, "/behind", () => {
      freeSince = freeSinceIn(path);
    });
    expect(freeSince).toBeGreaterThanOrEqual(now);
    expect(freeSinceIn(path)).toBeNull();
    // Right after it was taken nobody is called silent: a healthy waiter's wake is on its way too.
    expect(await read(Date.now())).toMatchObject({ status: "held", silent: [] });
    expect(await read(Date.now() + minute)).toMatchObject({
      status: "held",
      holder: { repositoryRoot: "/behind" },
      waiting: 1,
      silent: [{ ...silent[0], lastAskedAt: now - minute }],
    });
    // One that asked while the slot was still free, before another took it, is not silent.
    setHeartbeat(Date.now() - 20_000);
    expect(await read(Date.now() + minute)).toMatchObject({ status: "held", silent: [] });
    await admitted.release();
  } finally {
    depart();
  }
  expect(await read(Date.now())).toEqual({ status: "free" });
});
