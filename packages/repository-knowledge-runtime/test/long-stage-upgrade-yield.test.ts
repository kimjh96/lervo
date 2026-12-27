import { rm, utimes } from "node:fs/promises";
import { resolve } from "node:path";

import { sha256 } from "@lervo/repository-knowledge";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runDocumentFreshnessCycle } from "../src/freshness-stage.js";
import { readMaintenanceObservation } from "../src/maintenance-observation.js";
import { reserveFreshnessPreparation } from "../src/maintenance-schedule.js";
import { readOwnerTurnStepFailures, runOwnerTurnStep } from "../src/owner-turn-step-failures.js";
import { runTerminalSkillObservationCycle } from "../src/terminal-skill-stage.js";
import {
  enqueueTerminalSkillTurn,
  queuedTerminalSkillTurns,
  TERMINAL_SKILL_QUEUE,
} from "../src/terminal-skill-queue.js";
import { isUpgradePreemption } from "../src/upgrade-preemption.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture, NO_REQUESTED_COMPARISON } from "./fixture.js";

/**
 * ADR-0832: a 0.101.1 resident cycle of the lervo repository spent 5,231,665 ms in freshness
 * preparation, 4,516,118 ms of it in two repository scans, and 1,797,411 ms observing 128
 * terminal skill turns, so an upgrade waiting 15 minutes for the host expired behind either.
 */
const stage = vi.hoisted(() => ({
  /** Freshness observation scans again and again, as a scan of a large repository runs for long. */
  holdFreshnessObservation: false,
  freshnessScans: 0,
  /** Called as each freshness observation starts. */
  onFreshnessObservation: null as (() => void) | null,
  /**
   * Whether the cycle's last freshness stage runs, whatever state convergence ends in; null asks
   * the real gate. On a busy host the provider's identity check may not finish in time, and
   * convergence then parks instead of keeping work, so a test that is not about the gate sets it.
   */
  freshnessMayRun: null as boolean | null,
  /** Called after a terminal skill turn left the queue; `removals` counts them. */
  onTurnRemoved: null as ((removals: number) => Promise<void> | void) | null,
  removals: 0,
  /** Whether the use state, which the observation refreshes after its last turn, fails. */
  usageFails: false,
}));

vi.mock("../src/terminal-skill-usage-state.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/terminal-skill-usage-state.js")>();
  return {
    ...actual,
    refreshTerminalSkillUsage: async (
      ...args: Parameters<typeof actual.refreshTerminalSkillUsage>
    ) => {
      if (stage.usageFails) throw new Error("usage_state_broken");
      return actual.refreshTerminalSkillUsage(...args);
    },
  };
});

vi.mock("@lervo/repository-knowledge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lervo/repository-knowledge")>();
  return {
    ...actual,
    observeDocumentFreshnessFindings: async (
      ...args: Parameters<typeof actual.observeDocumentFreshnessFindings>
    ) => {
      stage.onFreshnessObservation?.();
      if (stage.holdFreshnessObservation)
        // Bounded, so an observation nothing abandons ends and the test fails on its assertions.
        for (let scans = 0; scans < 200; scans += 1) {
          stage.freshnessScans += 1;
          await actual.scanCompleteConfiguredRepositoryKnowledge(args[0].repositoryRoot);
          await new Promise((resolveDelay) => setTimeout(resolveDelay, 25));
        }
      return actual.observeDocumentFreshnessFindings(...args);
    },
  };
});

vi.mock("../src/freshness-convergence-gate.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/freshness-convergence-gate.js")>();
  return {
    ...actual,
    documentFreshnessMayRun: (...args: Parameters<typeof actual.documentFreshnessMayRun>) =>
      stage.freshnessMayRun ?? actual.documentFreshnessMayRun(...args),
  };
});

vi.mock("../src/terminal-skill-queue.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/terminal-skill-queue.js")>();
  return {
    ...actual,
    removeTerminalSkillTurn: async (...args: Parameters<typeof actual.removeTerminalSkillTurn>) => {
      await actual.removeTerminalSkillTurn(...args);
      stage.removals += 1;
      await stage.onTurnRemoved?.(stage.removals);
    },
  };
});

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  stage.holdFreshnessObservation = false;
  stage.freshnessScans = 0;
  stage.onFreshnessObservation = null;
  stage.freshnessMayRun = null;
  stage.onTurnRemoved = null;
  stage.removals = 0;
  stage.usageFails = false;
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const TURNS = 40;

/**
 * Queues turns that no recorded turn backs, so the stage removes each without assessing it. Their
 * files are as old as the turns: a file written just now, about a millisecond before the cycle
 * starts, is left for the next one when the host's clock steps back in between.
 */
async function queueTurns(root: string): Promise<Date> {
  const written = new Date(Date.now() - 20 * 60_000);
  for (let index = 0; index < TURNS; index++) {
    const contextEventId = `evt_${index.toString().padStart(24, "0")}`;
    await enqueueTerminalSkillTurn(root, {
      provider: "claude",
      providerSessionDigest: sha256("session"),
      providerTurnDigest: null,
      contextEventId,
      turnEventId: `evt_${"f".repeat(24)}`,
      repositoryRevision: null,
      start: null,
      end: null,
      enqueuedAt: written.toISOString(),
    });
    // Fails here when the turn was not queued, which the best-effort ingress does not say.
    await utimes(resolve(root, TERMINAL_SKILL_QUEUE, `${contextEventId}.json`), written, written);
  }
  return new Date();
}

/** Keeps a failure of an earlier observation, which only one that reaches the queue's end clears. */
const failedEarlier = (root: string, now: Date) =>
  runOwnerTurnStep({
    root: () => root,
    step: "terminal_skills",
    now,
    run: () => Promise.reject(new Error("the_last_turn_does_not_read")),
    unkept: (why) => expect.unreachable(why),
  });

describe("terminal skill observation for a waiting upgrade (ADR-0832)", () => {
  it(
    "stops before the next turn once its signal aborts and leaves the rest queued",
    { timeout: 60_000 },
    async () => {
      const f = await fixture(false);
      fixtures.push(f);
      const now = await queueTurns(f.root);
      const upgrade = new AbortController();
      stage.onTurnRemoved = (removals) => {
        if (removals === 10) upgrade.abort();
      };
      const { assessedCount } = await runTerminalSkillObservationCycle({
        storage: f.storage,
        now,
        signal: upgrade.signal,
      });
      expect(assessedCount).toBe(0);
      expect(stage.removals).toBe(10);
      expect(await queuedTerminalSkillTurns(f.root, now)).toHaveLength(TURNS - 10);
    },
  );

  it(
    "ends the resident cycle as yielded to the upgrade before the queue is drained",
    { timeout: 60_000 },
    async () => {
      const f = await fixture(true);
      fixtures.push(f);
      const now = await queueTurns(f.root);
      await failedEarlier(f.root, now);
      // Each turn takes 50 ms, so the 40 turns outlast the first upgrade check a second in.
      stage.onTurnRemoved = () => new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
      const result = await runAutonomousKnowledgeWorker({
        storage: f.storage,
        workerId: "resident",
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
        yieldToUpgrade: async () => true,
      });
      expect(result).toEqual({ status: "busy", reason: "knowledge_cycle_yielded_to_upgrade" });
      expect(stage.removals).toBeLessThan(TURNS);
      expect(await queuedTerminalSkillTurns(f.root, now)).toHaveLength(TURNS - stage.removals);
      // It did not reach the rest, so an earlier failure is neither cleared nor counted again.
      expect(await readOwnerTurnStepFailures(f.root)).toMatchObject({
        failures: [{ step: "terminal_skills", code: "the_last_turn_does_not_read", failures: 1 }],
      });
    },
  );

  it("keeps a failure of its own after the upgrade stopped it", { timeout: 60_000 }, async () => {
    const f = await fixture(true);
    fixtures.push(f);
    await queueTurns(f.root);
    stage.usageFails = true;
    stage.onTurnRemoved = () => new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
    const result = await runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "resident",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      yieldToUpgrade: async () => true,
    });
    expect(result).toEqual({ status: "busy", reason: "knowledge_cycle_yielded_to_upgrade" });
    expect(stage.removals).toBeLessThan(TURNS);
    expect(await readOwnerTurnStepFailures(f.root)).toMatchObject({
      failures: [{ step: "terminal_skills", code: "usage_state_broken", failures: 1 }],
    });
  });
});

describe("terminal skill observation while another repository waits (ADR-0982)", () => {
  /** Runs a cycle whose clock moves two minutes on with every turn the observation takes. */
  const cycle = async (othersWait: boolean) => {
    const f = await fixture(true);
    fixtures.push(f);
    const now = await queueTurns(f.root);
    await failedEarlier(f.root, now);
    const real = Date.now;
    const clock = vi.spyOn(Date, "now");
    clock.mockImplementation(() => real() + stage.removals * 120_000);
    try {
      const result = await runAutonomousKnowledgeWorker({
        storage: f.storage,
        workerId: "resident",
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
        shouldYield: async () => othersWait,
      });
      return {
        result,
        left: await queuedTerminalSkillTurns(f.root, now),
        failures: await readOwnerTurnStepFailures(f.root),
      };
    } finally {
      clock.mockRestore();
    }
  };

  it("takes five minutes, leaves the rest queued, and goes on", { timeout: 60_000 }, async () => {
    const { result, left, failures } = await cycle(true);
    // Two minutes a turn: the third ends past five minutes.
    expect(stage.removals).toBe(3);
    expect(left).toHaveLength(TURNS - 3);
    expect(result).toMatchObject({ status: "processed" });
    // As for an upgrade, it says nothing of the turns it did not reach.
    expect(failures).toMatchObject({
      failures: [{ step: "terminal_skills", code: "the_last_turn_does_not_read", failures: 1 }],
    });
  });

  it("keeps a failure of its own after the share", { timeout: 60_000 }, async () => {
    stage.usageFails = true;
    const { left, failures } = await cycle(true);
    expect(left).toHaveLength(TURNS - 3);
    expect(failures).toMatchObject({
      failures: [{ step: "terminal_skills", code: "usage_state_broken", failures: 2 }],
    });
  });

  it("drains the queue while nothing waits", { timeout: 60_000 }, async () => {
    const { left, failures } = await cycle(false);
    // First what stayed and what failed, so a failure names it.
    expect(left).toEqual([]);
    expect(failures).toEqual({ status: "read", failures: [] });
    expect(stage.removals).toBe(TURNS);
  });
});

describe("freshness preparation for a waiting upgrade (ADR-0832)", () => {
  it(
    "rejects with the upgrade preemption instead of answering that freshness is unavailable",
    { timeout: 60_000 },
    async () => {
      const f = await fixture(true);
      fixtures.push(f);
      stage.holdFreshnessObservation = true;
      // The worker's last freshness stage has no stage boundary after it, so only the rejection
      // tells the cycle that it yielded; "unavailable" would report a deferral that did not happen.
      const cycle = runDocumentFreshnessCycle({
        context: {
          storage: f.storage,
          provider: "claude",
          executable: f.executable,
          admissionDirectory: f.admissionDirectory,
          signal: new AbortController().signal,
          liveWorkPending: async () => false,
          now: () => new Date(),
          yieldToUpgrade: async () => stage.freshnessScans > 0,
        },
      });
      await expect(cycle).rejects.toSatisfy(isUpgradePreemption);
      expect(stage.freshnessScans).toBeLessThan(200);
    },
  );
  it(
    "yields the cycle when the upgrade arrives during its last freshness stage",
    { timeout: 60_000 },
    async () => {
      const f = await fixture(true);
      fixtures.push(f);
      // No preparation is reserved, so the observation runs in the cycle's last freshness stage.
      stage.freshnessMayRun = true;
      stage.holdFreshnessObservation = true;
      const result = await runAutonomousKnowledgeWorker({
        storage: f.storage,
        workerId: "resident",
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
        yieldToUpgrade: async () => stage.freshnessScans > 0,
        // Convergence gives way before it repeats its first stage; the test is about the stage after it.
        shouldYield: async () => true,
      });
      expect(result).toEqual({
        status: "busy",
        reason: "knowledge_cycle_yielded_to_upgrade",
        comparedRequests: NO_REQUESTED_COMPARISON,
        outcomes: [],
        convergence: expect.objectContaining({ state: expect.any(String) }),
        comparedBacklog: expect.objectContaining({ status: expect.any(String) }),
        backLinks: expect.objectContaining({ status: expect.any(String) }),
      });
      // The observation the upgrade abandoned takes nothing of the round with it.
      expect(await readMaintenanceObservation(f.root, f.storage.manifest.projectId)).toMatchObject({
        source: "worker",
      });
      expect(stage.freshnessScans).toBeGreaterThan(0);
      expect(stage.freshnessScans).toBeLessThan(200);
    },
  );
  it(
    "names a waiting repository when the hold's bound abandons the observation (ADR-0982)",
    { timeout: 60_000 },
    async () => {
      const f = await fixture(true);
      fixtures.push(f);
      await reserveFreshnessPreparation(f.root);
      await reserveFreshnessPreparation(f.root);
      stage.holdFreshnessObservation = true;
      const result = await runAutonomousKnowledgeWorker({
        storage: f.storage,
        workerId: "resident",
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
        shouldYield: async () => true,
        mustYield: async () => false,
        yieldToUpgrade: async () => stage.freshnessScans > 0,
        yieldReason: () => "knowledge_cycle_yielded_to_waiting_repository",
      });
      expect(result).toEqual({
        status: "busy",
        reason: "knowledge_cycle_yielded_to_waiting_repository",
      });
      expect(stage.freshnessScans).toBeLessThan(200);
    },
  );
  it(
    "starts no step once the hold's share is spent, though work in flight may go on (ADR-0982)",
    { timeout: 60_000 },
    async () => {
      const f = await fixture(true);
      fixtures.push(f);
      await reserveFreshnessPreparation(f.root);
      await reserveFreshnessPreparation(f.root);
      const result = await runAutonomousKnowledgeWorker({
        storage: f.storage,
        workerId: "resident",
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
        shouldYield: async () => true,
        mustYield: async () => true,
        yieldToUpgrade: async () => false,
        yieldReason: () => "knowledge_cycle_yielded_to_waiting_repository",
      });
      expect(result).toEqual({
        status: "busy",
        reason: "knowledge_cycle_yielded_to_waiting_repository",
      });
      expect(f.events.list({ limit: 100, types: ["document.freshness.cycle.completed"] })).toEqual(
        [],
      );
    },
  );
  it(
    "abandons the repository observation, records no freshness cycle, and yields the cycle",
    { timeout: 60_000 },
    async () => {
      const f = await fixture(true);
      fixtures.push(f);
      // The third cycle prepares freshness; these two take the first two turns of the schedule.
      await reserveFreshnessPreparation(f.root);
      await reserveFreshnessPreparation(f.root);
      stage.holdFreshnessObservation = true;
      // The upgrade arrives while freshness preparation scans, after every check before it.
      const result = await runAutonomousKnowledgeWorker({
        storage: f.storage,
        workerId: "resident",
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
        yieldToUpgrade: async () => stage.freshnessScans > 0,
      });
      expect(result).toEqual({ status: "busy", reason: "knowledge_cycle_yielded_to_upgrade" });
      expect(stage.freshnessScans).toBeGreaterThan(0);
      expect(stage.freshnessScans).toBeLessThan(200);
      expect(f.events.list({ limit: 100, types: ["document.freshness.cycle.completed"] })).toEqual(
        [],
      );
    },
  );
});

/**
 * In about 16 hours from 2026-12-22T15:00Z, the host log of two repositories with a standing backlog
 * said only `yielded` for freshness, though 27 of its 82 cycles had prepared it.
 */
describe("what a cycle says about its freshness preparation", () => {
  const cycle = (f: Awaited<ReturnType<typeof fixture>>, yieldToUpgrade?: () => Promise<boolean>) =>
    runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "resident",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      shouldYield: async () => true,
      ...(yieldToUpgrade === undefined ? {} : { yieldToUpgrade }),
    });

  it(
    "keeps the completed preparation beside a freshness step that yielded to convergence",
    { timeout: 60_000 },
    async () => {
      const f = await fixture(true);
      fixtures.push(f);
      stage.freshnessMayRun = false;
      const first = await cycle(f);
      expect(first).toMatchObject({ status: "processed", freshness: { status: "yielded" } });
      expect(first).not.toHaveProperty("freshnessPreparation");
      await reserveFreshnessPreparation(f.root);
      expect(await cycle(f)).toMatchObject({
        status: "processed",
        freshness: { status: "yielded" },
        freshnessPreparation: { status: "completed", cycleId: expect.stringMatching(/^kfcy_/) },
      });
    },
  );

  it(
    "keeps it when an upgrade stops the cycle after preparation",
    { timeout: 60_000 },
    async () => {
      const f = await fixture(true);
      fixtures.push(f);
      await reserveFreshnessPreparation(f.root);
      await reserveFreshnessPreparation(f.root);
      const prepared = () =>
        f.events.list({ limit: 100, types: ["document.freshness.cycle.completed"] }).length > 0;
      expect(await cycle(f, async () => prepared())).toMatchObject({
        status: "busy",
        reason: "knowledge_cycle_yielded_to_upgrade",
        freshnessPreparation: { status: "completed" },
      });
    },
  );

  it("keeps it when an upgrade abandons a later stage midway", { timeout: 60_000 }, async () => {
    const f = await fixture(true);
    fixtures.push(f);
    await reserveFreshnessPreparation(f.root);
    await reserveFreshnessPreparation(f.root);
    // Preparation observes freely; the last freshness stage's observation outlasts the upgrade.
    stage.freshnessMayRun = true;
    const prepared = () =>
      f.events.list({ limit: 100, types: ["document.freshness.cycle.completed"] }).length > 0;
    stage.onFreshnessObservation = () => {
      stage.holdFreshnessObservation = prepared();
    };
    const result = await cycle(f, async () => stage.freshnessScans > 0);
    expect(stage.freshnessScans).toBeGreaterThan(0);
    expect(stage.freshnessScans).toBeLessThan(200);
    expect(result).toMatchObject({
      status: "busy",
      reason: "knowledge_cycle_yielded_to_upgrade",
      freshnessPreparation: { status: "completed" },
    });
  });
});
