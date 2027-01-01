import { rm } from "node:fs/promises";

import type { KnowledgeConvergenceStatus } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  readMaintenanceObservation,
  recordMaintenanceObservation,
} from "../src/maintenance-observation.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture } from "./fixture.js";

// An upgrade abandons a scan only while the scan runs, so on a small repository it depends on the
// load whether it does. Here the scan of a named turn is abandoned before it reads, every time.
const abandoned = vi.hoisted(() => ({ scan: 0, scans: 0 }));
vi.mock("../src/upgrade-preemption.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/upgrade-preemption.js")>();
  return {
    ...actual,
    observeUnlessUpgradeWaits: async (
      ...[source, observe]: Parameters<typeof actual.observeUnlessUpgradeWaits>
    ) => {
      abandoned.scans += 1;
      if (abandoned.scans === abandoned.scan) throw actual.upgradePreemptionError();
      return actual.observeUnlessUpgradeWaits(source, observe);
    },
  };
});

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
beforeEach(() => {
  abandoned.scan = 0;
  abandoned.scans = 0;
});
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

/** One cycle whose `scan`-th repository scan an upgrade abandons; from then on the upgrade waits. */
async function cycleAbandonedAt(scan: number, earlier?: KnowledgeConvergenceStatus) {
  const f = await fixture(true);
  fixtures.push(f);
  const observation = () => readMaintenanceObservation(f.root, f.storage.manifest.projectId);
  if (earlier !== undefined)
    await recordMaintenanceObservation({
      root: f.root,
      projectId: f.storage.manifest.projectId,
      status: earlier,
      source: "worker",
      owner: null,
      now: new Date("2026-12-01T00:00:00.000Z"),
    });
  const before = await observation();
  abandoned.scan = scan;
  const result = await runAutonomousKnowledgeWorker({
    storage: f.storage,
    workerId: "resident",
    provider: "claude",
    executable: f.executable,
    admissionDirectory: f.admissionDirectory,
    maximumStages: 1,
    yieldToUpgrade: async () => abandoned.scans >= scan,
  });
  const stages = f.events
    .list({ limit: 1_000, types: ["repository.knowledge.stage.recorded"] })
    .filter((event) => event.payload.state !== "queued").length;
  return { result, stages, before, after: await observation() };
}

const yielded = {
  status: "busy",
  reason: "knowledge_cycle_yielded_to_upgrade",
  outcomes: [],
};

it(
  "says where convergence stands when an upgrade abandons the scan after its stages, with the debt unknown",
  { timeout: 120_000 },
  async () => {
    const { result, stages, after } = await cycleAbandonedAt(2);
    expect(stages).toBe(1);
    expect(result).toEqual({
      ...yielded,
      convergence: expect.objectContaining({
        state: "queued",
        outstanding: 1,
        debtCounts: null,
      }),
    });
    expect(after).toMatchObject({
      source: "worker",
      status: { state: "queued", outstanding: 1, debtCounts: null },
    });
  },
);

it(
  "says the debt is unknown beside the last count and its time when an upgrade abandons the opening scan, and records nothing",
  { timeout: 120_000 },
  async () => {
    const earlier: KnowledgeConvergenceStatus = {
      transport: "ready",
      state: "waiting_authority",
      outstanding: 1,
      oldestAgeMilliseconds: 5,
      activeStage: "assessment",
      reason: "provider_not_admitted",
      debtCounts: { canonicalization: 1, normalization: 2, lifecycle: 3, historical: 4 },
      lastVerifiedCurrency: null,
    };
    const { result, stages, before, after } = await cycleAbandonedAt(1, earlier);
    expect(stages).toBe(0);
    expect(result).toEqual({
      ...yielded,
      convergence: {
        ...earlier,
        debtCounts: null,
        lastCountedDebt: {
          countedAt: "2026-12-01T00:00:00.000Z",
          debtCounts: earlier.debtCounts,
        },
      },
      convergenceObservedAt: "2026-12-01T00:00:00.000Z",
    });
    expect(after).toEqual(before);
  },
);

it(
  "claims nothing of convergence when the opening scan is abandoned and nothing was observed before",
  { timeout: 120_000 },
  async () => {
    const { result, after } = await cycleAbandonedAt(1);
    expect(result).toEqual(yielded);
    expect(after).toBeNull();
  },
);
