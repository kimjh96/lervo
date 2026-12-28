import { rm } from "node:fs/promises";
import { resolve } from "node:path";

import { observeProcessCost } from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import { runAgentMemoryCycle } from "../src/agent-memory-cycle.js";
import type { ConvergenceOwnerVerdict } from "../src/convergence-owner-verdict.js";
import { acquireFullCycleAdmission } from "../src/full-cycle-admission.js";
import { readMaintenanceObservation } from "../src/maintenance-observation.js";
import { runPracticeLearningCycle } from "../src/practice-stage.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture, NO_REQUESTED_COMPARISON } from "./fixture.js";

vi.mock("../src/agent-memory-cycle.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/agent-memory-cycle.js")>();
  return { ...actual, runAgentMemoryCycle: vi.fn(actual.runAgentMemoryCycle) };
});
vi.mock("../src/practice-stage.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/practice-stage.js")>();
  return { ...actual, runPracticeLearningCycle: vi.fn(actual.runPracticeLearningCycle) };
});

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const pause = (milliseconds: number) =>
  new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));

it(
  "stops a running cycle before its next stage for an upgrade that then goes ahead of waiting residents (ADR-0574)",
  { timeout: 120_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    const stages = () =>
      f.events
        .list({ limit: 1_000, types: ["repository.knowledge.stage.recorded"] })
        .filter((event) => event.payload.state !== "queued").length;
    const signal = new AbortController().signal;
    const worker = (admission?: Awaited<ReturnType<typeof acquireFullCycleAdmission>>) =>
      runAutonomousKnowledgeWorker({
        storage: f.storage,
        workerId: "resident",
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
        ...(admission === undefined
          ? {}
          : {
              shouldYield: () => admission.contended(),
              yieldToUpgrade: () => admission.preempted(),
            }),
      });
    // This repository's resident holds the host's full-cycle admission, as `runFull` does.
    const cycle = await acquireFullCycleAdmission({
      repositoryRoot: f.root,
      signal,
      directory: f.admissionDirectory,
    });
    const order: string[] = [];
    const queue = (name: string, repositoryRoot: string, priority: "resident" | "upgrade") =>
      acquireFullCycleAdmission({
        repositoryRoot,
        signal,
        directory: f.admissionDirectory,
        pollMilliseconds: 10,
        priority,
      }).then(async (held) => {
        order.push(name);
        await held.release();
      });
    const resident = queue("resident", resolve(f.directory, "another-repository"), "resident");
    await pause(50);
    const upgrade = queue("upgrade", f.root, "upgrade");
    await pause(50);

    const yielded = await worker(cycle);
    await cycle.release();
    await Promise.all([resident, upgrade]);

    // No convergence stage ran: the upgrade did not wait for the cycle's work to finish.
    expect(yielded).toEqual({ status: "busy", reason: "knowledge_cycle_yielded_to_upgrade" });
    expect(stages()).toBe(0);
    expect(order).toEqual(["upgrade", "resident"]);

    // The work the cycle left stays due, and the next cycle runs it.
    const next = await worker();
    expect(next.status).toBe("processed");
    expect(stages()).toBeGreaterThan(0);
  },
);

it(
  "finishes the convergence stage in progress when an upgrade arrives during it, then stops (ADR-0574)",
  { timeout: 120_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    const stages = () =>
      f.events
        .list({ limit: 1_000, types: ["repository.knowledge.stage.recorded"] })
        .filter((event) => event.payload.state !== "queued").length;
    // The upgrade starts waiting once the first convergence stage has run; until then no
    // boundary sees it. No repository waits, so only the upgrade can end the stages.
    let upgradeWaiting = false;
    const waiting = async () => (upgradeWaiting ||= stages() > 0);
    let boundariesBeforeConvergence = 0;
    const result = await runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "resident",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      yieldToUpgrade: async () => {
        if (stages() === 0) boundariesBeforeConvergence += 1;
        return waiting();
      },
    });
    expect(boundariesBeforeConvergence).toBeGreaterThan(0);
    expect(stages()).toBe(1);
    // Whether the upgrade abandons the turn or lets it return its state depends on when the turn
    // hears of it, so this moment does not say whether `convergence` is known (ADR-1036).
    const { convergence: _dependsOnTiming, ...certain } = { convergence: undefined, ...result };
    expect(certain).toEqual({
      status: "busy",
      reason: "knowledge_cycle_yielded_to_upgrade",
      comparedRequests: NO_REQUESTED_COMPARISON,
      outcomes: [],
    });
  },
);

it(
  "gives way before it repeats a stage when another repository waits (ADR-0901)",
  { timeout: 120_000 },
  async () => {
    // No upgrade waits: only the full-cycle waiter can end the stages before their budget does.
    // The first assessment settles the lifecycle plan and queues a second one, a new round.
    const stagesOfOneTurn = async (repositoryWaits: boolean) => {
      const f = await fixture(true);
      fixtures.push(f);
      const stages = () =>
        f.events
          .list({ limit: 1_000, types: ["repository.knowledge.stage.recorded"] })
          .filter((event) => event.payload.state !== "queued").length;
      const result = await runAutonomousKnowledgeWorker({
        storage: f.storage,
        workerId: "resident",
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
        shouldYield: async () => repositoryWaits && stages() > 0,
      });
      expect(result.status).toBe("processed");
      return stages();
    };
    expect(await stagesOfOneTurn(false)).toBeGreaterThan(1);
    expect(await stagesOfOneTurn(true)).toBe(1);
  },
);

it(
  "stops a non-owner's read-only cycle at its next boundary for a waiting upgrade (ADR-0574)",
  { timeout: 120_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    const verdict: ConvergenceOwnerVerdict = {
      role: "waiting_owner",
      reason: "convergence_owner_elsewhere",
      mode: "hub",
      hostHash: null,
      hostLabel: null,
      holder: null,
      validUntil: null,
      wakeAt: null,
      grantedAt: null,
      yieldUntil: null,
      observedAt: new Date().toISOString(),
    };
    // Asked only between two steps. `yieldToUpgrade` is polled inside a step too, so how often it is
    // asked depends on how long the step takes.
    const run = (mustYield: () => Promise<boolean>) =>
      runAutonomousKnowledgeWorker({
        storage: f.storage,
        workerId: "resident",
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
        owner: async () => verdict,
        mustYield,
      });
    // The upgrade arrives after owner-turn capture, before retention and debt inspection.
    let asked = 0;
    const yielded = await run(async () => ++asked > 1);
    expect(asked).toBe(2);
    expect(yielded).toEqual({ status: "busy", reason: "knowledge_cycle_yielded_to_upgrade" });
    expect(await readMaintenanceObservation(f.root, f.storage.manifest.projectId)).toBeNull();

    const inspected = await run(async () => false);
    expect(inspected.status).toBe("waiting_owner");
    expect(await readMaintenanceObservation(f.root, f.storage.manifest.projectId)).toMatchObject({
      source: "inspection",
    });
  },
);

/**
 * Runs one owner cycle whose upgrade starts waiting once `after` has finished, and reports which
 * cost scopes ran. Scopes settle when a stage returns, so the first boundary after `after` sees it.
 */
async function yieldAfterStage(after: string, checksAfter = 1) {
  const f = await fixture(true);
  fixtures.push(f);
  const observer = observeProcessCost();
  let ownerRulesApplied = false;
  let checks = 0;
  try {
    const result = await runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "resident",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      applyOwnerStatedInstructions: async () => {
        ownerRulesApplied = true;
      },
      // The upgrade starts waiting at the `checksAfter`-th check once `after` has finished.
      yieldToUpgrade: async () =>
        observer.snapshot().scopes[after] !== undefined && ++checks >= checksAfter,
    });
    const recorded = await readMaintenanceObservation(f.root, f.storage.manifest.projectId);
    return { result, scopes: observer.snapshot().scopes, ownerRulesApplied, recorded };
  } finally {
    observer.close();
  }
}

it(
  "checks for a waiting upgrade between retention and owner-turn capture (ADR-0574)",
  { timeout: 120_000 },
  async () => {
    const { result, scopes } = await yieldAfterStage("retention");
    expect(result).toEqual({ status: "busy", reason: "knowledge_cycle_yielded_to_upgrade" });
    expect(scopes.retention).toBeDefined();
    expect(scopes.owner_turns).toBeUndefined();
  },
);

it(
  "checks for a waiting upgrade between owner-turn capture and owner-rule application (ADR-0574)",
  { timeout: 120_000 },
  async () => {
    // The owner rules are applied inside the owner-turn work, after capture and before scope
    // derivation (ADR-0732), so the second check after retention is the one before the apply.
    const { result, scopes, ownerRulesApplied } = await yieldAfterStage("retention", 2);
    expect(result).toEqual({ status: "busy", reason: "knowledge_cycle_yielded_to_upgrade" });
    expect(scopes.owner_turns).toBeDefined();
    expect(scopes["owner_turns/owner_rules"]).toBeUndefined();
    expect(ownerRulesApplied).toBe(false);
  },
);

it(
  "measures the owner-rule apply inside the owner-turn work, under owner_turns/owner_rules (ADR-0732)",
  { timeout: 120_000 },
  async () => {
    // No upgrade waits: the cycle applies the owner rules between capture and scope derivation.
    const { scopes, ownerRulesApplied } = await yieldAfterStage("no_such_stage");
    expect(ownerRulesApplied).toBe(true);
    expect(scopes["owner_turns/owner_rules"]).toBeDefined();
    expect(scopes.owner_rules).toBeUndefined();
  },
);

it(
  "gives no step that calls the provider on its own the upgrade sign, so none stops halfway on it (ADR-0973)",
  { timeout: 120_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    vi.mocked(runAgentMemoryCycle).mockClear();
    vi.mocked(runPracticeLearningCycle).mockClear();
    await runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "resident",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      yieldToUpgrade: async () => false,
    });
    const [memory] = vi.mocked(runAgentMemoryCycle).mock.calls[0]!;
    const [practice, mode] = vi.mocked(runPracticeLearningCycle).mock.calls[0]!;
    expect(mode).toBe("write");
    expect(memory).not.toHaveProperty("yieldToUpgrade");
    expect(practice).not.toHaveProperty("yieldToUpgrade");
  },
);

it.each([
  ["before the backlog comparison", "convergence", 1, []],
  ["before back links", "convergence", 2, ["comparedBacklog"]],
  ["before freshness", "back_links", 1, ["comparedBacklog", "backLinks"]],
] as const)(
  "keeps and records where convergence stood when it gives way %s",
  { timeout: 120_000 },
  async (_where, after, checksAfter, finished) => {
    const { result, recorded } = await yieldAfterStage(after, checksAfter);
    if (result.status !== "busy") return expect.unreachable(result.status);
    expect(result.reason).toBe("knowledge_cycle_yielded_to_upgrade");
    expect(result.outcomes).toEqual([]);
    expect(result.convergence?.state).toEqual(expect.any(String));
    expect(recorded).toMatchObject({
      source: "worker",
      status: { state: result.convergence?.state, reason: result.convergence?.reason },
    });
    // Only the steps that ended say how.
    const steps = ["comparedBacklog", "backLinks", "freshness"];
    expect(steps.filter((step) => step in result)).toEqual(finished);
  },
);

it("claims nothing of convergence when it gives way before it", { timeout: 120_000 }, async () => {
  const { result, recorded } = await yieldAfterStage("change_review");
  expect(result).toMatchObject({ status: "busy", outcomes: [] });
  expect(result).not.toHaveProperty("convergence");
  expect(recorded).toBeNull();
});
