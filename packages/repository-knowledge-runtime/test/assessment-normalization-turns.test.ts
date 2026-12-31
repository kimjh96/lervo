// ADR-0958: normalization takes a turn between canonical worksets, only with assessed documents.
import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  canonicalJson,
  DocumentNormalizationAnswerRefusedError,
  sha256,
  stableId,
} from "@lervo/repository-knowledge";
import type { KnowledgeConvergenceInput } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { pathsAwaitingAssessment } from "../src/assessment-normalization-turns.js";
import { CONVERGENCE_DELEGATION_PATH } from "../src/delegation-contract.js";
import { convergenceDelegationPlanHash } from "../src/delegation.js";
import { settleRefusedAnswer } from "../src/normalization-answer-settlement.js";
import {
  chooseNormalizationTurn,
  giveTurnToCarriedNormalization,
} from "../src/normalization-batch-carry.js";
import {
  documentsReadyForTurn,
  MAXIMUM_FAILED_NORMALIZATION_TURNS,
  normalizationTurn,
} from "../src/normalization-failed-turn.js";
import { generateNormalizationBatch } from "../src/normalization-generation.js";
import { normalizationGenerationBatchId } from "../src/normalization-generation-budget.js";
import { admitPendingNormalization } from "../src/normalization-pending.js";
import type { ConvergenceRuntimeContext } from "../src/stage-context.js";
import { casJson } from "./convergence-parking-fixture.js";
import { fixture } from "./fixture.js";

const holds = vi.hoisted(() => ({ paths: [] as string[] }));
vi.mock("../src/convergence-path-hold.js", async (load) => ({
  ...(await load<typeof import("../src/convergence-path-hold.js")>()),
  convergenceHeldPaths: async ({ paths }: { paths: string[] }) =>
    paths
      .filter((path) => holds.paths.includes(path))
      .map((path) => ({ path, code: "path_leased" })),
}));

const assignment = vi.hoisted(() => ({ failure: undefined as Error | undefined }));
vi.mock("../src/workforce.js", async (load) => {
  const workforce = await load<typeof import("../src/workforce.js")>();
  return {
    ...workforce,
    withConvergenceAssignment: async (
      input: Parameters<typeof workforce.withConvergenceAssignment>[0],
    ) => {
      if (assignment.failure !== undefined) throw assignment.failure;
      return workforce.withConvergenceAssignment(input);
    },
  };
});

const compilation = vi.hoisted(() => ({ failure: undefined as Error | undefined }));
vi.mock("@lervo/repository-knowledge", async (load) => {
  const knowledge = await load<typeof import("@lervo/repository-knowledge")>();
  type Compile = typeof knowledge.compileConfiguredDocumentNormalizationCandidateObserved;
  return {
    ...knowledge,
    compileConfiguredDocumentNormalizationCandidateObserved: async (
      input: Parameters<Compile>[0],
    ) => {
      if (compilation.failure !== undefined) throw compilation.failure;
      return knowledge.compileConfiguredDocumentNormalizationCandidateObserved(input);
    },
  };
});

const FIRST = "docs/specs/runtime.md";
const SECOND = "docs/specs/z.md";
const LAST = "src/later.ts";

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
beforeEach(() => {
  holds.paths = [];
  assignment.failure = undefined;
  compilation.failure = undefined;
});
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

/** A real repository with two pending documents, and an obligation whose cursor is at `offset`. */
async function obligation(
  offset: number,
  options: {
    stageData?: Record<string, unknown>;
    delegation?: (plan: Record<string, unknown>) => Record<string, unknown>;
  } = {},
) {
  const f = await fixture(true);
  fixtures.push(f);
  await writeFile(resolve(f.root, SECOND), "# Z\n\nKeep this local contract.\n");
  const delegationPath = resolve(f.root, CONVERGENCE_DELEGATION_PATH);
  if (options.delegation !== undefined) {
    const { review, ...previous } = f.delegation!;
    const plan = options.delegation(previous) as typeof previous;
    await writeFile(
      delegationPath,
      JSON.stringify({
        ...plan,
        review: { ...review, planHash: convergenceDelegationPlanHash(plan) },
      }),
    );
  }
  const source = async (path: string) => ({
    path,
    contentHash: sha256(await readFile(resolve(f.root, path))),
    kind: "text",
  });
  const sources = [
    await source(FIRST),
    await source(SECOND),
    { path: LAST, contentHash: sha256("later"), kind: "text" },
  ];
  const snapshotHash = sha256("snapshot");
  const state = {
    schemaVersion: 1,
    obligationId: "kconv_0123456789abcdef01234567",
    snapshotHash,
    receipts: [],
    baseline: {
      projectId: f.storage.manifest.projectId,
      policyHash: sha256("policy"),
      delegationHash: sha256(await readFile(delegationPath)),
      sources,
    },
    stageData: { canonicalOffset: offset, ...options.stageData },
  } as unknown as KnowledgeConvergenceInput;
  const capture = { snapshotHash, sources, head: undefined };
  const context = {
    storage: f.storage,
    provider: "claude",
    executable: f.executable,
    admissionDirectory: f.admissionDirectory,
    signal: new AbortController().signal,
    liveWorkPending: async () => false,
    assertSourceExact: () => undefined,
    assertSourceCurrent: async () => undefined,
    sourceObservation: {
      exact: () => capture,
      evidence: async () => capture,
      current: async () => capture,
      noteChange: () => {},
    },
  } as unknown as ConvergenceRuntimeContext;
  return {
    state,
    context,
    generate: () => generateNormalizationBatch(context, state, () => undefined),
    /** The proof the generation stage recorded. */
    proof: async (
      result: { input: KnowledgeConvergenceInput },
      recordedStage = "normalization_generation",
    ) => {
      const receipt = result.input.receipts.find(({ stage }) => stage === recordedStage);
      const recorded = await casJson<{ proof: unknown }>(f.artifacts, receipt!.artifactHash);
      return recorded.proof;
    },
    noProviderCall: () => expect(readFile(f.log)).rejects.toMatchObject({ code: "ENOENT" }),
  };
}

/** Records the baseline event that every assignment of the obligation is bound to. */
async function openObligation({ context, state }: Awaited<ReturnType<typeof obligation>>) {
  const { obligationId, baseline, snapshotHash } = state;
  const requestedAt = new Date().toISOString();
  context.storage.events.append({
    eventId: stableId("evt", [obligationId, "baseline"], 32),
    projectId: baseline.projectId,
    runId: `run_${sha256(obligationId).slice(7, 39)}`,
    sessionId: `ses_${sha256(obligationId).slice(7, 39)}`,
    actor: { kind: "system" },
    schemaVersion: 4,
    policyVersion: baseline.policyHash,
    type: "repository.knowledge.baseline.requested",
    occurredAt: requestedAt,
    payload: {
      obligationId,
      sourceSnapshotId: stableId("ksrc", snapshotHash),
      sourceSnapshotHash: snapshotHash,
      policyHash: baseline.policyHash,
      debtDigest: sha256("debt"),
      delegationHash: baseline.delegationHash,
      debtCounts: { canonicalization: 0, normalization: 2, lifecycle: 0, historical: 0 },
      inputArtifactHash: (await context.storage.artifacts.put(canonicalJson(state))).contentHash,
      requestedAt,
    },
  });
}

const parkedAt = (path: string, contentHash: string) => ({
  stage: "canonical",
  path,
  contentHash,
  reason: "review_rejected",
  attempts: 2,
  reasons: ["Why."],
});

it("waits for the assessment of a source only while nothing settled its bytes", () => {
  const sources = ["a", "b", "c", "d"].map((name) => ({
    path: `docs/${name}.md`,
    contentHash: `sha256:${name}`,
    kind: "text",
  }));
  const state = {
    baseline: { sources },
    stageData: {
      canonicalOffset: 1,
      canonicalCoverage: [{ path: "docs/b.md", contentHash: "sha256:b", disposition: "covered" }],
    },
  } as unknown as KnowledgeConvergenceInput;
  const awaiting = (hash: string) => [
    ...pathsAwaitingAssessment(state, [parkedAt("docs/c.md", hash)] as never),
  ];
  expect(awaiting("sha256:c")).toEqual(["docs/d.md"]);
  expect(awaiting("sha256:older")).toEqual(["docs/c.md", "docs/d.md"]);
});

it("admits only assessed documents and counts the ones it left out", async () => {
  const partly = await obligation(1);
  expect(await admitPendingNormalization(partly.context, partly.state)).toMatchObject({
    admission: { fresh: [FIRST] },
    unassessed: 1,
  });
  const [first, second] = partly.state.baseline.sources;
  partly.state.stageData.normalizationRejections = {
    [FIRST]: { contentHash: first!.contentHash, attempts: 1, reasons: ["Why."] },
    [SECOND]: { contentHash: second!.contentHash, attempts: 1, reasons: ["Why."] },
  };
  const rejected = await admitPendingNormalization(partly.context, partly.state);
  expect([...rejected.admission.regenerate.keys()]).toEqual([FIRST]);
  expect(rejected.unassessed).toBe(1);
  const passed = await obligation(3);
  expect(await admitPendingNormalization(passed.context, passed.state)).toMatchObject({
    admission: { fresh: [FIRST, SECOND] },
    unassessed: 0,
  });
});

it("gives the turn to assessment when no assessed document is pending, and keeps parks", async () => {
  const stageData = { parkedSources: [parkedAt(LAST, sha256("later"))] };
  const { generate, proof, noProviderCall } = await obligation(0, { stageData });
  const result = await generate();
  expect(result).toMatchObject({
    state: "current",
    nextStage: "assessment",
    input: { stageData: { normalizationBatch: null, ...stageData } },
  });
  expect(await proof(result)).toMatchObject({
    status: "turn_skipped",
    reason: "no_document_ready",
    unassessedDocuments: 2,
  });
  await noProviderCall();
});

it("tries documents another writer holds again on a later turn", async () => {
  const { generate, proof, noProviderCall } = await obligation(2);
  holds.paths = [FIRST, SECOND];
  const result = await generate();
  expect(result.nextStage).toBe("assessment");
  expect(await proof(result)).toMatchObject({
    status: "turn_skipped",
    reason: "documents_held",
    heldPaths: { count: 2 },
  });
  await noProviderCall();
});

it.each([
  [
    "documents outside the delegation",
    "knowledge_normalization_outside_delegation",
    (plan: Record<string, unknown>) => ({ ...plan, normalizationRoots: ["guides"] }),
  ],
  [
    "a call ceiling below one batch",
    "knowledge_authority_unavailable",
    (plan: Record<string, unknown>) => ({
      ...plan,
      resourceCeilings: { ...(plan.resourceCeilings as object), maximumProviderCalls: 1 },
    }),
  ],
])("waits for %s only after the last assessment", async (_what, reason, delegation) => {
  const between = await obligation(2, { delegation });
  const skipped = await between.generate();
  expect(skipped.nextStage).toBe("assessment");
  expect(await between.proof(skipped)).toMatchObject({
    status: "turn_skipped",
    reason,
    dependency: { kind: "normalization_scope" },
  });
  await between.noProviderCall();
  const after = await obligation(3, { delegation });
  expect(await after.generate()).toMatchObject({
    state: "waiting_authority",
    failureCode: reason,
  });
});

const refusedAnswer = (state: KnowledgeConvergenceInput) =>
  new DocumentNormalizationAnswerRefusedError("Refused.", {
    sourcePath: FIRST,
    sourceContentHash: state.baseline.sources[0]!.contentHash,
  });

it("goes to the next workset after a refused answer and counts the refusal", async () => {
  const settle = async (offset: number) => {
    const { context, state } = await obligation(offset);
    return settleRefusedAnswer(context, state, refusedAnswer(state));
  };
  const between = await settle(2);
  expect(between.nextStage).toBe("assessment");
  expect(between.input.stageData.normalizationRejections).toHaveProperty([FIRST]);
  expect((await settle(3)).nextStage).toBe("normalization_generation");
});

const coded = (code: string, detail: object = {}) =>
  Object.assign(new Error(`Failed with ${code}.`), { code, ...detail });

it("ends only the turn when a generation fails, and keeps the cause", async () => {
  assignment.failure = coded("knowledge_compile_failed");
  const between = await obligation(2);
  const result = await between.generate();
  expect(result).toMatchObject({ state: "current", nextStage: "assessment" });
  const { normalizationBatch, normalizationFailedTurns } = result.input.stageData;
  expect(normalizationBatch).toBeNull();
  const [first, second] = between.state.baseline.sources;
  const failedOnce = { attempts: 1, failureCode: "knowledge_compile_failed" };
  expect(normalizationFailedTurns).toEqual({
    [FIRST]: { contentHash: first!.contentHash, ...failedOnce },
    [SECOND]: { contentHash: second!.contentHash, ...failedOnce },
  });
  expect(await between.proof(result)).toMatchObject({
    status: "turn_failed",
    failureCode: "knowledge_compile_failed",
    paths: [FIRST, SECOND],
    failure: { message: assignment.failure.message },
  });
  const after = await obligation(3);
  await expect(after.generate()).rejects.toBe(assignment.failure);
});

/** Runs a review stage that fails with `error` for a batch of the first document. */
async function failedReview(offset: number, error: unknown, abort = false) {
  const scene = await obligation(offset, {
    stageData: {
      normalizationBatch: { paths: [FIRST] },
      normalizationReview: { context: [] },
      normalizationAcceptedCandidateId: "candidate",
      normalizationStaleRegenerations: 1,
    },
  });
  const signal = abort ? AbortSignal.abort() : scene.context.signal;
  const run = normalizationTurn({
    context: { ...scene.context, signal },
    state: scene.state,
    stage: "normalization_review",
    paths: [FIRST],
    assertLease: () => undefined,
    run: () => Promise.reject(error as Error),
  });
  return { ...scene, run };
}

it.each([
  ["a failed call", coded("knowledge_compile_failed"), "knowledge_compile_failed"],
  [
    "a call out of time",
    coded("knowledge_compile_failed", { processStatus: "timed_out" }),
    "knowledge_job_transient_failure",
  ],
  ["a spent call budget", coded("normalization_budget_exceeded"), "normalization_budget_exceeded"],
  ["a failure without a code", new Error("Broken."), "knowledge_stage_failure_unclassified"],
])("drops the batch of a review that ended with %s", async (_what, error, failureCode) => {
  const { run, proof } = await failedReview(1, error);
  const result = await run;
  expect(result).toMatchObject({
    nextStage: "assessment",
    input: {
      stageData: {
        normalizationBatch: null,
        normalizationReview: null,
        normalizationAcceptedCandidateId: null,
        normalizationStaleRegenerations: 0,
        normalizationFailedTurns: { [FIRST]: { attempts: 1, failureCode } },
      },
    },
  });
  expect(await proof(result, "normalization_review")).toMatchObject({
    status: "turn_failed",
    failureCode,
    failure: { message: (error as Error).message },
  });
  await expect((await failedReview(3, error)).run).rejects.toBe(error);
});

it.each([
  "knowledge_provider_paused",
  "provider_not_admitted",
  "knowledge_capacity_unavailable",
  "assignment_path_conflict",
  "knowledge_effect_uncertain",
  "knowledge_recovery_required",
  "source_bytes_changed",
  "knowledge_cancelled",
])("keeps the handling of %s while assessments remain", async (code) => {
  const error = coded(code);
  await expect((await failedReview(1, error)).run).rejects.toBe(error);
});

it("does not turn a cancelled run into a failed turn", async () => {
  const error = coded("knowledge_compile_failed");
  await expect((await failedReview(1, error, true)).run).rejects.toBe(error);
});

// ADR-0976: these ends write nothing but a stage receipt, so their check awaits.
it.each([
  [
    "a failed turn",
    () => coded("knowledge_compile_failed"),
    { status: "turn_failed", failureCode: "knowledge_compile_failed" },
  ],
  ["a refused answer", refusedAnswer, { status: "answer_refused", path: FIRST }],
])(
  "ends %s after an awaited source check, and not once a source changed",
  async (_what, failure, proof) => {
    const end = async (changed?: Error) => {
      const scene = await obligation(2);
      await openObligation(scene);
      compilation.failure = failure(scene.state);
      let checked = false;
      Object.assign(scene.context, {
        assertSourceExact: () => {
          throw new Error("An end that writes nothing blocked the event loop.");
        },
        assertSourceCurrent: async () => {
          await new Promise((next) => setImmediate(next));
          checked = true;
          if (changed !== undefined) throw changed;
        },
      });
      const result = await scene.generate();
      expect(checked).toBe(true);
      return { result, proof: await scene.proof(result) };
    };
    const ended = await end();
    expect(ended.result).toMatchObject({ state: "current", nextStage: "assessment" });
    expect(ended.proof).toMatchObject(proof);
    const changed = coded("source_bytes_changed");
    await expect(end(changed)).rejects.toBe(changed);
  },
);

it("takes a failed document after the others, a bounded number of times", () => {
  const sources = ["a", "b"].map((name) => ({ path: name, contentHash: name, kind: "text" }));
  const ready = (attempts: Record<string, number>, offset = 1, contentHash?: string) => [
    ...documentsReadyForTurn(
      {
        baseline: { sources },
        stageData: {
          canonicalOffset: offset,
          normalizationFailedTurns: Object.fromEntries(
            Object.entries(attempts).map(([path, count]) => [
              path,
              { contentHash: contentHash ?? path, attempts: count, failureCode: "x" },
            ]),
          ),
        },
      } as unknown as KnowledgeConvergenceInput,
      ["a", "b"],
    ),
  ];
  const spent = MAXIMUM_FAILED_NORMALIZATION_TURNS;
  expect(ready({ a: 1 })).toEqual(["b"]);
  expect(ready({ a: spent - 1, b: spent })).toEqual(["a"]);
  expect(ready({ a: spent, b: spent })).toEqual([]);
  // Other bytes were never tried, and after the last assessment every document is due.
  expect(ready({ a: spent, b: spent }, 1, "older")).toEqual(["a", "b"]);
  expect(ready({ a: spent, b: spent }, 2)).toEqual(["a", "b"]);
});

it("gives a batch that comes back after a failed turn its own call budget", async () => {
  const { state } = await obligation(2);
  const batchId = (attempts?: number) => {
    const { contentHash } = state.baseline.sources[0]!;
    const turns = attempts && { [FIRST]: { contentHash, attempts, failureCode: "x" } };
    const stageData = { ...state.stageData, ...(turns && { normalizationFailedTurns: turns }) };
    return normalizationGenerationBatchId({ ...state, stageData }, [FIRST], []);
  };
  expect(new Set([batchId(), batchId(1), batchId(2)]).size).toBe(3);
  expect(batchId(1)).toBe(batchId(1));
});

/** The documents of a batch an earlier obligation finished, as this one was handed them (ADR-0992). */
const carriedInto = ({ state }: Awaited<ReturnType<typeof obligation>>, ...paths: string[]) => {
  const documents = state.baseline.sources
    .filter(({ path }) => paths.includes(path))
    .map(({ path, contentHash }) => ({ path, contentHash }));
  state.stageData.carriedNormalization = { documents, turns: 1 };
  return documents;
};
const GENERATED = {
  stage: "normalization_generation",
  artifactHash: sha256("proof"),
  snapshotHash: sha256("snapshot"),
} as const;

it("gives the turn before an assessment to a handed-over batch, without its unassessed documents", async () => {
  const opened = await obligation(1);
  const give = () => giveTurnToCarriedNormalization(opened.context, opened.state);
  expect(await give()).toBeNull();
  carriedInto(opened, SECOND);
  expect(await give()).toBeNull();
  const [first] = carriedInto(opened, FIRST, SECOND);
  const given = (await give())!;
  expect(given).toMatchObject({ state: "current", nextStage: "normalization_generation" });
  expect(await opened.proof(given, "assessment")).toEqual({
    status: "turn_given_to_carried_batch",
    documents: [first],
    turns: 1,
  });
  // Only once: after a generation the turn is the assessment's.
  opened.state.receipts = [GENERATED];
  expect(await give()).toBeNull();
});

/** What the next generation would take, as `generateNormalizationBatch` asks for it. */
const choice = (state: KnowledgeConvergenceInput) =>
  chooseNormalizationTurn({
    repositoryRoot: "/repository",
    state,
    normalizationRoots: ["docs"],
    fresh: [FIRST, SECOND],
    regenerate: new Map(),
  });

it("takes the handed-over documents first and counts the obligations that took them over", async () => {
  const opened = await obligation(2);
  carriedInto(opened, SECOND);
  expect(await choice(opened.state)).toMatchObject({ paths: [SECOND], carriedTurns: 2 });
});

it.each([
  ["another writer holds them", () => void (holds.paths = [SECOND]), [FIRST]],
  [
    "a generation already ran",
    (state: KnowledgeConvergenceInput) => void (state.receipts = [GENERATED]),
    [FIRST, SECOND],
  ],
])("makes an ordinary choice when %s", async (_what, change, paths) => {
  const opened = await obligation(2);
  carriedInto(opened, SECOND);
  change(opened.state);
  expect(await choice(opened.state)).toMatchObject({ paths, carriedTurns: 0 });
});
