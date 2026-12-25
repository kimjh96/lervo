// ADR-0958: normalization takes a turn between canonical worksets, only with assessed documents.
import { readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { DocumentNormalizationAnswerRefusedError, sha256 } from "@lervo/repository-knowledge";
import type { KnowledgeConvergenceInput } from "@lervo/repository-knowledge";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { pathsAwaitingAssessment } from "../src/assessment-normalization-turns.js";
import { CONVERGENCE_DELEGATION_PATH } from "../src/delegation-contract.js";
import { convergenceDelegationPlanHash } from "../src/delegation.js";
import { settleRefusedAnswer } from "../src/normalization-answer-settlement.js";
import { generateNormalizationBatch } from "../src/normalization-generation.js";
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

const FIRST = "docs/specs/runtime.md";
const SECOND = "docs/specs/z.md";
const LAST = "src/later.ts";

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
beforeEach(() => {
  holds.paths = [];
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
    assertSourceCurrent: () => undefined,
    sourceObservation: { exact: () => capture, current: () => capture, noteChange: () => {} },
  } as unknown as ConvergenceRuntimeContext;
  return {
    state,
    context,
    generate: () => generateNormalizationBatch(context, state, () => undefined),
    /** The proof the generation stage recorded. */
    proof: async (result: { input: KnowledgeConvergenceInput }) => {
      const receipt = result.input.receipts.find(
        ({ stage }) => stage === "normalization_generation",
      );
      const recorded = await casJson<{ proof: unknown }>(f.artifacts, receipt!.artifactHash);
      return recorded.proof;
    },
    noProviderCall: () => expect(readFile(f.log)).rejects.toMatchObject({ code: "ENOENT" }),
  };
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

it("goes to the next workset after a refused answer and counts the refusal", async () => {
  const settle = async (offset: number) => {
    const { context, state } = await obligation(offset);
    const refused = Object.assign(
      Object.create(DocumentNormalizationAnswerRefusedError.prototype) as object,
      {
        sourcePath: FIRST,
        sourceContentHash: state.baseline.sources[0]!.contentHash,
        message: "Refused.",
      },
    ) as DocumentNormalizationAnswerRefusedError;
    return settleRefusedAnswer(context, state, refused);
  };
  const between = await settle(2);
  expect(between.nextStage).toBe("assessment");
  expect(between.input.stageData.normalizationRejections).toHaveProperty([FIRST]);
  expect((await settle(3)).nextStage).toBe("normalization_generation");
});
