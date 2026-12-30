import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  heldOffByOwnTurn,
  turnEndsInTime,
  TURN_IN_FLIGHT_MILLISECONDS,
} from "../src/cycle-turn-wait.js";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const never = new Promise<void>(() => undefined);
const nobody = async () => false;

function waited(turn: Promise<void>, abandons: () => Promise<boolean>, signal: AbortSignal) {
  const answers: boolean[] = [];
  void turnEndsInTime(turn, { mustAbandonCall: abandons }, signal).then((ended) =>
    answers.push(ended),
  );
  return answers;
}

it("waits for a turn that ends within the bound, and for one that fails", async () => {
  const signal = new AbortController().signal;
  const ending = new Promise<void>((resolve) =>
    setTimeout(resolve, TURN_IN_FLIGHT_MILLISECONDS - 1),
  );
  const answers = waited(ending, nobody, signal);
  await vi.advanceTimersByTimeAsync(TURN_IN_FLIGHT_MILLISECONDS - 2);
  expect(answers).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(answers).toEqual([true]);
  await expect(
    turnEndsInTime(Promise.reject(new Error("turn")), { mustAbandonCall: nobody }, signal),
  ).resolves.toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it("stops waiting at the bound for a turn that does not end", async () => {
  const answers = waited(never, nobody, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(TURN_IN_FLIGHT_MILLISECONDS - 1);
  expect(answers).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(answers).toEqual([false]);
  expect(vi.getTimerCount()).toBe(0);
});

it("stops waiting once the cycle is abandoned, before the wait or during it", async () => {
  const cycle = new AbortController();
  const answers = waited(never, nobody, cycle.signal);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(answers).toEqual([]);
  cycle.abort();
  await vi.advanceTimersByTimeAsync(0);
  expect(answers).toEqual([false]);
  await expect(turnEndsInTime(never, { mustAbandonCall: nobody }, cycle.signal)).resolves.toBe(
    false,
  );
});

it("stops waiting for an upgrade that waits for the slot", async () => {
  let upgrade = false;
  const answers = waited(never, async () => upgrade, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(answers).toEqual([]);
  upgrade = true;
  await vi.advanceTimersByTimeAsync(2_000);
  expect(answers).toEqual([false]);
});

it("names the upgrade it gave way to, or this process's continuity turn", async () => {
  const yieldReason = () => "knowledge_cycle_yielded_to_upgrade" as const;
  await expect(
    heldOffByOwnTurn({ mustAbandonCall: async () => true, yieldReason }),
  ).resolves.toEqual({ status: "busy", reason: "knowledge_cycle_yielded_to_upgrade" });
  await expect(heldOffByOwnTurn({ mustAbandonCall: nobody, yieldReason })).resolves.toEqual({
    status: "busy",
    reason: "knowledge_worker_lock_held",
    heldBy: { pid: process.pid, work: "continuity" },
  });
});
