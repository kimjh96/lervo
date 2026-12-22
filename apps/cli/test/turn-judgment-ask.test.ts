// The boundary between a turn judgment and the provider runner: what each call answers with.
import { beforeEach, describe, expect, it, vi } from "vitest";

const runner = vi.hoisted(() => ({
  opened: 0,
  open: (): Record<string, unknown> => ({}),
}));
vi.mock("@lervo/repository-knowledge-compiler", async (original) => ({
  ...(await original<object>()),
  createNoCapabilityProviderJsonRunner: async () => {
    runner.opened += 1;
    return runner.open();
  },
}));

const { openTurnJudgmentAsk } = await import("../src/turn-judgment-ask.js");

const usage = { inputTokens: 120, cachedInputTokens: 100, outputTokens: 7 };
const call = { stage: "judge", systemPrompt: "judge", request: {} } as unknown as Parameters<
  Awaited<ReturnType<typeof openTurnJudgmentAsk>>["ask"]
>[0];
const ask = async (left: number) =>
  (await openTurnJudgmentAsk("claude", performance.now() + left)).ask(call);

describe("a turn judgment's provider call", () => {
  beforeEach(() => {
    runner.opened = 0;
  });

  it("answers with the usage the provider reported", async () => {
    runner.open = () => ({ resolveObserved: async () => ({ value: { kept: [0] }, usage }) });
    expect(await ask(60_000)).toEqual({ status: "answered", value: { kept: [0] }, usage });
  });

  it("answers with unknown usage from a runner that reports none", async () => {
    runner.open = () => ({ resolve: async () => ({ kept: [0] }) });
    expect(await ask(60_000)).toEqual({ status: "answered", value: { kept: [0] }, usage: null });
  });

  it("says that a call whose time was over never ran", async () => {
    expect(await ask(-1)).toEqual({ status: "failed", reason: "timeout", notCalled: true });
    expect(runner.opened).toBe(0);
  });

  it("does not say so of a call the provider failed", async () => {
    runner.open = () => ({
      resolveObserved: async () => {
        throw new Error("exit 1");
      },
    });
    expect(await ask(60_000)).toEqual({ status: "failed", reason: "call_failed" });
    expect(runner.opened).toBe(1);
  });
});
