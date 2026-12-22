import { expect, it, vi } from "vitest";

// The stand-in hook reads its stage observation's delivery before and after it answers early. Given
// `pending`, it answers with that promise, as a Stop waiting for its turn judgment does, and keeps
// running until `release` is called.
const seen = vi.hoisted(() => ({
  before: undefined as unknown,
  after: undefined as unknown,
  pending: null as Promise<string> | null,
  release: null as (() => void) | null,
}));
vi.mock("../src/terminal-hook-command.js", () => ({
  runTerminalHookCommand: vi.fn(
    async (
      _args: string[],
      io: { answer?: (stdout: string | Promise<string>) => void },
      services: {
        createTerminalStageObservation: (digest: string) => { delivery?: () => unknown };
      },
    ) => {
      const port = services.createTerminalStageObservation(`sha256:${"a".repeat(64)}`);
      seen.before = port.delivery?.();
      const pending = seen.pending;
      if (pending === null) {
        io.answer?.("{}\n");
        seen.after = port.delivery?.();
        return 0;
      }
      io.answer?.(pending);
      await pending;
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      seen.after = port.delivery?.();
      await new Promise<void>((resolve) => (seen.release = resolve));
      seen.release = null;
      return 0;
    },
  ),
}));

const { runServedTerminalHook } = await import("../src/terminal-context-served-hook.js");

const request = {
  version: 1 as const,
  kind: "prompt" as const,
  runtime: `sha256:${"a".repeat(64)}`,
  cwd: "/tmp",
  args: ["--provider", "claude", "--contract", "2"],
  environment: {} as never,
  elapsed: 40,
  input: '{"hook_event_name":"UserPromptSubmit"}',
};

it("names the served answer's time from the client's start once it answered (schema 13)", async () => {
  seen.pending = null;
  const answer = await runServedTerminalHook(request);
  expect(await answer.drain?.()).toBe(true);
  expect(seen.before).toEqual({ channel: "context_server" });
  // Read right after the answer: a ready answer is timed as it goes out.
  const after = seen.after as { channel: string; answerMilliseconds: number };
  expect(after.channel).toBe("context_server");
  // The client's 40 ms before the request count; the server's own part is small.
  expect(after.answerMilliseconds).toBeGreaterThanOrEqual(40);
  expect(after.answerMilliseconds).toBeLessThan(5000);
});

it("answers early once a handed answer's judgment is in while the hook still runs (ADR-0799)", async () => {
  seen.pending = Promise.resolve('{"decision":"block"}\n');
  seen.after = undefined;
  const answer = await Promise.race([
    runServedTerminalHook(request),
    new Promise<never>((_resolve, reject) =>
      setTimeout(() => reject(new Error("the answer waited for the hook to end")), 1_000),
    ),
  ]);
  // The hook has not returned: the answer went out once the judgment was in.
  expect(answer.stdout).toBe('{"decision":"block"}\n');
  expect(answer.pending).toBe(true);
  await vi.waitFor(() => expect(seen.release).not.toBeNull());
  const after = seen.after as { channel: string; answerMilliseconds: number };
  expect(after.channel).toBe("context_server");
  expect(after.answerMilliseconds).toBeGreaterThanOrEqual(40);
  seen.release?.();
  expect(await answer.drain?.()).toBe(true);
});
