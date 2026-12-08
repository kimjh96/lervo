import { watchOpenProcessCostScopes, withProcessCostScope } from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import { terminalContextExitLine } from "../src/terminal-context-exit-line.js";
import { watchEventLoopStalls } from "../src/terminal-event-loop-stalls.js";
import { budgetTerminalStages, withinTerminalDeadline } from "../src/terminal-hook-budget.js";
import { TerminalStageObservation } from "../src/terminal-stage-observation.js";

const closes: (() => void)[] = [];
afterEach(() => {
  for (const close of closes.splice(0)) close();
  vi.useRealTimers();
});

it("names the step a delivery its deadline gave up on still waits in (pli_c65a9dd1)", async () => {
  closes.push(watchOpenProcessCostScopes());
  let end!: () => void;
  const stuck = new Promise<void>((resolve) => (end = resolve));
  const abandoned = withinTerminalDeadline(performance.now() + 10, "knowledge_delivery", () =>
    withProcessCostScope("rules", () => stuck),
  );
  await expect(abandoned).rejects.toThrow("hook_deadline_exceeded");
  const line = terminalContextExitLine(
    1,
    "run_limit",
    "tool",
    ["knowledge_delivery"],
    new Date("2026-12-08T07:00:00.000Z"),
  );
  expect(line).toMatchObject({
    at: "2026-12-08T07:00:00.000Z",
    contextServerExit: {
      lane: 1,
      reason: "run_limit",
      kind: "tool",
      running: ["knowledge_delivery"],
      open: [
        { scope: "knowledge_delivery", count: 1 },
        { scope: "knowledge_delivery/rules", count: 1 },
      ],
      openOmitted: 0,
    },
  });
  // Code names and counts only: the line carries no path, session, or prompt.
  for (const scope of line.contextServerExit.open)
    expect(Object.keys(scope).sort()).toEqual(["ageMilliseconds", "count", "scope"]);
  end();
  await stuck;
  await new Promise((settled) => setImmediate(settled));
  expect(terminalContextExitLine(1, "run_limit", "tool", []).contextServerExit.open).toEqual([]);
});

it("keeps a stage named while its operation runs past the abort a sibling's failure sent", async () => {
  closes.push(watchOpenProcessCostScopes());
  const timing = budgetTerminalStages(new TerminalStageObservation(`sha256:${"f".repeat(64)}`));
  let end!: () => void;
  const stuck = new Promise<void>((resolve) => (end = resolve));
  const searching = timing.measure("search", () =>
    withinTerminalDeadline(performance.now() + 60_000, "knowledge_delivery", () =>
      withProcessCostScope("rules", () => stuck),
    ),
  );
  const failed = timing.measure("corpus_preparation", async () => {
    throw new Error("private scan detail");
  });
  await Promise.allSettled([searching, failed]);
  await expect(searching).rejects.toThrow("knowledge_inspection_failed");
  // The abort settled the stage's wrapper; its operation still waits, and so does its scope.
  const scopes = terminalContextExitLine(1, "run_limit", "tool", []).contextServerExit.open;
  expect(scopes.map((scope) => scope.scope).sort()).toEqual([
    "search",
    "search/knowledge_delivery",
    "search/knowledge_delivery/rules",
  ]);
  end();
  await stuck;
  await new Promise((settled) => setImmediate(settled));
  expect(terminalContextExitLine(1, "run_limit", "tool", []).contextServerExit.open).toEqual([]);
});

it("names the stalls that held the process, the one its exit ends included (pli_c65a9dd1)", () => {
  // A hook whose only open scope was an await overran beside a synchronous read that had ended
  // before the exit; its line showed no sign of the 19 s it was held.
  vi.useFakeTimers();
  let clock = 0;
  closes.push(watchEventLoopStalls(() => clock));
  const stalls = () => terminalContextExitLine(2, "run_limit", "tool", []).contextServerExit.stalls;
  // Ordinary lateness is no stall.
  clock = 250 + 400;
  vi.advanceTimersByTime(250);
  expect(stalls()).toEqual([]);
  // The look due at 900 came 19 s late, then the loop ran freely for two seconds.
  clock = 900 + 19_000;
  vi.advanceTimersByTime(250);
  for (let tick = 0; tick < 8; tick++) {
    clock += 250;
    vi.advanceTimersByTime(250);
  }
  vi.spyOn(performance, "now").mockReturnValue(clock);
  expect(stalls()).toEqual([{ milliseconds: 19_000, endedMillisecondsAgo: 2_000 }]);
  // An exit in a timer the stall held runs before the watch looks: the stall still counts.
  vi.spyOn(performance, "now").mockReturnValue(clock + 250 + 4_000);
  expect(stalls()).toEqual([
    { milliseconds: 19_000, endedMillisecondsAgo: 6_250 },
    { milliseconds: 4_000, endedMillisecondsAgo: 0 },
  ]);
});
