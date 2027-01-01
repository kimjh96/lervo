import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { onHeldAdmissionSignal } from "../src/full-cycle-admission.js";
import { boundFullCycleHold, type FullCycleHoldBound } from "../src/full-cycle-hold-bound.js";

const MINUTE = 60_000;
const UPGRADE = "knowledge_cycle_yielded_to_upgrade";
const REPOSITORY = "knowledge_cycle_yielded_to_waiting_repository";

let hold: FullCycleHoldBound | null = null;
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  hold?.end();
  hold = null;
  vi.useRealTimers();
});

/** A hold that starts now, with what waits for the slot under the test's control. */
function held() {
  const waiting = { repository: false, upgrade: false };
  hold = boundFullCycleHold(
    {
      contended: async () => waiting.repository || waiting.upgrade,
      preempted: async () => waiting.upgrade,
    },
    Date.now,
  );
  return { waiting, hold };
}

describe("how long one cycle holds the host's slot (ADR-0982)", () => {
  it("starts no further step after ten minutes, and gives up its work after twenty", async () => {
    const { waiting, hold } = held();
    waiting.repository = true;
    await vi.advanceTimersByTimeAsync(10 * MINUTE - 1);
    expect(await hold.mustYield()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await hold.mustYield()).toBe(true);
    expect(await hold.mustAbandon()).toBe(false);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(await hold.mustAbandon()).toBe(true);
    expect(hold.yieldReason()).toBe(REPOSITORY);
  });

  it("gives up a provider call for an upgrade, and never for a repository", async () => {
    const { waiting, hold } = held();
    waiting.repository = true;
    await vi.advanceTimersByTimeAsync(300 * MINUTE);
    expect(await hold.mustAbandon()).toBe(true);
    expect(await hold.mustAbandonCall()).toBe(false);
    expect(hold.yieldReason()).toBe(REPOSITORY);
    waiting.upgrade = true;
    expect(await hold.mustAbandonCall()).toBe(true);
    expect(hold.yieldReason()).toBe(UPGRADE);
  });

  it("goes on for as long as it needs while nothing waits", async () => {
    const { waiting, hold } = held();
    await vi.advanceTimersByTimeAsync(300 * MINUTE);
    expect(await hold.mustYield()).toBe(false);
    expect(await hold.mustAbandon()).toBe(false);
    waiting.repository = true;
    expect(await hold.mustYield()).toBe(true);
    expect(await hold.mustAbandon()).toBe(true);
  });

  it("gives way to an upgrade at once, and names whom it gave way to", async () => {
    const { waiting, hold } = held();
    waiting.upgrade = true;
    expect(await hold.mustYield()).toBe(true);
    expect(await hold.mustAbandon()).toBe(true);
    expect(hold.yieldReason()).toBe(UPGRADE);
    await vi.advanceTimersByTimeAsync(20 * MINUTE);
    waiting.upgrade = false;
    waiting.repository = true;
    expect(await hold.mustAbandon()).toBe(true);
    expect(hold.yieldReason()).toBe(REPOSITORY);
    waiting.upgrade = true;
    expect(await hold.mustAbandon()).toBe(true);
    expect(hold.yieldReason()).toBe(UPGRADE);
  });

  it("lets a document check ask for ten minutes after it read past every bound (ADR-1205)", async () => {
    const { waiting, hold } = held();
    waiting.repository = true;
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect([await hold.mustYield(), await hold.mustAbandon()]).toEqual([true, true]);
    hold.beginAsking();
    await vi.advanceTimersByTimeAsync(10 * MINUTE - 1);
    expect([await hold.mustYield(), await hold.mustAbandon()]).toEqual([false, false]);
    await vi.advanceTimersByTimeAsync(1);
    expect([await hold.mustYield(), await hold.mustAbandon()]).toEqual([true, true]);
  });

  it("gives way again once the check ended, and to an upgrade while it asks", async () => {
    const { waiting, hold } = held();
    waiting.repository = true;
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    const end = hold.beginAsking();
    waiting.upgrade = true;
    expect([await hold.mustYield(), await hold.mustAbandon()]).toEqual([true, true]);
    expect(await hold.mustAbandonCall()).toBe(true);
    waiting.upgrade = false;
    expect(await hold.mustYield()).toBe(false);
    end();
    expect([await hold.mustYield(), await hold.mustAbandon()]).toEqual([true, true]);
  });

  it("asks work in flight once, at the bound, and never after the hold ended", async () => {
    let signals = 0;
    const stop = onHeldAdmissionSignal(() => (signals += 1));
    const { hold } = held();
    await vi.advanceTimersByTimeAsync(20 * MINUTE - 1);
    expect(signals).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(signals).toBe(1);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(signals).toBe(1);
    hold.end();
    held().hold.end();
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(signals).toBe(1);
    stop();
  });
});
