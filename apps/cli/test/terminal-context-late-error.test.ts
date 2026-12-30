import { afterEach, expect, it, vi } from "vitest";

import type { TerminalContextRequest } from "../src/terminal-context-request.js";
import { terminalContextLateErrorLine } from "../src/terminal-context-late-error.js";

// The stand-in hook says one thing before its answer and one after it, as failed records do.
const hook = vi.hoisted(() => ({
  answersEarly: true,
  sawWaiting: undefined as boolean | undefined,
}));
vi.mock("../src/terminal-hook-command.js", () => ({
  runTerminalHookCommand: vi.fn(
    async (
      _args: string[],
      io: {
        stderr: (message: string) => void;
        stdout: (message: string) => void;
        answer?: (stdout: string) => void;
        awaited?: () => boolean;
      },
    ) => {
      hook.sawWaiting = io.awaited?.();
      io.stderr("before\n");
      if (hook.answersEarly) io.answer?.("{}\n");
      else io.stdout("{}\n");
      await new Promise((done) => setTimeout(done, 5));
      io.stderr("after\n");
      return 0;
    },
  ),
}));

const { runServedTerminalHook } = await import("../src/terminal-context-served-hook.js");
afterEach(() => void (hook.answersEarly = true));

const request = (relay: boolean): TerminalContextRequest => ({
  version: 1,
  kind: "prompt",
  runtime: `sha256:${"a".repeat(64)}`,
  cwd: "/repo",
  args: ["--provider", "claude", "--contract", "2"],
  environment: {} as never,
  elapsed: 1,
  input: '{"hook_event_name":"UserPromptSubmit"}',
  ...(relay ? { relay: true } : {}),
});

it.each([true, false])(
  "logs what a hook says after its answer went out, with a relaying client or not: %s",
  async (relay) => {
    const late = vi.fn();
    const answer = await runServedTerminalHook(request(relay), () => true, late);
    expect(answer).toMatchObject({ stdout: "{}\n", stderr: "before\n", pending: true });
    expect(await answer.drain!()).toBe(true);
    expect(answer.stderr).toBe("before\n");
    expect(late.mock.calls).toEqual([["prompt", "after\n"]]);
  },
);

it.each([true, false])("tells the hook whether its client still waits: %s", async (waits) => {
  const answer = await runServedTerminalHook(request(true), () => waits, vi.fn());
  await answer.drain!();
  expect(hook.sawWaiting).toBe(waits);
});

it("answers with all a hook says when it ends with its answer", async () => {
  hook.answersEarly = false;
  const late = vi.fn();
  const answer = await runServedTerminalHook(request(true), () => true, late);
  expect(answer).toMatchObject({ stdout: "{}\n", stderr: "before\nafter\n" });
  await answer.drain!();
  expect(late).not.toHaveBeenCalled();
});

const session = "0f8fad5b-d9cb-469f-a165-70867728950e";
it.each([
  [
    "mark_not_recorded (unlinked_documents, EISDIR): Lervo could not write /a/b.",
    "mark_not_recorded",
    ["unlinked_documents", "EISDIR"],
  ],
  ["mark_not_recorded: Lervo could not write /a/b (EISDIR): no.", "mark_not_recorded", []],
  // What is not all names is left out as unknown, and the code before it still says what failed.
  ["mark_not_recorded (learned, ERR-X): no.", "mark_not_recorded", null],
  ["mark_not_recorded (learned, a.lock): no.", "mark_not_recorded", null],
  ["mark_not_recorded (it's /a/b): no.", "mark_not_recorded", null],
  [`mark_not_recorded (${session}): no.`, "mark_not_recorded", null],
  ["Lervo could not write /a/b.", null, []],
  ["prompt: mark_not_recorded: words", null, []],
])("keeps only the names a message starts with: %s", (message, code, causes) => {
  const at = new Date("2026-12-29T00:00:00.000Z");
  expect(terminalContextLateErrorLine("prompt", message, at)).toEqual({
    at: at.toISOString(),
    contextServerLateError: { kind: "prompt", code, causes },
  });
});
