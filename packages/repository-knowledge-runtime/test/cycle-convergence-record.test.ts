import { rm } from "node:fs/promises";

import {
  applyDurableKnowledgeOperations,
  sha256,
  type KnowledgeConvergenceStatus,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { runConvergenceTurn } from "../src/convergence-turn.js";
import { prepareDocumentFreshness } from "../src/freshness-preparation.js";
import type { DocumentFreshnessCycleResult } from "../src/freshness-stage.js";
import { readMaintenanceObservation } from "../src/maintenance-observation.js";
import { withStopCauseStatus } from "../src/stage-failure-cause.js";
import type { KnowledgeWorkerCycleInput } from "../src/worker-cycle-contract.js";
import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import { fixture } from "./fixture.js";
import { makePreparationDue } from "./preparation-due.js";

// ADR-1036: every way a cycle learns where convergence stands records it. The steps are ports here,
// so each case decides what its step found; the recording and the observation are the real ones.
vi.mock("../src/convergence-turn.js", () => ({ runConvergenceTurn: vi.fn() }));
vi.mock("../src/freshness-preparation.js", () => ({ prepareDocumentFreshness: vi.fn() }));
vi.mock("../src/stage-failure-cause.js", () => ({ withStopCauseStatus: vi.fn() }));

const stopped: KnowledgeConvergenceStatus = {
  transport: "ready",
  state: "attention_required",
  outstanding: 1,
  oldestAgeMilliseconds: null,
  activeStage: null,
  reason: "knowledge_apply_failed",
  debtCounts: null,
  lastVerifiedCurrency: null,
};

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
beforeEach(() => {
  vi.mocked(runConvergenceTurn).mockReset().mockResolvedValue(stopped);
  vi.mocked(prepareDocumentFreshness).mockReset().mockResolvedValue({ status: "unchanged" });
  vi.mocked(withStopCauseStatus)
    .mockReset()
    .mockImplementation(async (_storage, status) => status);
});
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

async function repository() {
  const f = await fixture(true);
  fixtures.push(f);
  return {
    root: f.root,
    cycle: (hold: Pick<KnowledgeWorkerCycleInput, "beginAsking"> = {}) =>
      runAutonomousKnowledgeWorker({
        ...hold,
        storage: f.storage,
        workerId: "resident",
        provider: "claude",
        executable: f.executable,
        admissionDirectory: f.admissionDirectory,
      }),
    recorded: () => readMaintenanceObservation(f.root, f.storage.manifest.projectId),
    /** Leaves the journal of an apply that stopped halfway, which only the owner command resolves. */
    interruptApply: async () => {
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
    },
  };
}

const recovery = { state: "recovery_required", reason: "knowledge_recovery_required" };

it("records the recovery an interrupted apply needs before the cycle starts", async () => {
  const { cycle, recorded, interruptApply } = await repository();
  await interruptApply();
  expect(await cycle()).toMatchObject({ status: "processed", convergence: recovery });
  expect(runConvergenceTurn).not.toHaveBeenCalled();
  expect(await recorded()).toMatchObject({ source: "worker", status: recovery });
});

it("records the recovery an apply interrupted during convergence needs", async () => {
  const { cycle, recorded, interruptApply } = await repository();
  vi.mocked(runConvergenceTurn).mockImplementation(async () => {
    await interruptApply();
    throw Object.assign(new Error("interrupted"), { code: "knowledge_recovery_required" });
  });
  expect(await cycle()).toMatchObject({ status: "processed", convergence: recovery });
  expect(await recorded()).toMatchObject({ source: "worker", status: recovery });
});

it("records the debt it inspected when freshness preparation was the cycle's work", async () => {
  const { cycle, recorded, root } = await repository();
  await makePreparationDue(root);
  vi.mocked(prepareDocumentFreshness).mockResolvedValue({
    status: "completed",
    candidateCount: 1,
    verifiedCount: 0,
    deferred: null,
  } as DocumentFreshnessCycleResult);
  const result = await cycle();
  if (result.status !== "processed") return expect.unreachable(result.status);
  expect(runConvergenceTurn).not.toHaveBeenCalled();
  expect(await recorded()).toMatchObject({
    source: "worker",
    status: { state: result.convergence.state, reason: result.convergence.reason },
  });
});

it("gives freshness preparation the time its questions have of their own (ADR-1205)", async () => {
  const { cycle, root } = await repository();
  await makePreparationDue(root);
  const beginAsking = () => () => undefined;
  await cycle({ beginAsking });
  expect(vi.mocked(prepareDocumentFreshness).mock.calls[0]![2].beginAsking).toBe(beginAsking);
});

it("records why convergence stopped", async () => {
  const { cycle, recorded } = await repository();
  const failureCause = { code: "ENOSPC", name: "Error" };
  vi.mocked(withStopCauseStatus).mockImplementation(async (_storage, status) => ({
    ...status,
    failureCause,
  }));
  expect(await cycle()).toMatchObject({ status: "processed", convergence: stopped });
  expect(await recorded()).toMatchObject({
    status: { state: stopped.state, reason: stopped.reason, failureCause },
  });
});

it("fails the cycle with the error that kept it from reading why convergence stopped", async () => {
  const { cycle, recorded } = await repository();
  const unreadable = new Error("event store unreadable");
  vi.mocked(withStopCauseStatus).mockRejectedValue(unreadable);
  await expect(cycle()).rejects.toBe(unreadable);
  expect(await recorded()).toBeNull();
});
