// ADR-0717: the host check slots' database, shared by separate connections as separate processes
// share it. Fake holders only: liveness is a set of process IDs, and no process runs.
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, describe, expect, it } from "vitest";

import { CHECK_SLOT_SILENT_MS } from "../src/check-slot-admission.js";
import { type CheckSlotStore, openCheckSlotStore } from "../src/check-slot-store.js";

const directories: string[] = [];
const stores: CheckSlotStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true });
});

async function slots(parallelism = 6) {
  const directory = await mkdtemp(join(tmpdir(), "lervo-check-slots-"));
  directories.push(directory);
  const living = new Set<number>();
  const open = () => {
    const store = openCheckSlotStore({ directory, parallelism, alive: (pid) => living.has(pid) });
    stores.push(store);
    return store;
  };
  return { directory, living, open };
}

describe("the host check slot store (ADR-0717)", () => {
  it("never admits past the cap across connections, and admits the next in line on release", async () => {
    const { living, open } = await slots(6);
    const [first, second] = [open(), open()];
    for (const pid of [11, 12, 13]) living.add(pid);
    expect(first.poll("a", 11, 1000).standing).toEqual({ admitted: true });
    expect(second.poll("b", 12, 1001).standing).toEqual({ admitted: true });
    const third = first.poll("c", 13, 1002);
    expect(third.cap).toEqual({ cap: 2, source: "auto", parallelism: 6 });
    expect(third.standing).toEqual({ admitted: false, place: 1, holding: 2, waiting: 1 });
    expect(second.snapshot(1003)).toMatchObject({ holding: 2, waiting: 1 });
    second.release("a");
    expect(second.poll("c", 13, 1004).standing).toEqual({ admitted: true });
  });

  it("frees the slot of a holder that died or fell silent", async () => {
    const { living, open } = await slots(3);
    const store = open();
    living.add(21).add(22);
    expect(store.poll("holder", 21, 1000).standing.admitted).toBe(true);
    expect(store.poll("waiter", 22, 1001).standing.admitted).toBe(false);
    living.delete(21);
    expect(store.poll("waiter", 22, 1002).standing.admitted).toBe(true);
    living.add(23);
    expect(store.poll("next", 23, 1003).standing.admitted).toBe(false);
    // The waiter's owner still runs but stopped refreshing, as a reused process ID would.
    expect(store.poll("next", 23, 1003 + CHECK_SLOT_SILENT_MS).standing.admitted).toBe(true);
  });

  it("hands a ticket to its holder and reports a ticket that is gone", async () => {
    const { living, open } = await slots(3);
    const store = open();
    living.add(31).add(32);
    store.poll("t", 31, 1000);
    expect(store.refresh("t", 32, 2000)).toBe(true);
    living.delete(31);
    expect(store.snapshot(2001).holding).toBe(1);
    store.release("t");
    expect(store.refresh("t", 32, 3000)).toBe(false);
  });

  it("sets and clears the host's cap", async () => {
    const { open } = await slots(10);
    const store = open();
    expect(store.setCap(5)).toEqual({ cap: 5, source: "set", parallelism: 10 });
    expect(open().snapshot(0).cap.cap).toBe(5);
    expect(store.setCap(null)).toEqual({ cap: 3, source: "auto", parallelism: 10 });
  });

  it("keeps only the numbers of finished waits, and summarizes the last hour", async () => {
    const { directory, living, open } = await slots(3);
    const store = open();
    const hour = 60 * 60 * 1000;
    store.recordWait(1000, 90_000, "admitted");
    store.recordWait(hour + 2000, 200, "admitted");
    store.recordWait(hour + 3000, 12_000, "admitted");
    store.recordWait(hour + 4000, 60_000, "gave_up");
    store.recordWait(hour + 5000, 300, "abandoned");
    living.add(41);
    store.poll("holder", 41, hour + 6000);
    living.add(42);
    store.poll("waiting", 42, hour + 6000);
    expect(store.snapshot(hour + 10_000)).toEqual({
      cap: { cap: 1, source: "auto", parallelism: 3 },
      holding: 1,
      waiting: 1,
      longestCurrentWaitMs: 4000,
      lastHour: {
        waited: 3,
        longestWaitMs: 60_000,
        gaveUp: 1,
        abandoned: 1,
        since: new Date(hour + 3000).toISOString(),
      },
    });
    const database = new DatabaseSync(join(directory, "slots.sqlite"), { readOnly: true });
    try {
      expect(
        database.prepare("SELECT name FROM pragma_table_info('waits') ORDER BY cid").all(),
      ).toEqual([{ name: "id" }, { name: "ended_at" }, { name: "waited_ms" }, { name: "outcome" }]);
      expect(
        database.prepare("SELECT name FROM pragma_table_info('tickets') ORDER BY cid").all(),
      ).toEqual([
        { name: "ticket" },
        { name: "owner_pid" },
        { name: "requested_at" },
        { name: "last_seen_at" },
        { name: "admitted_at" },
      ]);
    } finally {
      database.close();
    }
    expect((await stat(join(directory, "slots.sqlite"))).mode & 0o777).toBe(0o600);
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
  });

  it("forgets waits older than a day", async () => {
    const { open } = await slots(3);
    const store = open();
    const day = 24 * 60 * 60 * 1000;
    store.recordWait(1000, 60_000, "gave_up");
    store.recordWait(day + 2000, 10, "admitted");
    expect(store.snapshot(1500).lastHour.gaveUp).toBe(0);
  });
});
