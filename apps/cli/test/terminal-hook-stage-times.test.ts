import { expect, it } from "vitest";

import { hookStageLines, hookStageTimes } from "../src/terminal-hook-stage-report.js";
import {
  addHookStageCounts,
  countHookStages,
  isHookStageCounts,
  isTerminalHookStages,
  terminalHookStages,
  type HookStageTally,
  type TerminalHookStages,
} from "../src/terminal-hook-stage-times.js";

const run = (
  runMicroseconds: number,
  steps: TerminalHookStages["steps"] = {},
  handler = "knowledge",
): TerminalHookStages => ({
  handler,
  runMicroseconds,
  cpuMicroseconds: 7,
  namedMicroseconds: 0,
  steps,
});

const cost = (scopes: Record<string, [number, number, number]>, scopedMicroseconds = 0) => ({
  wallMicroseconds: 1_000,
  cpuMicroseconds: 900,
  scopedMicroseconds,
  scopes: Object.fromEntries(
    Object.entries(scopes).map(([name, [calls, wallMicroseconds, cpuMicroseconds]]) => [
      name,
      { calls, wallMicroseconds, cpuMicroseconds },
    ]),
  ),
});

it("names the handler a tool hook's arguments ask for, and none when they ask for none", () => {
  const handler = (...args: string[]) => terminalHookStages(args, cost({})).handler;
  expect(handler("--provider", "claude", "--claim")).toBe("claim");
  expect(handler("--knowledge", "--provider", "codex")).toBe("knowledge");
  expect(handler("--every-reply")).toBe("every-reply");
  expect(handler("--observe")).toBe("observe");
  expect(handler("--provider", "claude")).toBe("none");
});

it("keeps each step's calls, wall, and CPU, and never more named time than the run", () => {
  expect(
    terminalHookStages(["--claim"], cost({ "write_intent/git": [2, 300, 200] }, 1_001)),
  ).toEqual({
    handler: "claim",
    runMicroseconds: 1_000,
    cpuMicroseconds: 900,
    namedMicroseconds: 1_000,
    steps: { "write_intent/git": [2, 300, 200] },
  });
});

it("holds a run at most a band's bound in that band, and a longer one above the last", () => {
  const tally: HookStageTally = {};
  for (const time of [0, 100_000, 100_001, 200_000, 200_001]) countHookStages(tally, run(time));
  countHookStages(tally, run(5, {}, "claim"));
  const answers = (handler: string) =>
    Object.fromEntries(Object.entries(tally[handler]!).map(([band, sums]) => [band, sums.answers]));
  expect(answers("knowledge")).toEqual({ "0-100": 2, "100-200": 2, "200+": 1 });
  expect(answers("claim")).toEqual({ "0-100": 1 });
});

it("counts the steps past the bound together, losing none of their time", () => {
  const tally: HookStageTally = {};
  for (let index = 0; index < 70; index++)
    countHookStages(tally, run(1, { [`step_${index}`]: [1, 10, 2] }));
  const { steps } = tally.knowledge!["0-100"]!;
  expect(Object.keys(steps)).toHaveLength(65);
  expect(steps.other).toEqual([6, 60, 12]);
  expect(isHookStageCounts(tally)).toBe(true);
  // A second server's sums join these without a new name past the bound.
  addHookStageCounts(tally, { knowledge: { "0-100": { ...tally.knowledge!["0-100"]! } } });
  expect(tally.knowledge!["0-100"]).toMatchObject({
    answers: 140,
    steps: { other: [12, 120, 24] },
  });
});

it("reads no stages that are not a known handler's sums", () => {
  const valid = run(10, { rules: [1, 4, 3] });
  expect(isTerminalHookStages(valid)).toBe(true);
  for (const value of [
    null,
    [],
    { ...valid, handler: "private" },
    { ...valid, runMicroseconds: -1 },
    { ...valid, cpuMicroseconds: 1.5 },
    { ...valid, namedMicroseconds: 11 },
    { ...valid, steps: [] },
    { ...valid, steps: { rules: [1, 4] } },
    { ...valid, steps: { rules: [1, 4, "3"] } },
    { ...valid, steps: { "/tmp/path": [1, 4, 3] } },
    {
      ...valid,
      steps: Object.fromEntries(Array.from({ length: 66 }, (_, i) => [`s${i}`, [1, 1, 1]])),
    },
  ])
    expect(isTerminalHookStages(value)).toBe(false);
  const sums = { ...valid, answers: 1 };
  expect(isHookStageCounts({ claim: { "200+": sums } })).toBe(true);
  for (const value of [
    { private: { "200+": sums } },
    { claim: { "0-50": sums } },
    { claim: { "200+": { ...sums, answers: 0 } } },
    { claim: { "200+": valid } },
    { claim: 3 },
  ])
    expect(isHookStageCounts(value)).toBe(false);
});

it("reports the mean per answer of each step, longest first, and the time in no named step", () => {
  const steps = Object.fromEntries(
    Array.from({ length: 10 }, (_, index) => [`step_${index}`, [1, index * 2_000, 0] as const]),
  );
  const times = hookStageTimes({
    knowledge: {
      "200+": {
        answers: 2,
        runMicroseconds: 500_000,
        cpuMicroseconds: 60_000,
        namedMicroseconds: 420_000,
        steps,
      },
      "0-100": {
        answers: 3,
        runMicroseconds: 90_000,
        cpuMicroseconds: 3_000,
        namedMicroseconds: 90_000,
        steps: {},
      },
    },
  })!;
  expect(times.timed).toBe(5);
  expect(times.bands.map(({ run: band }) => band)).toEqual(["0-100", "200+"]);
  expect(times.bands[1]).toMatchObject({ meanRunMs: 250, meanCpuMs: 30, meanUnnamedMs: 40 });
  expect(times.bands[1]!.steps[0]).toEqual({ step: "step_9", calls: 1, meanMs: 9, meanCpuMs: 0 });
  const lines = hookStageLines(times);
  expect(lines[1]).toBe(
    "      knowledge, run 0-100 ms: 3 answered; mean run 30 ms, process CPU 1, in no named step 0",
  );
  expect(lines[2]).toMatch(/; step_9 9, .*step_2 2, 2 more steps in --json$/u);
  expect(hookStageTimes({})).toBeNull();
});
