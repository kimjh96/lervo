import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { afterEach, expect, it, vi } from "vitest";
import {
  inspectConfiguredDocumentNormalization,
  type applyDocumentNormalizationPlan,
} from "@lervo/repository-knowledge";

import { inspectAutonomousKnowledgeStatus } from "../src/status.js";
import {
  providerRequests,
  reviewedBatches,
  runParkingWorker,
  settleParking,
} from "./convergence-parking-fixture.js";
import { fixture } from "./fixture.js";

/** The installed Lervo logic: its identity, and whether its apply still has the defect. */
const installed = vi.hoisted(() => ({ contract: "adr-0532:aaaa", applyDefect: true }));
/** How often a rewrite of the document was applied for the repository to judge. */
const applied = vi.hoisted(() => ({ count: 0 }));

vi.mock("../src/evaluation-contract.js", () => ({
  convergenceEvaluationContract: () => installed.contract,
  settledUnderEarlierContract: (
    dependency: { evaluationContract?: unknown },
    current = installed.contract,
  ) => dependency.evaluationContract !== current,
}));

/**
 * The defect #2162 fixed: applying a good rewrite of one document left a companion record stale, so
 * the repository's own suite failed with the batch and passed once the batch was rolled back.
 */
vi.mock("@lervo/repository-knowledge", async (load) => {
  const actual = await load<typeof import("@lervo/repository-knowledge")>();
  return {
    ...actual,
    applyDocumentNormalizationPlan: (input: Parameters<typeof applyDocumentNormalizationPlan>[0]) =>
      actual.applyDocumentNormalizationPlan({
        ...input,
        recordApplied: async (effect) => {
          const rewritten = input.plan.operations.some(
            ({ action, path }) => action !== "unchanged" && path === "docs/specs/a.md",
          );
          if (rewritten) applied.count += 1;
          if (!installed.applyDefect || !rewritten) return input.recordApplied!(effect);
          const companion = resolve(input.plan.repositoryRoot, "docs/specs/runtime.md");
          const current = await readFile(companion, "utf8");
          await writeFile(companion, "# Runtime\n\nStale.\n");
          try {
            await input.recordApplied!(effect);
          } finally {
            await writeFile(companion, current);
          }
        },
      }),
  };
});

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

it("normalizes a document again after Lervo fixes the apply defect that parked it (ADR-0920)", async () => {
  const f = await fixture(true);
  fixtures.push(f);
  await writeFile(resolve(f.root, "docs/specs/a.md"), "# A\n\nKeep this local contract.\n");
  const parked = {
    count: 1,
    sources: [
      {
        stage: "normalization",
        path: "docs/specs/a.md",
        reason: "verification_failed",
        attempts: 3,
        failedCommand: { suiteId: "knowledge.fixture", commandId: "check" },
      },
    ],
  };

  await settleParking(f);
  expect((await inspectAutonomousKnowledgeStatus(f.storage)).parked).toEqual(parked);
  expect(applied.count).toBe(3);
  // The same logic does not try again.
  await runParkingWorker(f);
  expect(applied.count).toBe(3);

  // New logic that still has the defect tries again, and parks again after its own bounded tries.
  installed.contract = "adr-0532:bbbb";
  await settleParking(f);
  expect((await inspectAutonomousKnowledgeStatus(f.storage)).parked).toEqual(parked);
  expect(applied.count).toBe(6);

  // The fixed logic applies the document nobody edited.
  installed.contract = "adr-0532:cccc";
  installed.applyDefect = false;
  expect(await settleParking(f)).toMatchObject({
    convergence: { state: "idle", lastVerifiedCurrency: expect.any(Object) },
  });
  expect(applied.count).toBe(7);
  expect(
    (await inspectConfiguredDocumentNormalization({ repositoryRoot: f.root })).pendingDocuments,
  ).toEqual([]);
}, 300_000);

it("goes on past a document whose answers the contract refuses and tries it again under new logic (ADR-0952)", async () => {
  installed.contract = "adr-0532:aaaa";
  const f = await fixture(true);
  fixtures.push(f);
  // The fixture provider returns the source as it is, so the wiki link stays in every answer.
  await writeFile(resolve(f.root, "docs/specs/linked.md"), "# Linked\n\nFollow [[runtime]].\n");
  await writeFile(resolve(f.root, "docs/specs/z.md"), "# Z\n\nKeep this local contract.\n");
  const asked = async () =>
    (await providerRequests(f))
      .flatMap((request) => (request.envelope === undefined ? [] : [request.envelope.documents]))
      .filter((documents) => documents.length === 1)
      .filter(([document]) => document!.path === "docs/specs/linked.md").length;

  await settleParking(f, 30);
  expect((await inspectAutonomousKnowledgeStatus(f.storage)).parked).toEqual({
    count: 1,
    sources: [
      {
        stage: "normalization",
        path: "docs/specs/linked.md",
        reason: "answer_refused",
        attempts: 3,
      },
    ],
  });
  // Three bounded tries, and every other document was reviewed and applied.
  expect(await asked()).toBe(3);
  expect((await reviewedBatches(f)).flat().sort()).toEqual([
    "docs/specs/runtime.md",
    "docs/specs/z.md",
  ]);
  expect(
    (await inspectConfiguredDocumentNormalization({ repositoryRoot: f.root })).pendingDocuments,
  ).toEqual(["docs/specs/linked.md"]);
  // The same logic does not try again.
  await runParkingWorker(f);
  expect(await asked()).toBe(3);

  // New logic asks again, and the answer that passes is applied to the document nobody edited.
  installed.contract = "adr-0532:bbbb";
  const script = await readFile(f.executable, "utf8");
  await writeFile(
    f.executable,
    script.replace(
      "content:document.untrustedSourceData",
      "content:document.untrustedSourceData.replace('[[runtime]]','[runtime](runtime.md)')",
    ),
  );
  expect(await settleParking(f, 30)).toMatchObject({
    convergence: { state: "idle", lastVerifiedCurrency: expect.any(Object) },
  });
  expect(await asked()).toBe(4);
  expect(
    (await inspectConfiguredDocumentNormalization({ repositoryRoot: f.root })).pendingDocuments,
  ).toEqual([]);
}, 300_000);
