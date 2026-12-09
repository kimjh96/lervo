// ADR-0793: a long-lived process, such as the resident running a repository's verification suite,
// holds one host check slot while its work runs, waits in line behind the sessions' heavy checks,
// and never runs the work when its wait is stopped. A real store in a private directory, fake
// owners, and a fake clock: no process starts.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { type InProcessCheckSlotPorts, underHostCheckSlot } from "../src/check-slot-in-process.js";
import {
  type CheckSlotStore,
  CheckSlotStoreUnavailable,
  openCheckSlotStore,
} from "../src/check-slot-store.js";

const directories: string[] = [];
const stores: CheckSlotStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true });
});

const RESIDENT = 41;
const SESSION_SHELL = 42;

async function host(parallelism = 3) {
  const directory = await mkdtemp(join(tmpdir(), "lervo-check-slots-in-process-"));
  directories.push(directory);
  const living = new Set([RESIDENT, SESSION_SHELL]);
  // The slot closes the store it opened; only the observer is closed here.
  const open = () =>
    openCheckSlotStore({ directory, parallelism, alive: (pid) => living.has(pid) });
  const observer = open();
  stores.push(observer);
  let clock = 10_000;
  const reports: string[] = [];
  const ticks: Array<() => void> = [];
  const naps: number[] = [];
  let napped: (() => void) | undefined;
  const ports: InProcessCheckSlotPorts = {
    open,
    pid: RESIDENT,
    ticket: () => "resident-suite",
    now: () => clock,
    sleep: async (milliseconds) => {
      naps.push(milliseconds);
      clock += milliseconds;
      napped?.();
    },
    random: () => 0,
    every: (_milliseconds, tick) => {
      ticks.push(tick);
      return () => ticks.splice(ticks.indexOf(tick), 1);
    },
    report: (text) => reports.push(text),
  };
  return {
    observer,
    ports,
    reports,
    ticks,
    naps,
    advance: (milliseconds: number) => (clock += milliseconds),
    onNap: (listener: () => void) => (napped = listener),
  };
}

describe("a host check slot held in process (ADR-0793)", () => {
  it("holds one slot while the work runs, keeps it fresh, and gives it back", async () => {
    const { observer, ports, ticks, advance } = await host();
    const result = await underHostCheckSlot(
      async () => {
        expect(observer.snapshot(ports.now())).toMatchObject({ holding: 1, waiting: 0 });
        // A suite longer than the silence limit keeps its slot through the refresh.
        advance(150_000);
        for (const tick of ticks) tick();
        expect(observer.snapshot(ports.now()).holding).toBe(1);
        return "passed";
      },
      undefined,
      ports,
    );
    expect(result).toBe("passed");
    expect(observer.snapshot(ports.now())).toMatchObject({ holding: 0, waiting: 0 });
    expect(ticks).toEqual([]);
  });

  it("waits in line behind a session's heavy check and runs once its slot frees", async () => {
    const { observer, ports, naps, onNap } = await host(3);
    expect(observer.poll("session-check", SESSION_SHELL, 9_000).standing.admitted).toBe(true);
    let ran = false;
    onNap(() => {
      expect(ran).toBe(false);
      expect(observer.snapshot(ports.now())).toMatchObject({ holding: 1, waiting: 1 });
      if (naps.length === 3) observer.release("session-check");
    });
    await underHostCheckSlot(
      async () => {
        ran = true;
        expect(observer.snapshot(ports.now())).toMatchObject({ holding: 1, waiting: 0 });
      },
      undefined,
      ports,
    );
    expect(ran).toBe(true);
    expect(naps).toEqual([1000, 1000, 1000]);
    expect(observer.snapshot(ports.now()).lastHour).toMatchObject({ waited: 1, gaveUp: 0 });
  });

  it("gives the slot back when the work fails", async () => {
    const { observer, ports } = await host();
    await expect(
      underHostCheckSlot(
        async () => {
          throw new Error("suite crashed");
        },
        undefined,
        ports,
      ),
    ).rejects.toThrow("suite crashed");
    expect(observer.snapshot(ports.now()).holding).toBe(0);
  });

  it("runs nothing when its wait is stopped, and leaves no ticket", async () => {
    const { observer, ports, naps, onNap } = await host(3);
    observer.poll("session-check", SESSION_SHELL, 9_000);
    const stop = new AbortController();
    onNap(() => {
      if (naps.length === 2) stop.abort(new Error("convergence stopped"));
    });
    let ran = false;
    await expect(
      underHostCheckSlot(
        async () => {
          ran = true;
        },
        stop.signal,
        ports,
      ),
    ).rejects.toThrow("convergence stopped");
    expect(ran).toBe(false);
    expect(observer.snapshot(ports.now())).toMatchObject({ holding: 1, waiting: 0 });
    expect(observer.snapshot(ports.now()).lastHour.abandoned).toBe(1);
  });

  it("runs the work without a slot, and says why, when the slots cannot be used", async () => {
    const { ports, reports } = await host();
    const result = await underHostCheckSlot(async () => "ran", undefined, {
      ...ports,
      open: () => {
        throw new CheckSlotStoreUnavailable("check_slot_directory_unsafe");
      },
    });
    expect(result).toBe("ran");
    expect(reports).toEqual([
      "Lervo could not open the host check slots (check_slot_directory_unsafe), so this verification suite runs without a slot.",
    ]);
  });
});
