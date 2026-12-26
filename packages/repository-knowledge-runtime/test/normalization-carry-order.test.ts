// ADR-0992, end to end: a finished batch is reviewed although another document changed meanwhile.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { inspectConfiguredDocumentNormalization } from "@lervo/repository-knowledge";
import type { KnowledgeConvergenceInput } from "@lervo/repository-knowledge";
import { expect, it, onTestFinished } from "vitest";

import { runAutonomousKnowledgeWorker } from "../src/worker.js";
import {
  allEvents,
  casJson,
  providerRequests,
  reviewedBatches,
  settleParking,
} from "./convergence-parking-fixture.js";
import { fixture } from "./fixture.js";

type Fixture = Awaited<ReturnType<typeof fixture>>;
const WAITING = "docs/specs/runtime.md";
const SECOND = "docs/specs/second.md";
const REVIEW = "independent_normalization_review";

async function repository(): Promise<Fixture> {
  const f = await fixture(true);
  onTestFinished(async () => {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  await mkdir(resolve(f.root, "src"));
  await edit(f, 0);
  return f;
}

/** Changes a source that has nothing to do with the document waiting for its rewrite. */
async function edit(f: Fixture, revision: number) {
  await writeFile(resolve(f.root, "src/one.ts"), `export const one = ${revision};\n`);
}

/** Every review call fails from now on, as it does when it runs out of time. */
async function failReviews(f: Fixture) {
  const script = await readFile(f.executable, "utf8");
  const broken = script.replace(
    "if(request.envelope){",
    `if(request.task===${JSON.stringify(REVIEW)})process.exit(1);$&`,
  );
  expect(broken).not.toBe(script);
  await writeFile(f.executable, broken);
}

/** How often each finished batch had been taken over, in the order the batches were recorded. */
async function takenOver(f: Fixture) {
  const generated = allEvents(f.storage.events).filter(
    (event) =>
      event.type === "repository.knowledge.stage.recorded" &&
      event.payload.stage === "normalization_generation" &&
      event.payload.state === "current",
  );
  const results = await Promise.all(
    generated.map(({ payload }) =>
      casJson<KnowledgeConvergenceInput>(f.artifacts, payload.resultArtifactHash),
    ),
  );
  return results.flatMap(({ stageData }) => {
    const batch = stageData.normalizationBatch as { carriedTurns?: number } | null | undefined;
    return batch ? [batch.carriedTurns ?? 0] : [];
  });
}

/** The calls that assessed, rewrote, or reviewed documents, in call order. */
async function calls(f: Fixture) {
  return (await providerRequests(f)).flatMap((request) => {
    if (request.envelope !== undefined)
      return request.envelope.documents.some(({ path }) => path === WAITING || path === SECOND)
        ? ["rewrite"]
        : [];
    if (request.task === "canonical_baseline_assessment") return ["assess"];
    return request.task === REVIEW ? ["review"] : [];
  });
}

/** Runs the real worker one provider call at a time until it made `count` calls of one kind. */
async function runUntil(f: Fixture, call: string, count: number) {
  for (let cycle = 0; cycle < 16; cycle++) {
    await runAutonomousKnowledgeWorker({
      storage: f.storage,
      workerId: "parking",
      provider: "claude",
      executable: f.executable,
      admissionDirectory: f.admissionDirectory,
      maximumProviderCallsPerTurn: 1,
      shouldYield: async () => true,
    });
    if ((await calls(f)).filter((entry) => entry === call).length >= count) return;
  }
  throw new Error(`The worker made fewer than ${count} calls of ${call}.`);
}

it("reviews and applies a finished batch before assessing what changed after it", async () => {
  const f = await repository();
  await runUntil(f, "rewrite", 1);
  expect(await calls(f)).toEqual(["assess", "rewrite"]);
  await edit(f, 1);
  expect(await settleParking(f)).toMatchObject({
    convergence: { state: "idle", lastVerifiedCurrency: expect.any(Object) },
  });
  // One rewrite serves both obligations, and its review comes before the second assessment.
  expect(await calls(f)).toEqual(["assess", "rewrite", "review", "assess"]);
  expect(await reviewedBatches(f)).toEqual([[WAITING]]);
  expect(await takenOver(f)).toEqual([0, 1]);
  expect(
    allEvents(f.storage.events).filter(
      (event) =>
        event.type === "knowledge.materialization.applied" &&
        event.payload.operation === "normalize_documents",
    ),
  ).toHaveLength(1);
  expect(
    (await inspectConfiguredDocumentNormalization({ repositoryRoot: f.root })).pendingDocuments,
  ).toEqual([]);
}, 300_000);

it("assesses what changed although the review of the finished batch never succeeds", async () => {
  const f = await repository();
  await failReviews(f);
  await runUntil(f, "rewrite", 1);
  expect(await calls(f)).toEqual(["assess", "rewrite"]);
  await edit(f, 1);
  await runUntil(f, "assess", 2);
  expect(await calls(f)).toEqual(["assess", "rewrite", "review", "assess"]);
}, 300_000);

it("settles a finished batch although nothing is left to assess after it", async () => {
  const f = await repository();
  await settleParking(f);
  await writeFile(
    resolve(f.root, SECOND),
    "# Second\n\nThe second document says that runtime works locally without a Hub.\n",
  );
  await runUntil(f, "rewrite", 2);
  const before = await calls(f);
  // The successor holds no source to assess: what changed is gone, and the document is settled.
  await rm(resolve(f.root, "src/one.ts"));
  expect(await settleParking(f)).toMatchObject({
    convergence: { state: "idle", lastVerifiedCurrency: expect.any(Object) },
  });
  expect((await calls(f)).slice(before.length)).toEqual(["review"]);
  expect((await reviewedBatches(f)).at(-1)).toEqual([SECOND]);
  expect((await takenOver(f)).at(-1)).toBe(1);
  expect(
    (await inspectConfiguredDocumentNormalization({ repositoryRoot: f.root })).pendingDocuments,
  ).toEqual([]);
}, 300_000);
