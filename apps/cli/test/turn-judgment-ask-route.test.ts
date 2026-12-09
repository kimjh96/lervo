// ADR-0817: a `Stop`'s turn judgment calls take the `background` route's model and effort, as
// scope derivation and the resident's judgment do; without a route they keep the fast tier and
// the provider's default effort.
import { DEFAULT_MODEL_SELECTION, type ModelSelection } from "@lervo/execution-contract";
import { noCapabilityJsonInvocationStrategy } from "@lervo/repository-knowledge-runtime";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { opened, selection } = vi.hoisted(() => ({
  opened: [] as Record<string, unknown>[],
  selection: { current: null as ModelSelection | null },
}));

vi.mock("@lervo/repository-knowledge-compiler", () => ({
  createNoCapabilityProviderJsonRunner: async (options: Record<string, unknown>) => {
    opened.push(options);
    return { resolve: async () => ({ schemaVersion: 1 }) };
  },
}));
vi.mock("../src/model-role-routes.js", async (original) => ({
  ...(await original<typeof import("../src/model-role-routes.js")>()),
  readHostSelection: async () => selection.current ?? DEFAULT_MODEL_SELECTION,
}));

const { openTurnJudgmentAsk } = await import("../src/turn-judgment-ask.js");
const FAST = noCapabilityJsonInvocationStrategy("claude").fastModel;

const withBackground = (
  routes: NonNullable<ModelSelection["roles"]["background"]>,
): ModelSelection => ({
  ...DEFAULT_MODEL_SELECTION,
  roles: { ...DEFAULT_MODEL_SELECTION.roles, background: routes },
});

const askOnce = async (provider: "claude" | "codex") => {
  const { judge, ask } = await openTurnJudgmentAsk(provider, performance.now() + 60_000);
  const answer = await ask({
    stage: "judge",
    systemPrompt: "Judge.",
    request: { schemaVersion: 1 } as never,
  });
  return { judge, answer, options: opened.at(-1)! };
};

describe("turn judgment call route", () => {
  beforeEach(() => {
    opened.length = 0;
    selection.current = null;
  });

  it("takes the background route's effort and keeps the fast tier without a route model", async () => {
    selection.current = withBackground([
      { provider: "claude", model: null, reasoningEffort: "low" },
    ]);
    const { judge, answer, options } = await askOnce("claude");
    expect(answer.status).toBe("answered");
    expect(options.reasoningEffort).toBe("low");
    expect(options.model).toBe(FAST);
    expect(judge).toEqual({ provider: "claude", model: FAST });
  });

  it("takes the route's model and records it as the judge", async () => {
    selection.current = withBackground([
      { provider: "claude", model: "claude-sonnet-5-5", reasoningEffort: "medium" },
    ]);
    const { judge, options } = await askOnce("claude");
    expect(options.model).toBe("claude-sonnet-5-5");
    expect(options.reasoningEffort).toBe("medium");
    expect(judge.model).toBe("claude-sonnet-5-5");
  });

  it("names no effort without a background route", async () => {
    const { judge, options } = await askOnce("claude");
    expect(options).not.toHaveProperty("reasoningEffort");
    expect(options.model).toBe(FAST);
    expect(judge.model).toBe(FAST);
  });

  it("names no effort when the route is for another provider", async () => {
    selection.current = withBackground([
      { provider: "codex", model: null, reasoningEffort: "low" },
    ]);
    const { options } = await askOnce("claude");
    expect(options).not.toHaveProperty("reasoningEffort");
  });
});
