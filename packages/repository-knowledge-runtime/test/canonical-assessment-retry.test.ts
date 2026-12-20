import { rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { sha256 } from "@lervo/repository-knowledge";
import { assessCanonicalBaseline } from "../src/canonical-assessment.js";
import { discoverConvergenceBaseline } from "../src/baseline.js";
import { KnowledgeConvergenceRuntimeError } from "../src/failure.js";
import { reviewKnowledgeJson } from "../src/provider-call.js";
import { fixture } from "./fixture.js";
import { obligationInput, seamContext, workforceSeam } from "./stage-seam-fixture.js";

vi.mock("../src/provider-call.js", () => ({ reviewKnowledgeJson: vi.fn() }));
vi.mock(
  "../src/workforce.js",
  async () => (await import("./stage-seam-fixture.js")).workforceSeam.module,
);

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  vi.mocked(reviewKnowledgeJson).mockReset();
  workforceSeam.reset();
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

const SOURCE = "observed.ts";
const RATIONALE =
  "This exact source preserves the existing local runtime contract. No new durable fact or behavioral obligation requires a canonical change.";

async function assessment() {
  const f = await fixture(true);
  fixtures.push(f);
  workforceSeam.delegation = f.delegation;
  await writeFile(resolve(f.root, SOURCE), "export const observed = true;\n");
  const baseline = await discoverConvergenceBaseline(f.root, f.events, f.artifacts);
  baseline.assessmentPaths = [SOURCE];
  const state = obligationInput("kconv_canonical_assessment_retry", baseline);
  const context = seamContext(f.storage);
  const source = baseline.sources.find((item) => item.path === SOURCE)!;
  return {
    context,
    state,
    source,
    assess: () => assessCanonicalBaseline(context, state, () => {}),
  };
}

/** Each queued answer is one provider observation; `false` cites a source with a wrong path. */
function provider(answers: (boolean | Error)[]) {
  let call = 0;
  vi.mocked(reviewKnowledgeJson).mockImplementation(async (input) => {
    const answer = answers[call++];
    if (answer instanceof Error) throw answer;
    // ADR-0604: it answers from the view, citing each source by reference and path.
    const { sources } = input.untrustedSourceData as {
      sources: { source: string; path: string }[];
    };
    return {
      value: {
        decisions: sources.map((source, index) => ({
          source: source.source,
          sourcePath: answer || index > 0 ? source.path : "src/wrong-source.ts",
          disposition: "no_change",
          rationale: RATIONALE,
          canonicalReferences: [],
        })),
        drafts: [],
      },
      usage: { fixture: true },
      admissionObservationHash: sha256(`admission-${call}`),
      observationArtifactHash: sha256(`observation-${call}`),
    };
  });
}

it("retries an invalid canonical assessment once without accepting its source citation", async () => {
  const { assess, source } = await assessment();
  provider([false, true]);
  const result = await assess();
  expect(result).toMatchObject({
    state: "current",
    nextStage: "canonical_review",
    failureCode: null,
  });
  expect(reviewKnowledgeJson).toHaveBeenCalledTimes(2);
  const [first, retry] = vi.mocked(reviewKnowledgeJson).mock.calls.map(([input]) => input);
  // The retry spends the same durable batch budget instead of opening a new one.
  expect(retry!.budget).toEqual(first!.budget);
  expect(retry!.prompt).toContain("The previous response failed the exact assessment contract.");
  expect(retry!.untrustedSourceData).toHaveProperty("existingDraftTargets");
  expect(
    (
      result.input.stageData.canonicalBatch as {
        assessment: { decisions: { path: string; contentHash: string }[] };
      }
    ).assessment.decisions,
  ).toEqual([expect.objectContaining({ path: SOURCE, contentHash: source.contentHash })]);
});

it("rejects a repeated invalid canonical assessment with the retry's observation as evidence", async () => {
  const { assess } = await assessment();
  provider([false, false]);
  await expect(assess()).rejects.toMatchObject({
    code: "knowledge_semantic_review_invalid",
    dependencyHash: sha256("observation-2"),
  });
  expect(reviewKnowledgeJson).toHaveBeenCalledTimes(2);
});

it("keeps the original invalid assessment when the batch budget refuses the retry", async () => {
  const { assess } = await assessment();
  provider([false, new KnowledgeConvergenceRuntimeError("normalization_budget_exceeded")]);
  await expect(assess()).rejects.toMatchObject({
    code: "knowledge_semantic_review_invalid",
    dependencyHash: sha256("observation-1"),
  });
  expect(reviewKnowledgeJson).toHaveBeenCalledTimes(2);
});

it("settles a successor's unchanged workset with its predecessor's assessment and no call (ADR-0852)", async () => {
  const { context, state } = await assessment();
  provider([true]);
  const first = await assessCanonicalBaseline(context, state, () => {});
  const batch = first.input.stageData.canonicalBatch as {
    batchId: string;
    generatorAgentId: string;
  };
  const successor = {
    ...state,
    obligationId: "kconv_canonical_assessment_successor",
    stageData: { carriedAssessment: batch },
  };
  const result = await assessCanonicalBaseline(context, successor, () => {});
  expect(reviewKnowledgeJson).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({ state: "current", nextStage: "canonical_review" });
  const carried = result.input.stageData.canonicalBatch as typeof batch;
  // The batch is the successor's own, and the reviewer stays independent of the first generator.
  expect(carried.batchId).not.toBe(batch.batchId);
  expect(carried.generatorAgentId).toBe(batch.generatorAgentId);
  expect(result.input.stageData.carriedAssessment).toBeNull();
});

it("assesses again when the carried assessment judged other bytes or has review feedback to answer", async () => {
  const { context, state, source } = await assessment();
  provider([true, true, true]);
  const first = await assessCanonicalBaseline(context, state, () => {});
  const batch = first.input.stageData.canonicalBatch as {
    sources: { contentHash: string }[];
  };
  const other = {
    ...batch,
    sources: batch.sources.map((item) => ({ ...item, contentHash: sha256("other bytes") })),
  };
  // pli_6076447b (Orin): an assessment made afresh uses neither carried value again.
  const approval = { decision: "approve" };
  const fresh = await assessCanonicalBaseline(
    context,
    { ...state, stageData: { carriedAssessment: other, carriedApproval: approval } },
    () => {},
  );
  expect(reviewKnowledgeJson).toHaveBeenCalledTimes(2);
  expect(fresh.input.stageData.carriedApproval).toBeNull();
  const feedback = {
    carriedAssessment: batch,
    carriedApproval: approval,
    canonicalReviewRetry: {
      offset: 0,
      count: 1,
      rationale: "The disposition is still needs_review.",
      sources: [{ path: SOURCE, contentHash: source.contentHash }],
    },
  };
  const result = await assessCanonicalBaseline(
    context,
    { ...state, stageData: feedback },
    () => {},
  );
  expect(reviewKnowledgeJson).toHaveBeenCalledTimes(3);
  expect(result.input.stageData.carriedAssessment).toBeNull();
  expect(result.input.stageData.carriedApproval).toBeNull();
});
