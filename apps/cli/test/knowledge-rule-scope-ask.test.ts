// The boundary between a foreground scope derivation and the provider runner: what a call answers.
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_MODEL_SELECTION } from "@lervo/execution-contract";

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

const { askKnowledgeRuleScope } = await import("../src/knowledge-rule-scope-ask.js");

const value = { schemaVersion: 1, verdict: "agree" };
const source = { provider: "claude", models: ["claude-opus-5-6"], cliVersion: "2.1.0" };
const ask = () =>
  askKnowledgeRuleScope(
    "claude",
    async () => DEFAULT_MODEL_SELECTION,
  )({
    stage: "check",
    systemPrompt: "check",
    request: {},
  } as unknown as Parameters<ReturnType<typeof askKnowledgeRuleScope>>[0]);

describe("a foreground scope derivation's provider call", () => {
  beforeEach(() => {
    runner.opened = 0;
  });

  it("answers with who answered, from the one call it makes", async () => {
    const resolve = vi.fn();
    const resolveObserved = vi.fn(async () => ({ value, usage: null, source }));
    runner.open = () => ({ resolve, resolveObserved });
    expect(await ask()).toEqual({ status: "answered", value, source });
    expect([runner.opened, resolveObserved.mock.calls.length, resolve.mock.calls.length]).toEqual([
      1, 1, 0,
    ]);
  });

  it("names nobody when the runner does not say who answered", async () => {
    runner.open = () => ({ resolve: async () => value });
    expect(await ask()).toEqual({ status: "answered", value });
    runner.open = () => ({ resolveObserved: async () => ({ value, usage: null }) });
    expect(await ask()).toEqual({ status: "answered", value });
  });

  it("answers failed when the call fails", async () => {
    runner.open = () => ({
      resolveObserved: async () => {
        throw new Error("timed out");
      },
    });
    expect(await ask()).toEqual({ status: "failed" });
    expect(runner.opened).toBe(1);
  });
});
