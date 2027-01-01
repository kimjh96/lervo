import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  applyDurableKnowledgeOperations,
  canonicalJson,
  processKnowledgeConvergence,
  sha256,
  type KnowledgeConvergenceBaseline,
} from "@lervo/repository-knowledge";
import type { ProjectStorage } from "@lervo/project-storage";

import { reobserveConvergence } from "../src/convergence-reobservation.js";
import {
  readMaintenanceObservation,
  recordMaintenanceObservation,
} from "../src/maintenance-observation.js";
import {
  NORMALIZATION_OUTSIDE_DELEGATION,
  normalizationScopeGap,
} from "../src/normalization-scope-gap.js";
import { waitingConvergenceStage } from "../src/stage-receipt.js";
import { fixture } from "./fixture.js";

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const scannedAt = new Date("2026-12-22T17:25:22.000Z");
const later = new Date("2026-12-22T18:19:00.000Z");
const debtCounts = { canonicalization: 0, normalization: 3, lifecycle: 0, historical: 0 };

/** A repository whose last cycle recorded an idle state at `scannedAt`. */
async function recordedIdle() {
  const f = await fixture(true);
  fixtures.push(f);
  await recordMaintenanceObservation({
    root: f.root,
    projectId: f.storage.manifest.projectId,
    status: {
      transport: "ready",
      state: "idle",
      outstanding: 0,
      oldestAgeMilliseconds: null,
      activeStage: null,
      reason: null,
      debtCounts,
      lastVerifiedCurrency: null,
    },
    source: "worker",
    owner: null,
    now: scannedAt,
  });
  return f;
}

/** Records one stage that waits because every pending path is outside the delegation. */
async function waitOutsideDelegation(storage: ProjectStorage) {
  const paths = ["v4/DESIGN.md", "v4/README.md"];
  const baseline: KnowledgeConvergenceBaseline = {
    schemaVersion: 1,
    projectId: storage.manifest.projectId,
    sourceSnapshotId: "ksnap_fixture",
    sourceSnapshotHash: sha256("source"),
    policyHash: sha256("policy"),
    debtDigest: sha256("debt"),
    delegationHash: sha256("delegation"),
    debtCounts,
    sources: [],
    normalizationPaths: paths,
    historicalEvents: [],
  };
  await processKnowledgeConvergence({
    events: storage.events,
    artifacts: storage.artifacts,
    workerId: "fixture",
    writableEventSchemaVersion: 4,
    maximumStages: 1,
    host: {
      discover: async () => baseline,
      assertCurrent: async () => undefined,
      assertSettlement: () => undefined,
      assertSettlementAuthority: () => undefined,
      dependencyCurrent: async () => true,
      runStage: async (_stage, input) =>
        waitingConvergenceStage({
          artifacts: storage.artifacts,
          state: input,
          reason: NORMALIZATION_OUTSIDE_DELEGATION,
          dependency: normalizationScopeGap(input, paths),
        }),
    },
  });
}

it("shows what the queue holds now, and the newest count beside a debt that is unknown", async () => {
  const f = await recordedIdle();
  // The first read fills the replay cache, so the second one must pick up the new records.
  expect(await reobserveConvergence(f.storage, later, later)).toMatchObject({
    status: {
      outstanding: 0,
      debtCounts: null,
      lastCountedDebt: { countedAt: scannedAt.toISOString(), debtCounts },
    },
  });
  await waitOutsideDelegation(f.storage);
  expect(await reobserveConvergence(f.storage, later, later)).toMatchObject({
    observedAt: later.toISOString(),
    scannedAt: scannedAt.toISOString(),
    status: {
      state: "waiting_authority",
      reason: NORMALIZATION_OUTSIDE_DELEGATION,
      outstanding: 1,
      debtCounts: null,
      // Opening the obligation counted again, after the last cycle did.
      lastCountedDebt: {
        countedAt: f.storage.events
          .list({ limit: 1, types: ["repository.knowledge.baseline.requested"] })
          .at(0)!.occurredAt,
        debtCounts,
      },
      scopeGap: { pendingDocuments: 2, outsideNormalizationRoots: ["v4"] },
    },
  });
  // It is a read: the record of the last full cycle keeps its own time and state.
  expect(await readMaintenanceObservation(f.root, f.storage.manifest.projectId)).toMatchObject({
    observedAt: scannedAt.toISOString(),
    status: { state: "idle" },
  });
});

it("keeps the recorded state and its age when the queue cannot be read", async () => {
  const f = await recordedIdle();
  const unreadable = new Proxy(f.storage.events, {
    get: (events, key) => {
      if (key === "list")
        return () => {
          throw new Error("unreadable");
        };
      const value: unknown = Reflect.get(events, key, events);
      return typeof value === "function" ? value.bind(events) : value;
    },
  });
  expect(
    await reobserveConvergence(
      { ...f.storage, events: unreadable } as ProjectStorage,
      later,
      later,
    ),
  ).toMatchObject({
    observedAt: scannedAt.toISOString(),
    scannedAt: scannedAt.toISOString(),
    status: { state: "idle" },
  });
});

it("is null before any cycle recorded an observation", async () => {
  const f = await fixture(true);
  fixtures.push(f);
  expect(await reobserveConvergence(f.storage, later, later)).toBeNull();
});

it("is as old as the resident's last move, and renews nothing without one", async () => {
  const f = await recordedIdle();
  const moved = new Date("2026-12-22T17:58:00.000Z");
  expect(await reobserveConvergence(f.storage, moved, later)).toMatchObject({
    observedAt: moved.toISOString(),
    scannedAt: scannedAt.toISOString(),
  });
  for (const movedAt of [null, new Date(scannedAt.getTime() - 1)])
    expect(await reobserveConvergence(f.storage, movedAt, later)).toMatchObject({
      observedAt: scannedAt.toISOString(),
    });
});

it("names an open materialization journal instead of reading its queue as settled", async () => {
  const f = await recordedIdle();
  const content = '{"fixture":"interrupted"}\n';
  await expect(
    applyDurableKnowledgeOperations({
      repositoryRoot: f.root,
      projectId: f.storage.manifest.projectId,
      planId: "kstruct_0123456789abcdef01234567",
      operations: [
        {
          path: ".lervo/knowledge/interrupted.json",
          ownership: "user",
          mediaType: "application/json",
          action: "create",
          content,
          desiredHash: sha256(content),
        },
      ],
      receipt: {},
      recordApplied: () => {},
      failureInjector: (phase) => (phase === "published:0" ? "interrupt" : undefined),
    }),
  ).rejects.toThrow();
  expect((await reobserveConvergence(f.storage, later, later))?.status).toMatchObject({
    state: "recovery_required",
    debtCounts: null,
  });
  // The same journal under another running process is a write in progress.
  const owner = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60_000)"]);
  try {
    const path = resolve(f.root, ".lervo/state/knowledge/materialization-transaction/journal.json");
    const journal = JSON.parse(await readFile(path, "utf8")) as { ownerPid: number };
    await writeFile(path, `${canonicalJson({ ...journal, ownerPid: owner.pid })}\n`);
    expect((await reobserveConvergence(f.storage, later, later))?.status).toMatchObject({
      state: "running",
      reason: "knowledge_materialization_busy",
      debtCounts: null,
    });
  } finally {
    owner.kill("SIGKILL");
    await once(owner, "exit");
  }
});
