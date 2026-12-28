import { randomUUID } from "node:crypto";
import { appendFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RepositoryKnowledgeError } from "@lervo/repository-knowledge";

import { cycleScopedConvergenceDiscovery } from "../src/baseline.js";
import { RETAINED_OBSERVATION_MAXIMUM_AGE_MILLISECONDS } from "../src/repository-observation-retention.js";
import { isUpgradePreemption } from "../src/upgrade-preemption.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture, NO_REQUESTED_COMPARISON } from "./fixture.js";

const scan = vi.hoisted(() => ({
  concurrentChanges: 0,
  calls: 0,
  /** Holds a scan that can be abandoned until it is, as a long scan under Background QoS. */
  holdAbandonable: false,
  held: 0,
  /** Runs once, right after the next normalization inspection of a discovery. */
  afterNormalization: undefined as (() => Promise<void>) | undefined,
}));

vi.mock("@lervo/repository-knowledge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lervo/repository-knowledge")>();
  return {
    ...actual,
    scanCompleteConfiguredRepositoryKnowledge: async (
      ...args: Parameters<typeof actual.scanCompleteConfiguredRepositoryKnowledge>
    ) => {
      scan.calls += 1;
      const signal = args[1]?.signal;
      if (scan.holdAbandonable && signal !== undefined) {
        scan.held += 1;
        await new Promise((resolveAbort) =>
          signal.addEventListener("abort", resolveAbort, { once: true }),
        );
      }
      if (scan.concurrentChanges > 0) {
        scan.concurrentChanges -= 1;
        throw new actual.RepositoryKnowledgeError(
          "source_bytes_changed",
          "The repository revision changed during the scan.",
        );
      }
      return actual.scanCompleteConfiguredRepositoryKnowledge(...args);
    },
    inspectConfiguredDocumentNormalization: async (
      ...args: Parameters<typeof actual.inspectConfiguredDocumentNormalization>
    ) => {
      const inspected = await actual.inspectConfiguredDocumentNormalization(...args);
      const change = scan.afterNormalization;
      scan.afterNormalization = undefined;
      await change?.();
      return inspected;
    },
  };
});

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  scan.concurrentChanges = 0;
  scan.calls = 0;
  scan.holdAbandonable = false;
  scan.held = 0;
  scan.afterNormalization = undefined;
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

it("retries a discovery that a concurrent commit invalidated", { timeout: 60_000 }, async () => {
  const f = await fixture(true);
  fixtures.push(f);
  scan.concurrentChanges = 2;
  const baseline = await cycleScopedConvergenceDiscovery(f.root, f.events, f.artifacts)();
  expect(baseline.sourceSnapshotHash).toMatch(/^sha256:[a-f0-9]{64}$/u);
  expect(scan.concurrentChanges).toBe(0);
});

it("observes again when a document changes after the capture", { timeout: 60_000 }, async () => {
  const f = await fixture(true);
  fixtures.push(f);
  const discover = (now: () => number) =>
    cycleScopedConvergenceDiscovery(f.root, f.events, f.artifacts, now)();
  // The capture is over by now, so only the closing fence can tell that these bytes moved.
  scan.afterNormalization = () =>
    appendFile(resolve(f.root, "docs/specs/runtime.md"), "\nAn edit during the discovery.\n");
  const discovered = await discover(Date.now);
  expect(scan.afterNormalization).toBeUndefined();
  expect(scan.calls).toBe(2);
  // Past the retention bound nothing is reused, so this reads the edited repository alone.
  const later = await discover(() => Date.now() + RETAINED_OBSERVATION_MAXIMUM_AGE_MILLISECONDS);
  expect(discovered.sourceSnapshotHash).toBe(later.sourceSnapshotHash);
  expect(scan.calls).toBe(3);
});

it("stops retrying after a bounded number of concurrent changes", { timeout: 60_000 }, async () => {
  const f = await fixture(true);
  fixtures.push(f);
  scan.concurrentChanges = 5;
  await expect(
    cycleScopedConvergenceDiscovery(f.root, f.events, f.artifacts)(),
  ).rejects.toBeInstanceOf(RepositoryKnowledgeError);
  // Three attempts were made; the remaining simulated changes were never consumed.
  expect(scan.concurrentChanges).toBe(2);
});

it(
  "reuses the repository observation across appended events that change no repository byte",
  { timeout: 60_000 },
  async () => {
    const f = await fixture(true);
    fixtures.push(f);
    const discover = cycleScopedConvergenceDiscovery(f.root, f.events, f.artifacts);
    await discover();
    const afterFirst = scan.calls;
    const append = (type: string, payload: Record<string, unknown>) =>
      f.events.append({
        eventId: `evt_${randomUUID().replaceAll("-", "")}`,
        projectId: f.storage.manifest.projectId,
        runId: `run_${randomUUID().replaceAll("-", "")}`,
        sessionId: `ses_${randomUUID().replaceAll("-", "")}`,
        occurredAt: new Date().toISOString(),
        actor: { kind: "system" },
        schemaVersion: 4,
        policyVersion: `sha256:${"0".repeat(64)}`,
        type,
        payload,
      } as never);
    // A stage handoff changes the event head but no repository byte.
    append("knowledge.integration_target.absorbed", {
      previousTarget: "a".repeat(40),
      mergeBase: "b".repeat(40),
      newTarget: "c".repeat(40),
      absorbedPathCount: 1,
      droppedPathCount: 0,
      pathSetHash: `sha256:${"d".repeat(64)}`,
      occurredAt: new Date().toISOString(),
    });
    await discover();
    expect(scan.calls).toBe(afterFirst);
  },
);

describe("repository observation kept across cycles (ADR-0715)", () => {
  it(
    "lets the next cycle reuse the observation while the repository fence holds",
    {
      timeout: 60_000,
    },
    async () => {
      const f = await fixture(true);
      fixtures.push(f);
      await cycleScopedConvergenceDiscovery(f.root, f.events, f.artifacts)();
      const afterFirst = scan.calls;
      // A new discovery is a new cycle; the team's events change no repository byte.
      const baseline = await cycleScopedConvergenceDiscovery(f.root, f.events, f.artifacts)();
      expect(scan.calls).toBe(afterFirst);
      expect(baseline.sourceSnapshotHash).toMatch(/^sha256:[a-f0-9]{64}$/u);
    },
  );

  it(
    "observes again in a later cycle after a repository edit",
    {
      timeout: 60_000,
    },
    async () => {
      const f = await fixture(true);
      fixtures.push(f);
      const first = await cycleScopedConvergenceDiscovery(f.root, f.events, f.artifacts)();
      const afterFirst = scan.calls;
      await appendFile(resolve(f.root, "docs/specs/runtime.md"), "\nAn edit between cycles.\n");
      const second = await cycleScopedConvergenceDiscovery(f.root, f.events, f.artifacts)();
      expect(scan.calls).toBeGreaterThan(afterFirst);
      expect(second.sourceSnapshotHash).not.toBe(first.sourceSnapshotHash);
    },
  );

  it(
    "observes again once the kept observation reaches the retention bound",
    {
      timeout: 60_000,
    },
    async () => {
      const f = await fixture(true);
      fixtures.push(f);
      const startedAt = Date.now();
      await cycleScopedConvergenceDiscovery(f.root, f.events, f.artifacts, () => startedAt)();
      const afterFirst = scan.calls;
      const at = (offset: number) =>
        cycleScopedConvergenceDiscovery(f.root, f.events, f.artifacts, () => startedAt + offset)();
      await at(RETAINED_OBSERVATION_MAXIMUM_AGE_MILLISECONDS - 1);
      expect(scan.calls).toBe(afterFirst);
      await at(RETAINED_OBSERVATION_MAXIMUM_AGE_MILLISECONDS);
      expect(scan.calls).toBeGreaterThan(afterFirst);
    },
  );
});

describe("discovery for a waiting upgrade (ADR-0825)", () => {
  it(
    "abandons a repository observation in flight and keeps nothing of it",
    { timeout: 60_000 },
    async () => {
      const f = await fixture(true);
      fixtures.push(f);
      scan.holdAbandonable = true;
      const abandoned = cycleScopedConvergenceDiscovery(f.root, f.events, f.artifacts, Date.now, {
        yieldToUpgrade: async () => scan.held > 0,
      })();
      await expect(abandoned).rejects.toSatisfy(isUpgradePreemption);
      expect(scan.held).toBe(1);
      scan.holdAbandonable = false;
      const afterAbandoned = scan.calls;
      // The abandoned observation was not retained, so the next cycle observes the repository.
      await cycleScopedConvergenceDiscovery(f.root, f.events, f.artifacts)();
      expect(scan.calls).toBe(afterAbandoned + 1);
    },
  );

  it(
    "ends the resident cycle as yielded to the upgrade instead of failing it",
    { timeout: 120_000 },
    async () => {
      const f = await fixture(true);
      fixtures.push(f);
      scan.holdAbandonable = true;
      // The upgrade arrives while convergence discovery scans, after every boundary check before it.
      const result = await runAutonomousKnowledgeWorker({
        storage: f.storage,
        workerId: "resident",
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
        yieldToUpgrade: async () => scan.held > 0,
      });
      expect(scan.held).toBe(1);
      expect(result).toEqual({
        status: "busy",
        reason: "knowledge_cycle_yielded_to_upgrade",
        comparedRequests: NO_REQUESTED_COMPARISON,
        outcomes: [],
      });
    },
  );
});
