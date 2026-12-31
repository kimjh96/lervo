// ADR-1179: a waiter ahead that gets no signal, or answers none, never keeps the slot from the others.
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, it, vi } from "vitest";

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

it("asks once for a free slot, and calls nobody silent before the time to answer is over", () => {
  let clock = 0;
  const monotonic = vi.spyOn(performance, "now").mockImplementation(() => clock);
  try {
    const watch = watchFreeSlot(100);
    const at = (time: number, slotIsFree: boolean) => {
      clock = time;
      return watch.saw(slotIsFree);
    };
    expect([at(0, true), at(99, true), at(100, true), at(150, true)]).toEqual([
      false,
      false,
      true,
      false,
    ]);
    clock = 199;
    expect(watch.silentSince()).toBeNull();
    clock = 200;
    expect(watch.silentSince()).not.toBeNull();
    // Somebody took it: the next free slot starts over.
    expect(at(210, false)).toBe(false);
    expect(watch.silentSince()).toBeNull();
    expect([at(220, true), at(310, true), at(320, true)]).toEqual([false, false, true]);
  } finally {
    monotonic.mockRestore();
  }
});

it("shows a free slot that nobody takes, and who did not ask for it, also under a later hold", async () => {
  const { path, depart } = await freeSlotWithWaiterAhead();
  const read = (now: number) =>
    readFullCycleSlot({ repositoryRoots: ["/behind"], now, directory: path });
  const minute = 60_000;
  try {
    const now = Date.now();
    // Just asked: the slot is only passing on.
    expect(await read(now)).toMatchObject({ status: "untaken", waiting: 1, silent: [] });
    const silent = [{ repositoryRoot: null, pid: process.pid }];
    expect(await read(now + minute)).toMatchObject({ status: "untaken", waiting: 1, silent });

    const db = new DatabaseSync(resolve(path, DATABASE_NAME));
    db.prepare("UPDATE waiters SET heartbeat=?").run(now - minute);
    db.close();
    const admitted = await behind(path, "/behind");
    expect(await read(Date.now())).toMatchObject({
      status: "held",
      holder: { repositoryRoot: "/behind" },
      waiting: 1,
      silent: [{ ...silent[0], lastAskedAt: now - minute }],
    });
    await admitted.release();
  } finally {
    depart();
  }
  expect(await read(Date.now())).toEqual({ status: "free" });
});
