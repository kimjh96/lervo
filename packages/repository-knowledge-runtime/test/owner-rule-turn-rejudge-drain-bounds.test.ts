// The bounds of one resident cycle's turn judgment (ADR-0773), each against the results of its
// runs as the drain reads them: the runs themselves are tested in the cycle and drain tests.
import { afterEach, expect, it, vi } from "vitest";

import type { InstructionCaptureContext } from "../src/instruction-capture-assessment.js";
import {
  runOwnerRuleTurnRejudgeCycle,
  type OwnerRuleTurnRejudgeResult,
} from "../src/owner-rule-turn-rejudge-cycle.js";
import { drainOwnerRuleTurnRejudges } from "../src/owner-rule-turn-rejudge-drain.js";

vi.mock("../src/owner-rule-turn-rejudge-cycle.js", () => ({
  runOwnerRuleTurnRejudgeCycle: vi.fn(),
}));
const run = vi.mocked(runOwnerRuleTurnRejudgeCycle);
afterEach(() => run.mockReset());

const start = new Date("2026-12-06T12:00:00.000Z");
function cycle() {
  const controller = new AbortController();
  const context = {
    storage: {} as InstructionCaptureContext["storage"],
    provider: "claude",
    signal: controller.signal,
    liveWorkPending: async () => true,
    now: () => start,
  } satisfies InstructionCaptureContext;
  return { context, controller };
}

/** Runs that give these results in order, then the last one for every later run. */
function runs(...results: OwnerRuleTurnRejudgeResult[]) {
  run.mockImplementation(async () => (results.length > 1 ? results.shift()! : results[0]!));
}

const unsettled = { status: "deferred", turnKey: "t1" } as const;
const yielded = { ...unsettled, hold: "knowledge_foreground_yield" } as const;

it("runs one turn at most four times when it never settles", async () => {
  const { context } = cycle();
  runs(unsettled);
  const result = await drainOwnerRuleTurnRejudges(context, { wait: async () => {} });
  expect(run).toHaveBeenCalledTimes(4);
  expect(result).toEqual({ ...unsettled, judgedTurns: 0, heldBack: 0, unreadable: 0 });
});

it("asks later runs to leave a turn it could not read, and still stops at four runs (ADR-0852)", async () => {
  const { context } = cycle();
  runs({ status: "unreadable", turnKey: "t1", failed: true, code: "EACCES" });
  const result = await drainOwnerRuleTurnRejudges(context, { wait: async () => {} });
  expect(run).toHaveBeenCalledTimes(4);
  expect(run.mock.calls[1]![1]!.skip).toEqual(new Set(["t1"]));
  expect(result).toEqual({
    status: "unreadable",
    turnKey: "t1",
    failed: true,
    code: "EACCES",
    judgedTurns: 0,
    heldBack: 0,
    unreadable: 4,
  });
});

it("does not count a run the host held back among the turn's runs", async () => {
  const { context } = cycle();
  runs(unsettled, unsettled, unsettled, yielded, yielded, unsettled);
  const result = await drainOwnerRuleTurnRejudges(context, { wait: async () => {} });
  expect(run).toHaveBeenCalledTimes(6);
  expect(result).toEqual({ ...unsettled, judgedTurns: 0, heldBack: 2, unreadable: 0 });
});

it("runs no more once the cycle is aborted", async () => {
  const { context, controller } = cycle();
  run.mockImplementation(async () => {
    controller.abort();
    return { status: "judged", turnKey: "t1" };
  });
  const result = await drainOwnerRuleTurnRejudges(context, { wait: async () => {} });
  expect(run).toHaveBeenCalledTimes(1);
  expect(result).toEqual({
    status: "judged",
    turnKey: "t1",
    judgedTurns: 1,
    heldBack: 0,
    unreadable: 0,
  });
});

it("asks nothing more when the cycle is aborted while it waits for a held slot", async () => {
  const { context, controller } = cycle();
  runs(yielded, { status: "judged", turnKey: "t1" });
  const wait = vi.fn(async () => controller.abort());
  const result = await drainOwnerRuleTurnRejudges(context, { wait });
  expect(wait).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledTimes(1);
  expect(result).toEqual({ ...yielded, judgedTurns: 0, heldBack: 1, unreadable: 0 });
});
