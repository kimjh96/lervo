import { rm } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { canonicalJson, sha256 } from "@lervo/repository-knowledge";
import {
  reusableCarriedApproval,
  reusableCarriedAssessment,
  type CanonicalAssessmentInput,
} from "../src/canonical-assessment-carry.js";
import { discoverConvergenceBaseline } from "../src/baseline.js";
import { reviewCanonicalBaseline, type CanonicalBatch } from "../src/canonical-review.js";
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

const source = (path: string, bytes: string) => ({
  path,
  contentHash: sha256(bytes),
  kind: "text" as const,
  content: bytes,
});

const input: CanonicalAssessmentInput = {
  sources: [source("docs/a.md", "a"), source("docs/b.md", "b")],
  sourceFacts: [],
  context: [],
  contextSkips: [],
  documentLayout: [],
} as unknown as CanonicalAssessmentInput;

function batch(judged: Partial<CanonicalAssessmentInput> = {}): CanonicalBatch {
  return {
    offset: 0,
    count: 2,
    assessment: {
      decisions: [],
      drafts: [{ path: "docs/canon.md", beforeHash: null, content: "canon\n" }],
    },
    batchId: sha256("batch"),
    generatorAgentId: "agt_generator",
    ...input,
    ...judged,
  } as CanonicalBatch;
}

it("reuses a carried assessment only for exactly the input it judged (ADR-0852)", () => {
  expect(reusableCarriedAssessment({ carriedAssessment: batch() }, input, false)).not.toBeNull();
  expect(reusableCarriedAssessment({ carriedAssessment: batch() }, input, true)).toBeNull();
  // Every part of the judged input counts, and so does the order of the sources.
  for (const changed of [
    { sources: [...input.sources].reverse() },
    { sourceFacts: [{ path: "docs/a.md", fact: "other" }] },
    { context: [{ path: "docs/canon.md", contentHash: sha256("canon") }] },
    { contextSkips: [{ path: "docs/skipped.md", reason: "context_budget_exceeded" }] },
    { documentLayout: [{ path: "docs", guidance: "other" }] },
  ] as Partial<CanonicalAssessmentInput>[])
    expect(
      reusableCarriedAssessment({ carriedAssessment: batch(changed) }, input, false),
    ).toBeNull();
});

function approvalFor(
  approved: CanonicalBatch,
  state: { policyHash: string; delegationHash: string | null },
) {
  return {
    assessmentHash: sha256(canonicalJson(approved.assessment)),
    sourceHashes: approved.sources.map((item) => item.contentHash),
    draftHashes: approved.assessment.drafts.map((draft) => sha256(draft.content)),
    decision: "approve" as const,
    rationale: "approved",
    reviewerAgentId: "agt_reviewer",
    delegationHash: state.delegationHash,
    policyHash: state.policyHash,
  };
}

async function reviewing() {
  const f = await fixture(true);
  fixtures.push(f);
  workforceSeam.delegation = f.delegation;
  const baseline = await discoverConvergenceBaseline(f.root, f.events, f.artifacts);
  return { context: seamContext(f.storage), state: obligationInput("kconv_carried", baseline) };
}

it("settles the review with a carried approval of the same batch and makes no call (ADR-0852)", async () => {
  const { context, state } = await reviewing();
  const approved = batch();
  const approval = approvalFor(approved, state.baseline);
  const result = await reviewCanonicalBaseline(
    context,
    { ...state, stageData: { canonicalBatch: approved, carriedApproval: approval } },
    () => {},
  );
  expect(reviewKnowledgeJson).not.toHaveBeenCalled();
  expect(result).toMatchObject({ state: "current", nextStage: "canonical_integration" });
  expect(result.input.stageData.canonicalApproval).toEqual(approval);
  expect(result.input.stageData.carriedApproval).toBeNull();
});

it("refuses a carried approval of other bytes, another policy or delegation, or its generator", async () => {
  const { state } = await reviewing();
  const approved = batch();
  const approval = approvalFor(approved, state.baseline);
  const reuse = (carried: unknown, under = approved) =>
    reusableCarriedApproval({ ...state, stageData: { carriedApproval: carried } }, under);
  expect(reuse(approval)).toEqual(approval);
  for (const changed of [
    { policyHash: sha256("policy edited") },
    { delegationHash: sha256("delegation edited") },
    { reviewerAgentId: approved.generatorAgentId },
    { decision: "reject" },
  ])
    expect(reuse({ ...approval, ...changed })).toBeNull();
  // The successor's batch must hold the bytes the approval names, drafts included.
  expect(reuse(approval, batch({ sources: [source("docs/a.md", "a edited")] }))).toBeNull();
  expect(
    reuse(approval, {
      ...approved,
      assessment: {
        ...approved.assessment,
        drafts: [{ path: "docs/canon.md", beforeHash: null, content: "other\n" }],
      },
    }),
  ).toBeNull();
});

// pli_6076447b (Orin): an approval the review did not settle with is used up either way.
it.each(["approve", "reject"] as const)(
  "drops a carried approval it could not reuse once the review answers %s",
  async (decision) => {
    const { context, state } = await reviewing();
    const approved = batch();
    const stale = { ...approvalFor(approved, state.baseline), policyHash: sha256("policy edited") };
    vi.mocked(reviewKnowledgeJson).mockResolvedValue({
      value: {
        decision,
        rationale: "The reviewer read every draft against its quoted bytes. ".repeat(2),
      },
      usage: { fixture: true },
      admissionObservationHash: sha256("admission"),
      observationArtifactHash: sha256("observation"),
    } as Awaited<ReturnType<typeof reviewKnowledgeJson>>);
    const result = await reviewCanonicalBaseline(
      context,
      { ...state, stageData: { canonicalBatch: approved, carriedApproval: stale } },
      () => {},
    );
    expect(reviewKnowledgeJson).toHaveBeenCalledTimes(1);
    expect(result.nextStage).toBe(decision === "approve" ? "canonical_integration" : "assessment");
    expect(result.input.stageData.carriedApproval).toBeNull();
  },
);
