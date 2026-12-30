import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import type { ConvergenceContinuity } from "../src/convergence-continuity.js";
import { TURN_IN_FLIGHT_MILLISECONDS } from "../src/cycle-turn-wait.js";
import type { AutonomousKnowledgeWorkerInput } from "../src/loop-options.js";
import { residentActivity } from "../src/resident-activity.js";
import { residentContinuityTurns } from "../src/resident-continuity-turns.js";
import { residentFullCycle } from "../src/resident-full-cycle.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";

vi.mock("../src/worker.js", () => ({ runAutonomousKnowledgeWorker: vi.fn() }));

const directories: string[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});
async function directory(name: string): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), `lervo-full-cycle-${name}-`));
  directories.push(path);
  return path;
}

/** One repository's continuity turns and full cycles, under the host's real admission. */
function resident(root: string, admissionDirectory: string, turn: () => Promise<unknown>) {
  const signal = new AbortController().signal;
  const turns = residentContinuityTurns({
    continuity: { turn } as unknown as ConvergenceContinuity,
    signal,
    held: async () => false,
    onDue: () => undefined,
    onFailure: () => undefined,
  });
  const cycle = residentFullCycle(
    {
      storage: { paths: { repositoryRoot: root } },
      admissionDirectory,
    } as unknown as AutonomousKnowledgeWorkerInput,
    {
      signal,
      activity: residentActivity(),
      health: { report: () => undefined, state: () => "running" },
      verdict: () => null,
    },
  );
  let wait: "none" | "waits" | "over" = "none";
  const step = { moved: () => undefined, waiting: vi.fn(), end: () => undefined };
  return {
    turns,
    cycle: () =>
      cycle.run(step, (work, ends) =>
        turns.whileCycleWorks(work, (turn) => {
          const ended = ends(turn);
          wait = "waits";
          void ended.then(() => (wait = "over"));
          return ended;
        }),
      ),
    /** The cycle's wait for the turn in flight; its bound counts from "waits" on. */
    turnWait: () => wait,
    waits: () => step.waiting.mock.calls.length > 0,
  };
}

/** One turn of real time, in which the admission can read its files. */
const realTurn = () => new Promise((resolve) => setImmediate(resolve));

/** Waits for the admission's files in real time; no timer moves meanwhile. */
async function until(reached: () => boolean): Promise<void> {
  while (!reached()) await realTurn();
}

/**
 * Lets time pass until `work` settles, then answers as it did. The admission sets its timers only
 * after files it reads in real time, so no fixed number of steps is sure to reach them.
 */
async function passUntilSettled<T>(work: Promise<T>): Promise<T> {
  let settled = false;
  const end = () => (settled = true);
  void work.then(end, end);
  while (!settled) {
    await vi.advanceTimersByTimeAsync(1_000);
    await realTurn();
  }
  return work;
}

it("gives the host's slot to another repository when its own turn does not end", async () => {
  const [slot, first, second] = [
    await directory("slot"),
    await directory("first"),
    await directory("second"),
  ];
  const worked: string[] = [];
  vi.mocked(runAutonomousKnowledgeWorker).mockImplementation(async (input) => {
    worked.push(input.storage.paths.repositoryRoot);
    return { status: "busy", reason: "knowledge_materialization_busy" };
  });
  let endTurn!: () => void;
  const reconciled = { status: "reconciled", state: null };
  const hung = resident(
    first,
    slot,
    () => new Promise((resolve) => (endTurn = () => resolve(reconciled))),
  );
  const other = resident(second, slot, async () => reconciled);
  void hung.turns.run();
  await vi.waitFor(() => expect(endTurn).toBeDefined());

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const heldOff = hung.cycle();
  await until(() => hung.turnWait() === "waits");
  const waiting = other.cycle();
  await until(other.waits);
  await vi.advanceTimersByTimeAsync(TURN_IN_FLIGHT_MILLISECONDS - 1);
  expect(hung.turnWait()).toBe("waits");
  expect(worked).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  await until(() => hung.turnWait() === "over");

  await expect(passUntilSettled(heldOff)).resolves.toEqual({
    status: "busy",
    reason: "knowledge_worker_lock_held",
    heldBy: { pid: process.pid, work: "continuity" },
  });
  await passUntilSettled(waiting);
  expect(worked).toEqual([second]);
  vi.useRealTimers();

  endTurn();
  await hung.turns.settled();
  await hung.cycle();
  expect(worked).toEqual([second, first]);
}, 30_000);
