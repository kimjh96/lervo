import { expect, it, vi } from "vitest";

import { withinTerminalDeadline } from "../src/terminal-hook-budget.js";

// The stand-in hook answers early, as a prompt does (ADR-0636), and then does what `mode` says.
let mode: "finish" | "abandon_briefly" | "abandon_forever" | "records_forever" = "finish";
vi.mock("../src/terminal-hook-command.js", () => ({
  runTerminalHookCommand: vi.fn(async (_args: string[], io: { answer?: (m: string) => void }) => {
    io.answer?.("{}\n");
    if (mode === "finish") return 0;
    // The hook's own records, after its early answer, never end.
    if (mode === "records_forever") await new Promise<void>(() => undefined);
    // A stage's deadline gives up on work that keeps running, as a slow store read does.
    const work =
      mode === "abandon_briefly"
        ? new Promise<void>((done) => setTimeout(done, 150))
        : new Promise<void>(() => undefined);
    await withinTerminalDeadline(performance.now() + 10, "knowledge_delivery", () => work).catch(
      () => undefined,
    );
    return 0;
  }),
}));

const { runServedTerminalHook } = await import("../src/terminal-context-served-hook.js");

const request = (elapsed: number) => ({
  version: 1 as const,
  kind: "prompt" as const,
  runtime: `sha256:${"a".repeat(64)}`,
  cwd: "/work",
  args: ["--provider", "claude", "--contract", "2"],
  environment: {} as never,
  elapsed,
  input: '{"hook_event_name":"UserPromptSubmit","prompt":"private"}',
});

it("keeps serving after a slow hook whose work all finished", async () => {
  // On 2026-12-04 most self-exits followed hooks that took more than 7.5 s and left nothing
  // running: the process exited for the time alone, and the cold one after it was slower still.
  mode = "finish";
  const answer = await runServedTerminalHook(request(9_000));
  expect(await answer.drain?.()).toBe(true);
});

it("waits for work a deadline abandoned, and serves on once it ended", async () => {
  mode = "abandon_briefly";
  const answer = await runServedTerminalHook(request(5));
  const started = performance.now();
  expect(await answer.drain?.()).toBe(true);
  // The abandoned read ran on after the hook returned, and the drain waited for it.
  expect(performance.now() - started).toBeGreaterThanOrEqual(50);
  expect(answer.running?.()).toEqual([]);
});

it("exits when work a deadline abandoned still runs after the drain wait, naming it", async () => {
  mode = "abandon_forever";
  const answer = await runServedTerminalHook(request(5));
  expect(await answer.drain?.()).toBe(false);
  // The exit line names the work, so each replacement can be traced to what was still running.
  expect(answer.running?.()).toEqual(["knowledge_delivery"]);
}, 10_000);

it("names the hook itself while its records still run after an early answer", async () => {
  // A prompt or Stop whose records stalled outside any tracked stage reached its run limit with an
  // empty list; four of the eight run-limit exits on 0.84.0 were prompts or Stops.
  mode = "records_forever";
  const answer = await runServedTerminalHook(request(5));
  void answer.drain?.();
  expect(answer.running?.()).toEqual(["hook"]);
});
