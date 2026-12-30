import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { expect, it, onTestFinished } from "vitest";

import { CYCLE_STEPS, type CycleStepName, ownerTurnStep, STEP } from "../src/cycle-step-order.js";
import { beginMaintenanceTurn } from "../src/maintenance-schedule.js";
import { runTurnSteps, type TurnStepEnd } from "../src/turn-steps.js";

// Another repository always waits: after 10 minutes a turn begins no further step, and after 20 it
// cuts the one that runs (ADR-0982). The clock is the test's; the schedule and the runner are real.
const MINUTE = 60_000;
const SHARE = 10 * MINUTE;
const BOUND = 20 * MINUTE;
const SHORT = MINUTE / 20;

/** The turns in which each step ended its work, when the steps take these minutes. */
async function endedIn(turns: number, minutes: Partial<Record<CycleStepName, number>>) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-turn-steps-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const ended = new Map<CycleStepName, number[]>(CYCLE_STEPS.map(({ name }) => [name, []]));
  let clock = Date.UTC(2026, 11, 30);
  for (let at = 0; at < turns; at += 1) {
    const began = clock;
    await runTurnSteps<never>({
      turn: await beginMaintenanceTurn(root, CYCLE_STEPS, () => new Date(clock)),
      underLock: (work) => work(),
      mayNotBegin: async (begunOne) => clock - began >= (begunOne ? SHARE : BOUND),
      steps: CYCLE_STEPS.map(({ name }) => ({
        name,
        locked: true,
        run: async (): Promise<TurnStepEnd<never>> => {
          const needed = (minutes[name] ?? 0) * MINUTE || SHORT;
          clock = Math.min(clock + needed, began + BOUND);
          if (clock - began >= BOUND) return { status: "gave_way" };
          ended.get(name)!.push(at);
          return { status: "ended", ran: true };
        },
      })),
    });
    clock += MINUTE;
  }
  return ended;
}

const longestGap = (at: readonly number[], turns: number) => {
  const ends = [-1, ...at, turns];
  return Math.max(...ends.slice(1).map((turn, index) => turn - ends[index]!));
};

const TURNS = 60;

it.each([STEP.freshness, STEP.convergence])(
  "lets %s end in every second turn when it fits in a turn but not after the skills",
  async (long) => {
    const ended = await endedIn(TURNS, { [STEP.terminalSkills]: 8, [long]: 15 });
    expect(longestGap(ended.get(long)!, TURNS)).toBe(2);
  },
);

it("lets every other step end though one needs more than a whole turn", async () => {
  const ended = await endedIn(TURNS, { [STEP.convergence]: 25, [STEP.terminalSkills]: 8 });
  expect(ended.get(STEP.convergence)).toEqual([]);
  for (const [name, at] of ended)
    if (name !== STEP.convergence)
      expect(longestGap(at, TURNS), `${name}: ${at.join()}`).toBeLessThanOrEqual(4);
});

it("lets several long steps end within a bound of turns", async () => {
  const minutes = {
    [STEP.terminalSkills]: 5,
    [ownerTurnStep("instruction_capture")]: 9,
    [STEP.convergence]: 16,
    [STEP.freshnessPreparation]: 14,
    [STEP.freshness]: 15,
  };
  const ended = await endedIn(TURNS, minutes);
  for (const [name, at] of ended)
    expect(longestGap(at, TURNS), `${name}: ${at.join()}`).toBeLessThanOrEqual(6);
});
