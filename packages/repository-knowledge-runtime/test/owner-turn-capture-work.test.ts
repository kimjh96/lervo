import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { ProjectStorage } from "@lervo/project-storage";
import { observeProcessCost } from "@lervo/repository-knowledge";
import { afterAll, describe, expect, it, vi } from "vitest";

import { runAgentMemoryCycle } from "../src/agent-memory-cycle.js";
import { readAgentMemoryStepFailures } from "../src/agent-memory-step-failures.js";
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

const root = await mkdtemp(resolve(tmpdir(), "lervo-owner-turn-work-"));
afterAll(() => rm(root, { recursive: true, force: true }));

const input = {
  storage: { paths: { repositoryRoot: root } } as ProjectStorage,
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

  it("runs each step in its own cost scope, so a host log names the step that spent the CPU", async () => {
    const observer = observeProcessCost();
    try {
      await runOwnerTurnCaptureWork({ ...input, applyOwnerStatedInstructions: async () => {} });
      expect(Object.keys(observer.snapshot().scopes).sort()).toEqual([
        "agent_memory",
        "instruction_capture",
        "rule_enforcement",
        "rule_repeats",
        "rule_report",
        "rule_scope",
        "turn_judgment",
      ]);
    } finally {
      observer.close();
    }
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
    const rootless = { ...input, storage: {} as ProjectStorage };
    const work = await runOwnerTurnCaptureWork({
      ...rootless,
      applyOwnerStatedInstructions: async () => {},
    });
    expect(work.ruleRepeats).toEqual({ status: "unavailable" });
    expect(work.ruleEnforcement).toEqual({ status: "unavailable" });
    expect(work.agentMemory).toEqual({ status: "unavailable" });
  });

  it("keeps a memory cycle that throws as its step, and clears it once a cycle runs through", async () => {
    // Opening the store or reading a queued turn throws outside the cycle's own steps
    // (owner rule rule_71ba2fb3): before, the work read it as unavailable and kept nothing.
    vi.mocked(runAgentMemoryCycle).mockRejectedValueOnce(new Error("store unreadable"));
    expect((await runOwnerTurnCaptureWork(input)).agentMemory).toEqual({ status: "unavailable" });
    vi.mocked(runAgentMemoryCycle).mockRejectedValueOnce(new Error("turn unreadable"));
    await runOwnerTurnCaptureWork(input);
    expect(await readAgentMemoryStepFailures(root)).toEqual([
      expect.objectContaining({ step: "cycle", code: "turn unreadable", failures: 2 }),
    ]);
    expect((await runOwnerTurnCaptureWork(input)).agentMemory).toEqual({ status: "idle" });
    expect(await readAgentMemoryStepFailures(root)).toEqual([]);
  });

  it("keeps a memory cycle whose module does not load as its step", async () => {
    const loose = await mkdtemp(resolve(tmpdir(), "lervo-owner-turn-import-"));
    try {
      vi.resetModules();
      vi.doMock("../src/agent-memory-cycle.js", () => {
        throw new Error("module missing");
      });
      const fresh = await import("../src/owner-turn-capture-work.js");
      const work = await fresh.runOwnerTurnCaptureWork({
        ...input,
        storage: { paths: { repositoryRoot: loose } } as ProjectStorage,
      });
      expect(work.agentMemory).toEqual({ status: "unavailable" });
      expect(await readAgentMemoryStepFailures(loose)).toEqual([
        expect.objectContaining({ step: "cycle", failures: 1 }),
      ]);
    } finally {
      vi.doUnmock("../src/agent-memory-cycle.js");
      vi.resetModules();
      await rm(loose, { recursive: true, force: true });
    }
  });
});
