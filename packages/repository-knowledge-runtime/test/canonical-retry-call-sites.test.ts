import { rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { sha256, type KnowledgeConvergenceInput } from "@lervo/repository-knowledge";
import { assessCanonicalBaseline } from "../src/canonical-assessment.js";
import { reviewCanonicalBaseline } from "../src/canonical-review.js";
import { discoverConvergenceBaseline } from "../src/baseline.js";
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
const NO_CHANGE =
  "This exact source preserves the existing local runtime contract. No new durable fact or behavioral obligation requires a canonical change.";
const CARRIED =
  "A predecessor reviewer judged other bytes at this offset and rejected their unsupported coverage claim.";
const REJECTION =
  "The workset claims coverage for observed.ts that no exact canonical quotation in the supplied context supports.";

/** Answers every assessment with `no_change` and every canonical review with a rejection. */
function provider() {
  let call = 0;
  vi.mocked(reviewKnowledgeJson).mockImplementation(async (input) => {
    call++;
    const value =
      input.task === "independent_canonical_review"
        ? { decision: "reject", rationale: REJECTION }
        : {
            decisions: (
              input.untrustedSourceData as { sources: { source: string; path: string }[] }
            ).sources.map((source) => ({
              source: source.source,
              sourcePath: source.path,
              disposition: "no_change",
              rationale: NO_CHANGE,
              canonicalReferences: [],
            })),
            drafts: [],
          };
    return {
      value,
      usage: { fixture: true },
      admissionObservationHash: sha256(`admission-${call}`),
      observationArtifactHash: sha256(`observation-${call}`),
    };
  });
}

async function obligation() {
  const f = await fixture(true);
  fixtures.push(f);
  workforceSeam.delegation = f.delegation;
  await writeFile(resolve(f.root, SOURCE), "export const observed = true;\n");
  const baseline = await discoverConvergenceBaseline(f.root, f.events, f.artifacts);
  baseline.assessmentPaths = [SOURCE];
  const source = baseline.sources.find((item) => item.path === SOURCE)!;
  provider();
  return {
    context: seamContext(f.storage),
    state: obligationInput("kconv_canonical_retry_call_sites", baseline),
    source,
  };
}

/** A retry carried at offset 0; `judged` names the bytes its reviewer judged. */
function withRetry(
  state: KnowledgeConvergenceInput,
  judged: { path: string; contentHash: string },
): KnowledgeConvergenceInput {
  return {
    ...state,
    stageData: {
      ...state.stageData,
      canonicalReviewRetry: { offset: 0, count: 1, rationale: CARRIED, sources: [judged] },
    },
  };
}

const assessmentCalls = () =>
  vi
    .mocked(reviewKnowledgeJson)
    .mock.calls.map(([input]) => input)
    .filter((input) => input.task === "canonical_baseline_assessment");

// ADR-0847: these cases drive the two call sites of `canonicalReviewRetryFor`, so a site that
// matches a carried retry by offset alone fails here even while the helper's own tests pass.
it("assesses without a carried retry's feedback when that retry judged other bytes", async () => {
  const { context, state, source } = await obligation();
  const other = { path: SOURCE, contentHash: sha256("other bytes") };
  expect(other.contentHash).not.toBe(source.contentHash);
  await assessCanonicalBaseline(context, withRetry(state, other), () => {});
  const [request] = assessmentCalls();
  expect(request!.untrustedSourceData).not.toHaveProperty("independentReviewFeedback");
  expect(request!.prompt).not.toContain("An independent reviewer rejected");
  // The same retry over the bytes it judged still carries its rationale.
  vi.mocked(reviewKnowledgeJson).mockClear();
  await assessCanonicalBaseline(
    context,
    withRetry(state, { path: SOURCE, contentHash: source.contentHash }),
    () => {},
  );
  const [carried] = assessmentCalls();
  expect(carried!.untrustedSourceData).toMatchObject({ independentReviewFeedback: CARRIED });
  expect(carried!.prompt).toContain("An independent reviewer rejected");
});

it("gives a rejected workset its own bounded retry when the carried retry judged other bytes", async () => {
  const { context, state, source } = await obligation();
  const assessed = (await assessCanonicalBaseline(context, state, () => {})).input;
  const review = (judged: { path: string; contentHash: string }) =>
    reviewCanonicalBaseline(context, withRetry(assessed, judged), () => {});
  const other = await review({ path: SOURCE, contentHash: sha256("other bytes") });
  expect(other).toMatchObject({ state: "current", nextStage: "assessment" });
  expect(other.input.stageData.canonicalReviewRetry).toEqual({
    offset: 0,
    count: 1,
    rationale: REJECTION,
    sources: [{ path: SOURCE, contentHash: source.contentHash }],
  });
  // A retry that judged these bytes is spent, so the same rejection isolates instead.
  const spent = await review({ path: SOURCE, contentHash: source.contentHash });
  expect(spent.input.stageData.canonicalReviewRetry ?? null).toBeNull();
});

it("tells an assessment how many old changes have no known outcome, and names no event", async () => {
  const { context, state } = await obligation();
  state.baseline.historicalEvents = ["missing", "missing", null].map((failureCode, index) => ({
    eventId: `evt_old_${index}`,
    eventHash: sha256(`old ${index}`),
    failureCode,
  }));
  await assessCanonicalBaseline(context, state, () => {});
  const [request] = assessmentCalls();
  const sent = request!.untrustedSourceData as { historicalGaps: unknown };
  expect(sent.historicalGaps).toEqual({ count: 3, byReason: { missing: 2, unknown: 1 } });
  expect(JSON.stringify(sent)).not.toContain("evt_old_");
});
