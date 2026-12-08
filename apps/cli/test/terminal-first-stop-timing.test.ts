// ADR-0772 decision 5 at the call site: a `Stop` whose hook budget is spent by the time it
// decides still answers with its block reason, because the decision's stage is only timed.
import { expect, it, vi } from "vitest";

import { answerFirstStop } from "../src/terminal-first-stop.js";
import { TerminalHookFailure, type BudgetedTerminalStages } from "../src/terminal-hook-budget.js";

vi.mock("../src/terminal-stop-decision.js", async (original) => ({
  ...(await original<typeof import("../src/terminal-stop-decision.js")>()),
  reconcileStop: async () => null,
  stopBlockReason: async () => "Lervo holds this turn: a document is stale.",
  answerStopWithoutContext: async (
    _timing: unknown,
    io: { stdout(message: string): void },
    block: Promise<string | null>,
  ) => {
    io.stdout(`${await block}`);
    return 0;
  },
}));
vi.mock("../src/terminal-turn-observation.js", () => ({
  preparedTerminalTurnExpectation: async () => null,
}));

it("keeps a Stop's block reason when the hook's deadline passed before the decision", async () => {
  const measured: string[] = [];
  const timing = {
    deadlineMs: 0,
    // Every bounded stage from here on is past its deadline, as on a late hook.
    measure: async (stage: string, operation: () => Promise<unknown>) => {
      measured.push(stage);
      if (stage === "stop_decision") throw new TerminalHookFailure("hook_deadline_exceeded");
      return operation();
    },
    observe: (_stage: string, operation: () => Promise<unknown>) => operation(),
  } as unknown as BudgetedTerminalStages;
  const out: string[] = [];
  const code = await answerFirstStop({
    io: { cwd: "/repository", stdout: (message) => out.push(message), stderr: () => undefined },
    services: { createTerminalStageObservation: () => timing },
    timing,
    input: { event: "Stop", providerSessionId: "late-session" } as never,
    provider: "claude",
    contractId: "lervo_terminal_hooks_v2",
    root: "/repository",
    executionRoot: "/repository",
    coordinates: { runId: "run_late_stop_1", sessionId: "ses_late_stop_1" } as never,
    occurredAt: "2026-12-08T00:00:00.000Z",
    startedAt: performance.now(),
    stageContext: { observationId: "tobs_latestop00001" },
    served: { answered: false },
  });
  expect(code).toBe(0);
  expect(measured).toEqual(["stop_reconciliation", "turn_expectation"]);
  expect(out.join("")).toContain("Lervo holds this turn: a document is stale.");
});
