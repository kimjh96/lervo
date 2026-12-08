// ADR-0772 decision 5 at the hook's own call site: a `Stop` that reaches its session checkpoint
// after the bounded stages' deadline still takes the checkpoint and answers, because the
// checkpoint's stage is only timed.
import { afterEach, expect, it, vi } from "vitest";

import { runTerminalHookCommand } from "../src/terminal-hook-command.js";
import { TERMINAL_HOOK_BUDGET_MS } from "../src/terminal-hook-budget.js";
import { createTerminalStageObservation } from "../src/terminal-stage-observation.js";

const checkpoints = vi.hoisted(() => [] as string[]);
vi.mock("../src/terminal-checkpoint-hook.js", () => ({
  takeSessionCheckpoint: async (_io: unknown, _provider: unknown, _input: unknown, at: string) => {
    checkpoints.push(at);
  },
}));
vi.mock("../src/terminal-stop-decision.js", async (original) => ({
  ...(await original<typeof import("../src/terminal-stop-decision.js")>()),
  answerReenteredStop: async (
    _input: unknown,
    _provider: unknown,
    io: { stdout(s: string): void },
  ) => {
    io.stdout("reentered Stop answered\n");
    return 0;
  },
}));
vi.mock("../src/terminal-rejected-ingress.js", () => ({
  recordRejectedIngress: async () => undefined,
}));

afterEach(() => {
  vi.restoreAllMocks();
  checkpoints.length = 0;
});

it("takes a Stop's session checkpoint and answers when the bounded stages' deadline has passed", async () => {
  const startedAt = 1_000;
  let clock = startedAt;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  const out: string[] = [];
  const code = await runTerminalHookCommand(
    ["--provider", "claude", "--contract", "2"],
    {
      cwd: "/repository",
      stdout: (message) => out.push(message),
      stderr: () => undefined,
      // Reading the input spends the whole budget of the bounded stages.
      stdin: async () => {
        clock = startedAt + TERMINAL_HOOK_BUDGET_MS - 1;
        return JSON.stringify({
          hook_event_name: "Stop",
          session_id: "late-checkpoint-session",
          stop_hook_active: true,
        });
      },
    },
    { createTerminalStageObservation },
    startedAt,
  );
  expect(code).toBe(0);
  expect(checkpoints).toEqual(["stop"]);
  expect(out.join("")).toBe("reentered Stop answered\n");
});
