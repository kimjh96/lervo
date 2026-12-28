// ADR-0717: a session waits in line for a host check slot and sees why; a wait that gives up runs
// nothing and says so (owner rule rule_71ba2fb3); the holder releases the slot when the shell ends.
// Fake holders and a fake clock only: no process starts.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  type CheckSlotStore,
  CheckSlotStoreBusy,
  openCheckSlotStore,
} from "@lervo/node-work-admission";

import { acquireCheckSlot } from "../src/check-slot-acquire.js";
import { CHECK_SLOT_MAXIMUM_HOLD_MS, holdCheckSlot } from "../src/check-slot-hold.js";

const directories: string[] = [];
const stores: CheckSlotStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true });
});

/** A host with a cap of one, a fake clock, and a set of running process IDs. */
async function host() {
  const directory = await mkdtemp(join(tmpdir(), "lervo-check-slot-acquire-"));
  directories.push(directory);
  const living = new Set<number>();
  const store = openCheckSlotStore({ directory, parallelism: 3, alive: (pid) => living.has(pid) });
  stores.push(store);
  const clock = { now: 1_000_000 };
  return { store, living, clock };
}

function ports(
  setup: Awaited<ReturnType<typeof host>>,
  options: { holderPid?: number | null; onSleep?: (now: number) => void } = {},
) {
  const reports: string[] = [];
  const started: { ticket: string; shellPid: number }[] = [];
  const controller = new AbortController();
  return {
    reports,
    started,
    controller,
    ports: {
      store: setup.store,
      ticket: "00000000-0000-4000-8000-000000000001",
      pid: 500,
      now: () => setup.clock.now,
      sleep: async (milliseconds: number) => {
        setup.clock.now += milliseconds;
        options.onSleep?.(setup.clock.now);
      },
      random: () => 0,
      startHolder: (ticket: string, shellPid: number) => {
        started.push({ ticket, shellPid });
        const pid = options.holderPid === undefined ? 600 : options.holderPid;
        if (pid !== null) setup.living.add(pid);
        return pid;
      },
      report: (text: string) => reports.push(text),
      interrupted: controller.signal,
    },
  };
}

describe("taking a host check slot (ADR-0717)", () => {
  it("takes a free slot at once, hands it to the holder, and prints nothing", async () => {
    const setup = await host();
    setup.living.add(500);
    const run = ports(setup);
    expect(await acquireCheckSlot({ shellPid: 77, maxWaitSeconds: 60 }, run.ports)).toEqual({
      outcome: "admitted",
      status: 0,
    });
    expect(run.started).toEqual([{ ticket: run.ports.ticket, shellPid: 77 }]);
    expect(run.reports).toEqual([]);
    // The acquiring process exits; the holder keeps the slot.
    setup.living.delete(500);
    expect(setup.store.snapshot(setup.clock.now)).toMatchObject({ holding: 1, waiting: 0 });
  });

  it("says why it waits, takes the slot when the holder's shell ends, and says how long it waited", async () => {
    const setup = await host();
    setup.living.add(500).add(900);
    setup.store.poll("held-by-another-session", 900, setup.clock.now);
    const run = ports(setup, {
      onSleep: (now) => {
        if (now >= 1_000_000 + 20_000) setup.living.delete(900);
      },
    });
    expect(await acquireCheckSlot({ shellPid: 77, maxWaitSeconds: 60 }, run.ports)).toMatchObject({
      outcome: "admitted",
      status: 0,
    });
    expect(run.reports[0]).toBe(
      "Lervo: waiting for a host check slot. 1 of 1 slots are held by other heavy checks, and this command is 1st in line (1 slots is the default for 3 CPUs). It waits up to 60s.\n",
    );
    expect(run.reports[1]).toBe(
      "Lervo: still waiting for a host check slot after 15s: 1st in line, 1 of 1 held.\n",
    );
    expect(run.reports.at(-1)).toBe("Lervo: took a host check slot after 20s.\n");
    expect(setup.store.snapshot(setup.clock.now).lastHour).toMatchObject({
      waited: 1,
      longestWaitMs: 20_000,
    });
  });

  it("gives up past its wait, leaves no ticket, runs nothing, and says so", async () => {
    const setup = await host();
    setup.living.add(500).add(900);
    setup.store.poll("held-by-another-session", 900, setup.clock.now);
    const run = ports(setup, {
      // The other session keeps refreshing its slot.
      onSleep: (now) => setup.store.refresh("held-by-another-session", 900, now),
    });
    expect(await acquireCheckSlot({ shellPid: 77, maxWaitSeconds: 5 }, run.ports)).toEqual({
      outcome: "gave_up",
      status: 75,
    });
    expect(run.started).toEqual([]);
    expect(run.reports.at(-1)).toBe(
      "check_slot_wait_gave_up: Lervo gave up after 5s waiting for a host check slot (1 of 1 held, 1st in line). The command did not run. Run it again, or give the call a longer timeout.\n",
    );
    const snapshot = setup.store.snapshot(setup.clock.now);
    expect(snapshot).toMatchObject({ holding: 1, waiting: 0 });
    expect(snapshot.lastHour).toMatchObject({ gaveUp: 1, longestWaitMs: 5000 });
  });

  it("says it was stopped, with the signal's own status, and records the wait as abandoned", async () => {
    const setup = await host();
    setup.living.add(500).add(900);
    setup.store.poll("held-by-another-session", 900, setup.clock.now);
    const run = ports(setup, { onSleep: () => run.controller.abort("SIGTERM") });
    expect(await acquireCheckSlot({ shellPid: 77, maxWaitSeconds: 60 }, run.ports)).toEqual({
      outcome: "abandoned",
      status: 143,
    });
    expect(run.reports.at(-1)).toBe(
      "check_slot_wait_stopped: Lervo was stopped by SIGTERM after 1s waiting for a host check slot. The command did not run.\n",
    );
    expect(setup.store.snapshot(setup.clock.now)).toMatchObject({
      waiting: 0,
      lastHour: { abandoned: 1 },
    });
  });

  it("keeps waiting while the slot database is busy, instead of running without a slot (Bora, pli_8b4df82c 1)", async () => {
    const setup = await host();
    setup.living.add(500);
    let busy = 3;
    const run = ports(setup);
    const store: CheckSlotStore = {
      ...setup.store,
      poll: (...args) => {
        if (busy > 0) {
          busy -= 1;
          throw new CheckSlotStoreBusy();
        }
        return setup.store.poll(...args);
      },
    };
    expect(
      await acquireCheckSlot({ shellPid: 77, maxWaitSeconds: 60 }, { ...run.ports, store }),
    ).toEqual({ outcome: "admitted", status: 0 });
    expect(run.reports).toEqual(["Lervo: took a host check slot after 3s.\n"]);
    expect(run.started).toHaveLength(1);
  });

  it("gives up and runs nothing when the slot database stays busy past the wait", async () => {
    const setup = await host();
    setup.living.add(500);
    const run = ports(setup);
    const store: CheckSlotStore = {
      ...setup.store,
      poll: () => {
        throw new CheckSlotStoreBusy();
      },
    };
    expect(
      await acquireCheckSlot({ shellPid: 77, maxWaitSeconds: 3 }, { ...run.ports, store }),
    ).toEqual({ outcome: "gave_up", status: 75 });
    expect(run.reports).toEqual([
      "check_slot_wait_gave_up: Lervo gave up after 3s waiting for a host check slot (the slot database stayed busy). The command did not run. Run it again, or give the call a longer timeout.\n",
    ]);
  });

  it("runs the command with a line saying it has no slot when the holder did not start", async () => {
    const setup = await host();
    setup.living.add(500);
    const run = ports(setup, { holderPid: null });
    expect(await acquireCheckSlot({ shellPid: 77, maxWaitSeconds: 60 }, run.ports)).toEqual({
      outcome: "holder_failed",
      status: 0,
    });
    expect(run.reports).toEqual([
      "check_slots_unavailable: Lervo could not use the host check slots (its holder did not start), so this command runs without a slot.\n",
    ]);
    expect(setup.store.snapshot(setup.clock.now)).toMatchObject({ holding: 0, waiting: 0 });
  });
});

/** Holds ticket `t` for shell 77 until `until` says the shell is gone, counting refreshes. */
async function hold(
  setup: Awaited<ReturnType<typeof host>>,
  options: {
    until?: (elapsed: number) => boolean;
    startedAt?: (elapsed: number) => string | null;
    store?: CheckSlotStore;
  } = {},
) {
  setup.living.add(600).add(77);
  setup.store.poll("t", 500, setup.clock.now);
  const refreshes: number[] = [];
  const store = options.store ?? setup.store;
  const elapsed = () => setup.clock.now - 1_000_000;
  await holdCheckSlot(
    { ticket: "t", shellPid: 77, shellStarted: "Fri Dec  4 08:00:00 2026" },
    {
      store: {
        ...store,
        refresh: (ticket, pid, now) => (
          refreshes.push(now - 1_000_000),
          store.refresh(ticket, pid, now)
        ),
      },
      pid: 600,
      now: () => setup.clock.now,
      sleep: async (milliseconds) => {
        setup.clock.now += milliseconds;
        if (options.until?.(elapsed()) === true) setup.living.delete(77);
      },
      alive: (pid) => setup.living.has(pid),
      startedAt: (pid) =>
        pid === 77 ? (options.startedAt?.(elapsed()) ?? "Fri Dec  4 08:00:00 2026") : null,
    },
  );
  // The ticket's row is gone exactly when refreshing it changes nothing.
  return { refreshes, released: !setup.store.refresh("t", 600, setup.clock.now), elapsed };
}

describe("holding a host check slot (ADR-0717)", () => {
  it("refreshes the ticket while the shell runs and releases it once the shell ends", async () => {
    const setup = await host();
    const result = await hold(setup, { until: (elapsed) => elapsed >= 45_000 });
    expect(result.refreshes).toEqual([0, 20_000, 40_000]);
    expect(result.released).toBe(true);
  });

  it("keeps holding when its first refresh finds the database busy (Bora, pli_8b4df82c 2)", async () => {
    const setup = await host();
    let busy = true;
    const store: CheckSlotStore = {
      ...setup.store,
      refresh: (...args) => {
        if (busy) {
          busy = false;
          throw new CheckSlotStoreBusy();
        }
        return setup.store.refresh(...args);
      },
    };
    const result = await hold(setup, { store, until: (elapsed) => elapsed >= 25_000 });
    expect(result.refreshes).toEqual([0, 20_000]);
    expect(result.released).toBe(true);
    expect(result.elapsed()).toBe(25_000);
  });

  it("gives the slot back after an hour even while the shell still runs (Bora, pli_8b4df82c 3)", async () => {
    const setup = await host();
    const result = await hold(setup);
    expect(result.elapsed()).toBe(CHECK_SLOT_MAXIMUM_HOLD_MS);
    expect(result.released).toBe(true);
  });

  it("gives the slot back when the shell's ID now belongs to another process (Bora, pli_8b4df82c 4)", async () => {
    const setup = await host();
    // The shell ended at 5s, and by the next check its ID ran a process started later.
    const result = await hold(setup, {
      startedAt: (elapsed) => (elapsed >= 5000 ? "Fri Dec  4 09:30:00 2026" : null),
    });
    expect(result.elapsed()).toBe(20_000);
    expect(result.released).toBe(true);
  });

  it("stops at once when its ticket is gone", async () => {
    const setup = await host();
    setup.living.add(77);
    let slept = false;
    await holdCheckSlot(
      { ticket: "missing", shellPid: 77, shellStarted: null },
      {
        store: setup.store,
        pid: 600,
        now: () => setup.clock.now,
        sleep: async () => {
          slept = true;
        },
        alive: () => true,
        startedAt: () => null,
      },
    );
    expect(slept).toBe(false);
  });
});
