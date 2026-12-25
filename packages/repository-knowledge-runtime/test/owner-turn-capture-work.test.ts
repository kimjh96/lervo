import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { ProjectStorage } from "@lervo/project-storage";
import { observeProcessCost, withProcessCostScope } from "@lervo/repository-knowledge";
import { afterAll, describe, expect, it, vi } from "vitest";

import { runAgentMemoryCycle } from "../src/agent-memory-cycle.js";
import { readAgentMemoryStepFailures } from "../src/agent-memory-step-failures.js";
import { runKnowledgeRuleScopeCycle } from "../src/knowledge-rule-scope-cycle.js";
import { runOwnerTurnCaptureWork } from "../src/owner-turn-capture-work.js";
import { isUpgradePreemption } from "../src/upgrade-preemption.js";

/**
 * Runs a step's own work inside a `<step>.work` scope, so a test sees which scope the work ran in:
 * a swapped name or work run outside its scope moves the marker.
 */
function marked<A extends unknown[], R>(
  step: string,
  run: (...args: A) => Promise<R>,
): (...args: A) => Promise<R> {
  return (...args) => withProcessCostScope(`${step}.work`, () => run(...args));
}

const order: string[] = [];
vi.mock("../src/instruction-capture-stage.js", () => ({
  runInstructionCaptureCycle: vi.fn(
    marked("instruction_capture", async () => {
      order.push("capture");
      return { status: "idle" };
    }),
  ),
}));
vi.mock("../src/knowledge-rule-scope-cycle.js", () => ({
  runKnowledgeRuleScopeCycle: vi.fn(
    marked("rule_scope", async () => {
      order.push("scope");
      return { status: "idle" };
    }),
  ),
}));
vi.mock("../src/agent-memory-cycle.js", () => ({
  runAgentMemoryCycle: vi.fn(
    marked("agent_memory", async () => {
      order.push("memory");
      return { status: "idle" };
    }),
  ),
}));
vi.mock("../src/knowledge-rule-enforcement-cycle.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/knowledge-rule-enforcement-cycle.js")>();
  return {
    ...actual,
    runKnowledgeRuleEnforcementCycle: marked(
      "rule_enforcement",
      actual.runKnowledgeRuleEnforcementCycle,
    ),
  };
});
vi.mock("../src/owner-rule-turn-rejudge-cycle.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/owner-rule-turn-rejudge-cycle.js")>();
  return {
    ...actual,
    runOwnerRuleTurnRejudgeCycle: marked("turn_judgment", actual.runOwnerRuleTurnRejudgeCycle),
  };
});
vi.mock("../src/owner-rule-day-report-cycle.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/owner-rule-day-report-cycle.js")>();
  return {
    ...actual,
    runOwnerRuleDayReportCycle: marked("rule_report", actual.runOwnerRuleDayReportCycle),
  };
});
vi.mock("../src/owner-rule-repeat-cycle.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/owner-rule-repeat-cycle.js")>();
  return {
    ...actual,
    runOwnerRuleRepeatCycle: marked("rule_repeats", actual.runOwnerRuleRepeatCycle),
  };
});
vi.mock("../src/owner-rule-denial-effects.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/owner-rule-denial-effects.js")>();
  return {
    ...actual,
    runOwnerRuleDenialEffectCycle: marked("denial_effects", actual.runOwnerRuleDenialEffectCycle),
  };
});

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

  it.each([
    ["capture", ["capture"]],
    ["apply", ["capture", "apply"]],
    ["scope", ["capture", "apply", "scope"]],
  ])("starts no part after %s once the cycle gives way (ADR-0982)", async (last, ran) => {
    order.length = 0;
    const work = runOwnerTurnCaptureWork({
      ...input,
      applyOwnerStatedInstructions: async () => void order.push("apply"),
      mustYield: async () => order.at(-1) === last,
    });
    await expect(work).rejects.toSatisfy(isUpgradePreemption);
    expect(order).toEqual(ran);
  });

  it("runs each step's own work in its own cost scope, so a host log names the step that spent the CPU", async () => {
    const steps = [
      "instruction_capture",
      "rule_scope",
      "rule_enforcement",
      "turn_judgment",
      "rule_report",
      "rule_repeats",
      "denial_effects",
      "agent_memory",
    ];
    const observer = observeProcessCost();
    try {
      await runOwnerTurnCaptureWork({ ...input, applyOwnerStatedInstructions: async () => {} });
      const scopes = Object.keys(observer.snapshot().scopes);
      expect(scopes.filter((name) => !name.includes("/")).sort()).toEqual([...steps].sort());
      // Each step's work ran directly inside the scope named for it, and in no other.
      expect(scopes.filter((name) => name.endsWith(".work")).sort()).toEqual(
        steps.map((step) => `${step}/${step}.work`).sort(),
      );
    } finally {
      observer.close();
    }
  });

  it("counts the calls its steps had put off by stage and reason, also of a step that then failed", async () => {
    expect((await runOwnerTurnCaptureWork(input)).deferredCalls).toEqual({});
    vi.mocked(runKnowledgeRuleScopeCycle).mockImplementationOnce(async (context) => {
      context.noteDeferredCall?.("owner_rule_scope", "knowledge_foreground_yield");
      throw new Error("the store could not be read");
    });
    vi.mocked(runAgentMemoryCycle).mockImplementationOnce(async (context) => {
      context.noteDeferredCall?.("agent_memory_canon_check", "knowledge_turn_quantum_spent");
      context.noteDeferredCall?.("agent_memory_rise", "knowledge_capacity_unavailable");
      context.noteDeferredCall?.("agent_memory_rise", "knowledge_capacity_unavailable");
      return { status: "idle" };
    });
    const result = await runOwnerTurnCaptureWork(input);
    expect(result.ruleScope).toEqual({ status: "unavailable" });
    expect(result.deferredCalls).toEqual({
      owner_rule_scope: { knowledge_foreground_yield: 1 },
      agent_memory_canon_check: { knowledge_turn_quantum_spent: 1 },
      agent_memory_rise: { knowledge_capacity_unavailable: 2 },
    });
    // The next cycle counts its own.
    expect((await runOwnerTurnCaptureWork(input)).deferredCalls).toEqual({});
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
