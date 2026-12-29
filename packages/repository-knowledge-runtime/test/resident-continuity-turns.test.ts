import { expect, it, vi } from "vitest";

import type { ConvergenceContinuity } from "../src/convergence-continuity.js";
import { continuityTurnDueAt, residentContinuityTurns } from "../src/resident-continuity-turns.js";

const inTime = (turn: Promise<void>) => turn.then(() => true);
const past = new Date(Date.now() - 60_000).toISOString();

function turns(outcomes: { status: "busy" | "reconciled"; state: unknown }[]) {
  const due: (number | null)[] = [];
  const turn = vi.fn(async () => outcomes.shift() ?? { status: "reconciled", state: null });
  const control = residentContinuityTurns({
    continuity: { turn } as unknown as ConvergenceContinuity,
    signal: new AbortController().signal,
    held: async () => false,
    onDue: (at) => due.push(at),
    onFailure: () => undefined,
  });
  return { control, due, turn };
}

it("keeps a turn asked for while the cycle works until the cycle ends, and runs it once", async () => {
  const { control, due, turn } = turns([]);
  await control.whileCycleWorks(async () => {
    await control.run();
    await control.run({ force: true });
    await control.run();
    expect(turn).not.toHaveBeenCalled();
  }, inTime);
  expect(due).toEqual([]);
  control.afterCycle();
  await control.settled();
  expect(turn.mock.calls).toEqual([[expect.objectContaining({ force: true })]]);
  control.afterCycle();
  await control.settled();
  expect(turn).toHaveBeenCalledTimes(1);
});

it("lets the turn in flight end before the cycle works, and keeps its forced repeat for after", async () => {
  const { control, turn } = turns([]);
  let release!: () => void;
  turn.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => (release = resolve));
    return { status: "reconciled", state: null };
  });
  void control.run();
  await vi.waitFor(() => expect(turn).toHaveBeenCalledTimes(1));
  void control.run({ force: true });
  const work = vi.fn(async () => "worked");
  const worked = control.whileCycleWorks(work, inTime);
  await new Promise((resolve) => setImmediate(resolve));
  expect(work).not.toHaveBeenCalled();
  release();
  expect(await worked).toBe("worked");
  expect(turn).toHaveBeenCalledTimes(1);
  control.afterCycle();
  await control.settled();
  expect(turn).toHaveBeenCalledTimes(2);
});

it("does no work beside a turn that does not end in time, and works once it has ended", async () => {
  const { control, turn } = turns([]);
  let release!: () => void;
  turn.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => (release = resolve));
    return { status: "reconciled", state: null };
  });
  void control.run();
  await vi.waitFor(() => expect(turn).toHaveBeenCalledTimes(1));
  const work = vi.fn(async () => "worked");
  expect(await control.whileCycleWorks(work, async () => false)).toBeNull();
  expect(work).not.toHaveBeenCalled();
  void control.run({ force: true });
  release();
  await control.settled();
  expect(turn).toHaveBeenCalledTimes(2);
  expect(await control.whileCycleWorks(work, async () => false)).toBe("worked");
});

it("takes turns again after a cycle whose work failed", async () => {
  const { control, turn } = turns([]);
  const failure = new Error("the cycle failed");
  await expect(
    control.whileCycleWorks(async () => {
      throw failure;
    }, inTime),
  ).rejects.toBe(failure);
  await control.run();
  expect(turn).toHaveBeenCalledTimes(1);
});

it("backs off from the retry bound for another process's lock (ADR-0602)", async () => {
  const busy = { status: "busy" as const, state: { nextReconcileAt: past } };
  const { control, due } = turns([busy, busy]);
  const now = Date.now();
  await control.run();
  await control.run();
  expect(due[0]! - now).toBeGreaterThanOrEqual(15 * 60_000);
  expect(due[1]! - now).toBeGreaterThanOrEqual(30 * 60_000);
});

it("reads a turn's due time, falling back to the retry bound only for an unreadable one", () => {
  const now = 1_000_000;
  expect(continuityTurnDueAt({ nextReconcileAt: null }, now)).toBeNull();
  expect(continuityTurnDueAt({ nextReconcileAt: "not a time" }, now)).toBe(now + 15 * 60_000);
  expect(continuityTurnDueAt({ nextReconcileAt: new Date(now + 5_000).toISOString() }, now)).toBe(
    now + 5_000,
  );
});
