import type { ProjectStorage } from "@lervo/project-storage";
import { describe, expect, it, vi } from "vitest";

import { runOwnerTurnCaptureWork } from "../src/owner-turn-capture-work.js";

const order: string[] = [];
vi.mock("../src/instruction-capture-stage.js", () => ({
  runInstructionCaptureCycle: vi.fn(async () => {
    order.push("capture");
    return { status: "idle" };
  }),
}));
vi.mock("../src/knowledge-rule-scope-cycle.js", () => ({
  runKnowledgeRuleScopeCycle: vi.fn(async () => {
    order.push("scope");
    return { status: "idle" };
  }),
}));
vi.mock("../src/agent-memory-cycle.js", () => ({
  runAgentMemoryCycle: vi.fn(async () => {
    order.push("memory");
    return { status: "idle" };
  }),
}));

const input = {
  storage: {} as ProjectStorage,
  provider: "claude" as const,
  signal: new AbortController().signal,
  liveWorkPending: async () => false,
};

describe("owner-turn work of a resident cycle (ADR-0732)", () => {
  it("applies the stored owner rules between capture and scope derivation", async () => {
    order.length = 0;
    await runOwnerTurnCaptureWork({
      ...input,
      applyOwnerStatedInstructions: async () => {
        order.push("apply");
      },
    });
    expect(order).toEqual(["capture", "apply", "scope", "memory"]);
  });

  it("still derives scopes when the apply fails, and when no apply is given", async () => {
    order.length = 0;
    await runOwnerTurnCaptureWork({
      ...input,
      applyOwnerStatedInstructions: async () => {
        order.push("apply");
        throw new Error("candidate refused");
      },
    });
    await runOwnerTurnCaptureWork(input);
    expect(order).toEqual(["capture", "apply", "scope", "memory", "capture", "scope", "memory"]);
  });

  it("leaves the repeat and enforcement cycles to the host that applies owner rules (ADR-0743, ADR-0744)", async () => {
    // Only the owner path passes an apply; a cycle without one writes no rule profile.
    const other = await runOwnerTurnCaptureWork(input);
    expect(other.ruleRepeats).toEqual({ status: "not_rule_writer" });
    expect(other.ruleEnforcement).toEqual({ status: "not_rule_writer" });
    // A storage with no repository root fails inside the cycle, never out of the work.
    const writer = await runOwnerTurnCaptureWork({
      ...input,
      applyOwnerStatedInstructions: async () => {},
    });
    expect(writer.ruleRepeats).toEqual({ status: "unavailable" });
    expect(writer.ruleEnforcement).toEqual({ status: "unavailable" });
  });
});
