import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { lervoRelativePaths } from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";
import { observeProcessCost, withProcessCostScope } from "@lervo/repository-knowledge";
import { afterAll, describe, expect, it, onTestFinished, vi } from "vitest";

import { runAgentMemoryCycle } from "../src/agent-memory-cycle.js";
import { readAgentMemoryStepFailures } from "../src/agent-memory-step-failures.js";
import { runInstructionCaptureCycle } from "../src/instruction-capture-stage.js";
import type { KnowledgeRuleEnforcementCycleResult } from "../src/knowledge-rule-enforcement-cycle.js";
import { runKnowledgeRuleScopeCycle } from "../src/knowledge-rule-scope-cycle.js";
import { readOwnerTurnStepFailures } from "../src/owner-turn-step-failures.js";
import { ownerTurnWork, runOwnerTurnCaptureWork } from "../src/owner-turn-capture-work.js";
import { isUpgradePreemption } from "../src/upgrade-preemption.js";

/**
 * Runs a step's own work inside a `<step>.work` scope, so a test sees which scope the work ran in:
 * a swapped name or work run outside its scope moves the marker.
 */
function marked<A extends unknown[], R>(
  step: string,
  run: (...args: A) => Promise<R>,
): (...args: A) => Promise<R> {
  return (...args) => {
    started.push(step);
    return withProcessCostScope(`${step}.work`, () => run(...args));
  };
}

/** The steps whose own work started, in order. */
const started: string[] = [];

const order: string[] = [];
/** What the next enforcement cycles end with; null runs the real one. */
const enforcement: { next: KnowledgeRuleEnforcementCycleResult | null } = { next: null };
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
vi.mock("../src/instruction-capture-agent-turn.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/instruction-capture-agent-turn.js")>();
  const pruneExpiredAgentTurns = marked("agent_turn_cleanup", actual.pruneExpiredAgentTurns);
  return { ...actual, pruneExpiredAgentTurns };
});
vi.mock("../src/private-file-replace.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/private-file-replace.js")>();
  const pruneLeftPrivateWrites = marked("private_write_cleanup", actual.pruneLeftPrivateWrites);
  return { ...actual, pruneLeftPrivateWrites };
});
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
      async (...args: Parameters<typeof actual.runKnowledgeRuleEnforcementCycle>) =>
        enforcement.next ?? actual.runKnowledgeRuleEnforcementCycle(...args),
    ),
  };
});
vi.mock("../src/knowledge-rule-review-cycle.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/knowledge-rule-review-cycle.js")>();
  return {
    ...actual,
    runKnowledgeRuleReviewCycle: marked("rule_review", actual.runKnowledgeRuleReviewCycle),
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

  const parts = [
    ["instruction_capture", "agent_turn_cleanup", "private_write_cleanup"],
    ["apply_rules"],
    ["rule_scope"],
    ["rule_enforcement"],
    ["rule_review"],
    ["turn_judgment"],
    ["rule_report"],
    ["rule_repeats"],
    ["denial_effects"],
  ];
  it.each(parts.map((part, at) => [part.at(-1)!, parts.slice(0, at + 1).flat()] as const))(
    "starts no part after %s once the cycle gives way (ADR-0982)",
    async (last, ran) => {
      started.length = 0;
      const work = runOwnerTurnCaptureWork({
        ...input,
        applyOwnerStatedInstructions: async () => void started.push("apply_rules"),
        mustYield: async () => started.at(-1) === last,
      });
      await expect(work).rejects.toSatisfy(isUpgradePreemption);
      expect(started).toEqual(ran);
    },
  );

  it("runs each step's own work in its own cost scope, so a host log names the step that spent the CPU", async () => {
    const steps = [
      "instruction_capture",
      "agent_turn_cleanup",
      "private_write_cleanup",
      "owner_rules",
      "rule_scope",
      "rule_enforcement",
      "rule_review",
      "turn_judgment",
      "rule_report",
      "rule_repeats",
      "denial_effects",
      "agent_memory",
    ];
    const observer = observeProcessCost();
    try {
      const apply = marked("owner_rules", async () => {});
      await runOwnerTurnCaptureWork({ ...input, applyOwnerStatedInstructions: apply });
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
      context.noteDeferredCall?.("agent_memory_canon_check", "knowledge_provider_paused");
      context.noteDeferredCall?.("agent_memory_rise", "knowledge_capacity_unavailable");
      context.noteDeferredCall?.("agent_memory_rise", "knowledge_capacity_unavailable");
      return { status: "idle" };
    });
    const result = await runOwnerTurnCaptureWork(input);
    expect(result.ruleScope).toEqual({ status: "unavailable" });
    expect(result.deferredCalls).toEqual({
      owner_rule_scope: { knowledge_foreground_yield: 1 },
      agent_memory_canon_check: { knowledge_provider_paused: 1 },
      agent_memory_rise: { knowledge_capacity_unavailable: 2 },
    });
    // The next cycle counts its own.
    expect((await runOwnerTurnCaptureWork(input)).deferredCalls).toEqual({});
  });

  it("tells the calls put off as they happen, since giving way ends the work without a result", async () => {
    vi.mocked(runKnowledgeRuleScopeCycle).mockImplementationOnce(async (context) => {
      context.noteDeferredCall?.("owner_rule_scope", "knowledge_provider_cli_cache_held");
      context.noteDeferredCall?.("owner_rule_scope", "knowledge_provider_cli_cache_held");
      return { status: "idle" };
    });
    let told: unknown = null;
    const yielding = runOwnerTurnCaptureWork({
      ...input,
      mustYield: async () => told !== null,
      onDeferredCalls: (deferredCalls) => void (told = deferredCalls),
    });
    await expect(yielding).rejects.toSatisfy(isUpgradePreemption);
    expect(told).toEqual({ owner_rule_scope: { knowledge_provider_cli_cache_held: 2 } });
  });

  it("says that a part did not do its work when it failed and when it could not do any", async () => {
    const { parts } = ownerTurnWork(input);
    expect(await parts.rule_scope()).toBe(true);
    vi.mocked(runKnowledgeRuleScopeCycle)
      .mockResolvedValueOnce({ status: "unavailable" })
      .mockRejectedValueOnce(new Error("no such record"));
    expect(await parts.rule_scope()).toBe(false);
    expect(await parts.rule_scope()).toBe(false);
    expect(await parts.rule_scope()).toBe(true);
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
    expect(other.ruleReview).toEqual({ status: "not_rule_writer" });
    // A storage with no repository root fails inside the cycle, never out of the work.
    const rootless = { ...input, storage: {} as ProjectStorage };
    const work = await runOwnerTurnCaptureWork({
      ...rootless,
      applyOwnerStatedInstructions: async () => {},
    });
    expect(work.ruleRepeats).toEqual({ status: "unavailable" });
    expect(work.ruleEnforcement).toEqual({ status: "unavailable" });
    expect(work.ruleReview).toEqual({ status: "unavailable" });
    expect(work.agentMemory).toEqual({ status: "unavailable" });
  });

  it("keeps a step that throws, runs the steps after it, and clears it once it succeeds", async () => {
    const failing = await mkdtemp(resolve(tmpdir(), "lervo-owner-turn-failing-"));
    onTestFinished(() => rm(failing, { recursive: true, force: true }));
    const cycle = {
      ...input,
      storage: { paths: { repositoryRoot: failing } } as ProjectStorage,
    };
    const kept = async () => {
      const reading = await readOwnerTurnStepFailures(failing);
      if (reading.status !== "read") throw new Error("the record does not read");
      return reading.failures;
    };
    const refuse = async () => {
      throw new Error("candidate refused");
    };
    vi.mocked(runInstructionCaptureCycle).mockRejectedValueOnce(new Error("no queue"));
    vi.mocked(runKnowledgeRuleScopeCycle)
      .mockRejectedValueOnce(new Error("record too large"))
      .mockRejectedValueOnce(new Error("record still too large"));
    await runOwnerTurnCaptureWork({ ...cycle, applyOwnerStatedInstructions: refuse });
    order.length = 0;
    const work = await runOwnerTurnCaptureWork(cycle);
    expect(work.ruleScope).toEqual({ status: "unavailable" });
    expect(order).toEqual(["capture", "memory"]);
    const failures = await kept();
    expect(failures).toContainEqual(
      expect.objectContaining({ step: "rule_scope", code: "record still too large", failures: 2 }),
    );
    // This cycle ran no apply, so the refused one stays; capture succeeded, so it is gone.
    expect(failures).toContainEqual(
      expect.objectContaining({ step: "apply_rules", code: "candidate refused", failures: 1 }),
    );
    expect(failures.map(({ step }) => step)).not.toContain("instruction_capture");
    await runOwnerTurnCaptureWork({ ...cycle, applyOwnerStatedInstructions: async () => {} });
    expect((await kept()).map(({ step }) => step)).not.toContain("rule_scope");
    expect((await kept()).map(({ step }) => step)).not.toContain("apply_rules");
  });

  it("goes on and says why for each cleanup that finds a link where it looks", async () => {
    const [linked, outside] = await Promise.all(
      ["linked", "outside"].map((name) => mkdtemp(resolve(tmpdir(), `lervo-cleanup-${name}-`))),
    );
    onTestFinished(async () => {
      for (const each of [linked!, outside!]) await rm(each, { recursive: true, force: true });
    });
    await mkdir(resolve(linked!, lervoRelativePaths.knowledgeState), { recursive: true });
    await mkdir(resolve(linked!, lervoRelativePaths.knowledgeState, "instruction-capture"));
    for (const link of ["writing", "instruction-capture/agent-turns"])
      await symlink(outside!, resolve(linked!, lervoRelativePaths.knowledgeState, link));
    order.length = 0;
    await runOwnerTurnCaptureWork({
      ...input,
      storage: { paths: { repositoryRoot: linked! } } as ProjectStorage,
    });
    expect(order).toEqual(["capture", "scope", "memory"]);
    const reading = await readOwnerTurnStepFailures(linked!);
    for (const step of ["agent_turn_cleanup", "private_write_cleanup"])
      expect(reading).toMatchObject({
        status: "read",
        failures: expect.arrayContaining([
          expect.objectContaining({
            step,
            code: expect.stringContaining("private_state_directory_invalid"),
          }),
        ]),
      });
  });

  it("says in its result which outcomes could not be kept, and still runs every step", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-owner-turn-unkept-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const cycle = { ...input, storage: { paths: { repositoryRoot: root } } as ProjectStorage };
    expect((await runOwnerTurnCaptureWork(cycle)).unkeptOutcomes).toEqual({});
    // A file where the records' folder goes: they do not read, and none can be written.
    const records = resolve(root, lervoRelativePaths.knowledgeState);
    await rm(records, { recursive: true, force: true });
    await mkdir(dirname(records), { recursive: true });
    await writeFile(records, "");
    vi.mocked(runKnowledgeRuleScopeCycle).mockRejectedValueOnce(new Error("record too large"));
    // A memory step that runs inside the cycle tells its outcome through the same result.
    vi.mocked(runAgentMemoryCycle).mockImplementationOnce(async (_context, { unkept }) => {
      unkept("growth", "EACCES (step succeeded)", new Error("EACCES"));
      throw new Error("turn unreadable");
    });
    order.length = 0;
    const work = await runOwnerTurnCaptureWork({
      ...cycle,
      applyOwnerStatedInstructions: async () => ({ placementMarkUnkept: "EISDIR (step gone)" }),
    });
    expect(order).toEqual(["capture"]);
    expect(await readOwnerTurnStepFailures(root)).toMatchObject({ status: "unreadable" });
    expect(work.unkeptOutcomes).toMatchObject({
      placement_mark: "EISDIR (step gone)",
      rule_scope: expect.stringMatching(/\(step record too large\)$/u),
      instruction_capture: expect.stringMatching(/\(step succeeded\)$/u),
      "agent_memory.cycle": expect.stringMatching(/\(step turn unreadable\)$/u),
      "agent_memory.growth": "EACCES (step succeeded)",
    });
    // Giving way ends the work without a result, so it tells each as it happens.
    const told: Record<string, string> = {};
    const yielding = runOwnerTurnCaptureWork({
      ...cycle,
      mustYield: async () => true,
      onUnkept: (step, why) => void (told[step] = why),
    });
    await expect(yielding).rejects.toSatisfy(isUpgradePreemption);
    expect(told).toEqual({
      instruction_capture: expect.stringMatching(/\(step succeeded\)$/u),
      agent_turn_cleanup: expect.any(String),
      private_write_cleanup: expect.any(String),
    });
  });

  it("keeps nothing of a step that ended because the cycle was told to stop", async () => {
    const stopped = await mkdtemp(resolve(tmpdir(), "lervo-owner-turn-stopped-"));
    try {
      const stop = new AbortController();
      vi.mocked(runKnowledgeRuleScopeCycle).mockImplementationOnce(async () => {
        stop.abort();
        throw new Error("aborted");
      });
      await runOwnerTurnCaptureWork({
        ...input,
        storage: { paths: { repositoryRoot: stopped } } as ProjectStorage,
        signal: stop.signal,
      });
      const reading = await readOwnerTurnStepFailures(stopped);
      expect(reading.status === "read" && reading.failures.map(({ step }) => step)).not.toContain(
        "rule_scope",
      );
      expect(reading.status).toBe("read");
    } finally {
      await rm(stopped, { recursive: true, force: true });
    }
  });

  it.each(["attempt_unrecorded", "checks_unreadable"] as const)(
    "keeps an enforcement cycle that ended with %s as its step",
    async (reason) => {
      const failing = await mkdtemp(resolve(tmpdir(), "lervo-owner-turn-enforcement-"));
      try {
        enforcement.next = { status: "not_placed", ruleId: `rule_${"0".repeat(24)}`, reason };
        await runOwnerTurnCaptureWork({
          ...input,
          storage: { paths: { repositoryRoot: failing } } as ProjectStorage,
          applyOwnerStatedInstructions: async () => {},
        });
        const reading = await readOwnerTurnStepFailures(failing);
        expect(reading.status === "read" ? reading.failures : reading).toContainEqual(
          expect.objectContaining({ step: "rule_enforcement", code: reason, failures: 1 }),
        );
      } finally {
        enforcement.next = null;
        await rm(failing, { recursive: true, force: true });
      }
    },
  );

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
