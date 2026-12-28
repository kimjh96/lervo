import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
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
  /** What another process does to the repository while the first scan runs. */
  meanwhile: null as (() => Promise<unknown>) | null,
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
      const { meanwhile } = scan;
      scan.meanwhile = null;
      await meanwhile?.();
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

const execute = promisify(execFile);
const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  scan.concurrentChanges = 0;
  scan.calls = 0;
  scan.holdAbandonable = false;
  scan.held = 0;
  scan.meanwhile = null;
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

describe("the index beside a running discovery (ADR-1051)", () => {
  /** How often one discovery scans when `prepare` came before it and `meanwhile` during it. */
  async function scansBesideIndexWrite(
    prepare: (path: (name: string) => string) => Promise<unknown>,
    meanwhile?: string[],
  ) {
    const f = await fixture(true);
    fixtures.push(f);
    const path = (name: string) => resolve(f.root, name);
    await prepare(path);
    const indexTime = async () => (await stat(path(".git/index"), { bigint: true })).mtimeNs;
    const before = await indexTime();
    if (meanwhile !== undefined)
      scan.meanwhile = () => execute("git", ["-C", f.root, ...meanwhile]);
    await cycleScopedConvergenceDiscovery(f.root, f.events, f.artifacts)();
    expect(await indexTime(), "the index was written").not.toBe(before);
    return scan.calls;
  }
  const touch = (file: string) => utimes(file, new Date(0), new Date(0));

  it("scans once when another Git command writes down new times", { timeout: 60_000 }, async () => {
    expect(await scansBesideIndexWrite((path) => touch(path("README.md")), ["status"])).toBe(1);
  });

  it("scans once when its own diff writes down new times", { timeout: 60_000 }, async () => {
    expect(
      await scansBesideIndexWrite(async (path) => {
        await touch(path("README.md"));
        // A document modified in the working tree makes the capture ask `git diff HEAD`.
        await appendFile(path("docs/specs/runtime.md"), "\nEdited.\n");
      }),
    ).toBe(1);
  });

  it("scans again when a change is staged meanwhile", { timeout: 60_000 }, async () => {
    expect(
      await scansBesideIndexWrite(
        (path) => appendFile(path("README.md"), "\nEdited.\n"),
        ["add", "README.md"],
      ),
    ).toBe(2);
  });

  // `git status` shows neither: the files leave and return, or stop being compared, by a bit alone.
  it.each([
    [
      "a sparse checkout",
      ["sparse-checkout", "set", "--no-cone", "/*", "!/docs/"],
      ["sparse-checkout", "disable"],
    ],
    [
      "assume-unchanged",
      ["update-index", "--assume-unchanged", "README.md"],
      ["update-index", "--no-assume-unchanged", "README.md"],
    ],
  ])(
    "observes again after %s is set and after it is undone",
    { timeout: 60_000 },
    async (_, set, undo) => {
      const f = await fixture(true);
      fixtures.push(f);
      const scans: number[] = [];
      for (const change of [[], [], set, undo]) {
        if (change.length > 0) await execute("git", ["-C", f.root, ...change]);
        scan.calls = 0;
        await cycleScopedConvergenceDiscovery(f.root, f.events, f.artifacts)();
        scans.push(scan.calls);
      }
      expect(scans).toEqual([1, 0, 1, 1]);
    },
  );

  it(
    "observes again after a file outside a sparse checkout is put back and removed by hand",
    { timeout: 60_000 },
    async () => {
      const f = await fixture(true);
      fixtures.push(f);
      const file = resolve(f.root, "docs/specs/runtime.md");
      const content = await readFile(file);
      await execute("git", ["-C", f.root, "sparse-checkout", "set", "--no-cone", "/*", "!/docs/"]);
      const scans: number[] = [];
      for (const change of [
        () => Promise.resolve(),
        () => Promise.resolve(),
        () => mkdir(dirname(file), { recursive: true }).then(() => writeFile(file, content)),
        () => rm(file),
      ]) {
        await change();
        scan.calls = 0;
        await cycleScopedConvergenceDiscovery(f.root, f.events, f.artifacts)();
        scans.push(scan.calls);
      }
      expect(scans).toEqual([1, 0, 1, 1]);
    },
  );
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
