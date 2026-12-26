import { mkdir, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { lervoRelativePaths } from "@lervo/project";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { AGENT_MEMORY_QUEUE } from "../src/agent-memory-queue.js";
import { readOwnerTurnStepFailures, runOwnerTurnStep } from "../src/owner-turn-step-failures.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture } from "./fixture.js";

/** Whether the last part of the owner-turn work ran. */
const memory = vi.hoisted(() => ({ ran: false }));
vi.mock("../src/agent-memory-cycle.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/agent-memory-cycle.js")>();
  return {
    ...actual,
    runAgentMemoryCycle: async (...args: Parameters<typeof actual.runAgentMemoryCycle>) => {
      memory.ran = true;
      return actual.runAgentMemoryCycle(...args);
    },
  };
});

it("tells each boundary between a cycle's steps and between its convergence stages", async () => {
  const f = await fixture(true);
  const seen: string[] = [];
  const run = () =>
    runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "boundaries",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      onBoundary: () => void seen.push("boundary"),
      applyOwnerStatedInstructions: async () => void seen.push("owner rules"),
      shouldYield: async () => {
        seen.push("asked to yield");
        return false;
      },
    });
  try {
    await run();
    const rules = seen.indexOf("owner rules");
    expect(rules).toBeGreaterThan(0);
    expect([seen[rules - 1], seen[rules + 1]]).toEqual(["boundary", "boundary"]);
    // A resident asks between stages, so a cycle of several stages moves at each of them.
    const between = seen
      .slice(rules)
      .flatMap((entry, at, rest) => (entry === "asked to yield" ? [rest[at - 1]] : []));
    expect(between.length).toBeGreaterThan(0);
    expect(new Set(between)).toEqual(new Set(["boundary"]));
  } finally {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}, 60_000);

describe("what owner-turn work could not keep", () => {
  const repository = async () => {
    memory.ran = false;
    const f = await fixture(true);
    onTestFinished(async () => {
      await f.storage.close();
      await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    });
    return f;
  };
  /** A repository where a directory stands in the record of failed steps, so none can be kept. */
  const unkeepable = async () => {
    const f = await repository();
    const records = resolve(f.root, lervoRelativePaths.knowledgeState, "owner-turn-steps.json");
    await mkdir(resolve(records, "in-the-way"), { recursive: true });
    return f;
  };
  const cycle = (
    f: Awaited<ReturnType<typeof fixture>>,
    more: Partial<Parameters<typeof runAutonomousKnowledgeWorker>[0]>,
  ) =>
    runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "gives-way",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      ...more,
    });
  const toAnotherRepository = (when: () => boolean) => ({
    mustYield: async () => when(),
    yieldReason: () => "knowledge_cycle_yielded_to_waiting_repository" as const,
  });
  const succeeded = expect.stringMatching(/\(step succeeded\)$/u);

  it("is said when it gives way between two parts", { timeout: 60_000 }, async () => {
    let applied = false;
    const outcome = await cycle(await unkeepable(), {
      applyOwnerStatedInstructions: async () => void (applied = true),
      ...toAnotherRepository(() => applied),
    });
    expect(outcome).toMatchObject({
      status: "busy",
      reason: "knowledge_cycle_yielded_to_waiting_repository",
      terminalSkillsUnkept: expect.any(String),
      ownerTurnsUnkept: { apply_rules: succeeded },
    });
    expect(memory.ran).toBe(false);
  });

  it.each([
    ["another repository", toAnotherRepository(() => memory.ran)],
    ["an upgrade", { yieldToUpgrade: async () => memory.ran }],
  ])(
    "is said when the cycle gives way to %s after its last part",
    { timeout: 60_000 },
    async (_waiting, gives) => {
      const outcome = await cycle(await unkeepable(), gives);
      expect(outcome).toMatchObject({
        status: "busy",
        ownerTurnsUnkept: { instruction_capture: succeeded, denial_effects: succeeded },
      });
      expect(outcome).not.toHaveProperty("ownerTurns");
    },
  );

  it("is said by a host that does not own convergence", { timeout: 60_000 }, async () => {
    const f = await unkeepable();
    await mkdir(resolve(f.root, AGENT_MEMORY_QUEUE), { recursive: true });
    await writeFile(resolve(f.root, AGENT_MEMORY_QUEUE, "queued.json"), "{}");
    const outcome = await cycle(f, {
      owner: async () => ({ role: "waiting", reason: "another_host", holder: null }) as never,
      ...toAnotherRepository(() => memory.ran),
      yieldToUpgrade: async () => memory.ran,
    });
    expect(memory.ran).toBe(true);
    expect(outcome).toMatchObject({
      status: "busy",
      ownerTurnsUnkept: { instruction_capture: succeeded, denial_effects: succeeded },
    });
  });

  it(
    "is said once, in the work's own result, by a cycle that ends",
    { timeout: 60_000 },
    async () => {
      const outcome = await cycle(await unkeepable(), {});
      expect(outcome).toMatchObject({
        status: "processed",
        ownerTurns: { unkeptOutcomes: { instruction_capture: succeeded } },
      });
      expect(outcome).not.toHaveProperty("ownerTurnsUnkept");
    },
  );

  it("leaves the failure of rules it did not get to apply", { timeout: 60_000 }, async () => {
    // Whichever question of the cycle is the first answered yes, rules not applied are not recorded
    // as applied.
    const f = await repository();
    await runOwnerTurnStep({
      root: () => f.root,
      step: "apply_rules",
      now: new Date(),
      run: () => Promise.reject(new Error("candidate refused")),
      unkept: (why) => expect.unreachable(why),
    });
    let applied = 0;
    for (let yes = 1; applied === 0; yes += 1) {
      expect(yes).toBeLessThan(20);
      let asked = 0;
      await cycle(f, {
        applyOwnerStatedInstructions: async () => void (applied += 1),
        ...toAnotherRepository(() => (asked += 1) >= yes),
      });
      const failures = await readOwnerTurnStepFailures(f.root);
      const steps = failures.status === "read" ? failures.failures.map(({ step }) => step) : null;
      expect(steps).toEqual(applied === 0 ? ["apply_rules"] : []);
    }
  });
});
