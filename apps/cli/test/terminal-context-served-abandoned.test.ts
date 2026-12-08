import { expect, it, vi } from "vitest";

import { withinTerminalDeadline } from "../src/terminal-hook-budget.js";

// The stand-in hook answers early, as a prompt does (ADR-0636), and then does what `mode` says.
let mode:
  "finish" | "abandon_briefly" | "abandon_through_stall" | "abandon_forever" | "records_forever" =
  "finish";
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
        : mode === "abandon_through_stall"
          ? new Promise<void>((done) => setTimeout(done, STALLED_WORK_MILLISECONDS))
          : new Promise<void>(() => undefined);
    await withinTerminalDeadline(performance.now() + 10, "knowledge_delivery", () => work).catch(
      () => undefined,
    );
    return 0;
  }),
}));

const { runServedTerminalHook } = await import("../src/terminal-context-served-hook.js");
const { TERMINAL_CONTEXT_RUN_LIMIT_MS, TERMINAL_STOP_RUN_LIMIT_MS } =
  await import("../src/terminal-hook-budget.js");

/**
 * Work that ends six seconds after its deadline, as a delivery and a Stop's freshness check did on
 * 2026-12-06 while every hook on the Mac ran slow for several seconds (pli_c669ef77).
 */
const STALLED_WORK_MILLISECONDS = 6_000;

/** The drain's result once fake time reaches `milliseconds`, or undefined while it still waits. */
async function drainedAfter(drain: Promise<boolean>, milliseconds: number) {
  let drained: boolean | undefined;
  void drain.then((value) => (drained = value));
  await vi.advanceTimersByTimeAsync(milliseconds);
  return drained;
}

const request = (elapsed: number, kind: "prompt" | "stop" = "prompt") => ({
  version: 1 as const,
  kind,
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

it("waits through a host stall for work a deadline abandoned, and serves on", async () => {
  // A fixed two-second drain replaced the process whenever the host stalled: the abandoned work
  // ended seconds later, and a cold process took the next hooks while the stall went on.
  vi.useFakeTimers();
  try {
    mode = "abandon_through_stall";
    const answering = runServedTerminalHook(request(5));
    await vi.advanceTimersByTimeAsync(20);
    const answer = await answering;
    expect(await drainedAfter(answer.drain!(), STALLED_WORK_MILLISECONDS)).toBe(true);
    expect(answer.running?.()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it("exits when work a deadline abandoned still runs at the run limit, naming it", async () => {
  vi.useFakeTimers();
  try {
    mode = "abandon_forever";
    const answering = runServedTerminalHook(request(5));
    await vi.advanceTimersByTimeAsync(20);
    const answer = await answering;
    const drain = answer.drain!();
    expect(await drainedAfter(drain, TERMINAL_CONTEXT_RUN_LIMIT_MS - 1_000)).toBeUndefined();
    expect(await drainedAfter(drain, 1_000)).toBe(false);
    // The exit line names the work, so each replacement can be traced to what was still running.
    expect(answer.running?.()).toEqual(["knowledge_delivery"]);
  } finally {
    vi.useRealTimers();
  }
});

it("drains a Stop's abandoned work up to the Stop's own run limit (ADR-0784)", async () => {
  // The watchdog counts from the commit, the drain from the answer: a Stop that answered at once
  // and drained to the prompt's limit would end before its watchdog, and so before its judgment.
  vi.useFakeTimers();
  try {
    mode = "abandon_forever";
    const answering = runServedTerminalHook(request(5, "stop"));
    await vi.advanceTimersByTimeAsync(20);
    const answer = await answering;
    const drain = answer.drain!();
    expect(await drainedAfter(drain, TERMINAL_STOP_RUN_LIMIT_MS - 1_000)).toBeUndefined();
    expect(await drainedAfter(drain, 1_000)).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("names the hook itself while its records still run after an early answer", async () => {
  // A prompt or Stop whose records stalled outside any tracked stage reached its run limit with an
  // empty list; four of the eight run-limit exits on 0.84.0 were prompts or Stops.
  mode = "records_forever";
  const answer = await runServedTerminalHook(request(5));
  void answer.drain?.();
  expect(answer.running?.()).toEqual(["hook"]);
});
