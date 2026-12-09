// ADR-0793: a long-lived process waiting for a host check slot treats a busy database as no answer
// and asks again, runs its work without a slot when a poll fails for any other reason, and keeps
// its ticket fresh more often than the silence limit. Found in review of 68747fc05: none of these
// paths had a test, so leaving the ticket, throwing instead of running, a changed line, or a
// refresh slower than the silence limit all passed.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { CHECK_SLOT_SILENT_MS } from "../src/check-slot-admission.js";
import { type InProcessCheckSlotPorts, underHostCheckSlot } from "../src/check-slot-in-process.js";
import {
  CheckSlotStoreBusy,
  defaultCheckSlotDirectory,
  openCheckSlotStore,
  type CheckSlotStore,
} from "../src/check-slot-store.js";

const directories: string[] = [];
const stores: CheckSlotStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true });
});

/** Ports whose polls write their ticket first and then fail as `failPoll` says, as a failure after the insert would. */
async function host(failPoll: (count: number) => Error | null) {
  const directory = await mkdtemp(join(tmpdir(), "lervo-check-slots-failures-"));
  directories.push(directory);
  const open = () => openCheckSlotStore({ directory, parallelism: 3, alive: () => true });
  const observer = open();
  stores.push(observer);
  const reports: string[] = [];
  const periods: number[] = [];
  let polls = 0;
  let clock = 10_000;
  const ports: InProcessCheckSlotPorts = {
    open: () => {
      const store = open();
      return {
        ...store,
        poll: (ticket, pid, now) => {
          polls += 1;
          const result = store.poll(ticket, pid, now);
          const failure = failPoll(polls);
          if (failure !== null) throw failure;
          return result;
        },
      };
    },
    pid: 41,
    ticket: () => "resident-suite",
    now: () => clock,
    sleep: async (milliseconds) => {
      clock += milliseconds;
    },
    random: () => 0,
    every: (milliseconds) => {
      periods.push(milliseconds);
      return () => {};
    },
    report: (text) => reports.push(text),
  };
  const counted = () => {
    const snapshot = observer.snapshot(clock);
    return { holding: snapshot.holding, waiting: snapshot.waiting };
  };
  return { ports, reports, periods, counted };
}

describe("a host check slot held in process when its store fails (ADR-0793)", () => {
  it("gives its ticket back, says why, and runs the work when a poll fails", async () => {
    const { ports, reports, counted } = await host(() => new Error("disk I/O error"));
    let during: ReturnType<typeof counted> | null = null;
    const result = await underHostCheckSlot(
      async () => {
        during = counted();
        return "ran";
      },
      undefined,
      ports,
    );
    expect(result).toBe("ran");
    expect(reports).toEqual([
      "Lervo could not use the host check slots (the slot store failed), so this verification suite runs without a slot.",
    ]);
    // The work runs without a slot, so nothing still counts as holding or waiting for one.
    expect(during).toEqual({ holding: 0, waiting: 0 });
  });

  it("asks again after a busy database and runs with a slot, saying nothing", async () => {
    const { ports, reports, counted } = await host((count) =>
      count === 1 ? new CheckSlotStoreBusy() : null,
    );
    let during: ReturnType<typeof counted> | null = null;
    await underHostCheckSlot(
      async () => {
        during = counted();
      },
      undefined,
      ports,
    );
    expect(reports).toEqual([]);
    expect(during).toEqual({ holding: 1, waiting: 0 });
  });

  it("refreshes its ticket more often than the silence limit, so a long suite keeps its slot", async () => {
    const { ports, periods } = await host(() => null);
    await underHostCheckSlot(async () => "ran", undefined, ports);
    expect(periods).toHaveLength(1);
    expect(periods[0]).toBeLessThan(CHECK_SLOT_SILENT_MS);
  });
});

describe("the host check slot directory (ADR-0793)", () => {
  it("takes only an absolute directory from the environment", () => {
    const home = join(tmpdir(), "lervo-home");
    const own = join(home, ".lervo", "state", "check-slots");
    const named = join(tmpdir(), "lervo-named-check-slots");
    expect(defaultCheckSlotDirectory(home, { LERVO_CHECK_SLOT_DIRECTORY: named })).toBe(named);
    // A relative path would name a different line in every working directory.
    for (const relative of ["check-slots", "./check-slots", ""]) {
      expect(defaultCheckSlotDirectory(home, { LERVO_CHECK_SLOT_DIRECTORY: relative })).toBe(own);
    }
    expect(defaultCheckSlotDirectory(home, {})).toBe(own);
    expect(isAbsolute(defaultCheckSlotDirectory(home, {}))).toBe(true);
  });
});
