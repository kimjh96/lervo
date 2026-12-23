import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, expect, it, vi } from "vitest";
import {
  sha256,
  type KnowledgeConvergenceBaseline,
  type KnowledgeConvergenceInput,
} from "@lervo/repository-knowledge";

import { convergenceAssessmentSources } from "../src/assessment-scope.js";
import { prepareCanonicalAssessmentSources } from "../src/canonical-assessment-workset.js";
import { canonicalWorksetWindow } from "../src/canonical-isolation.js";
import {
  canonicalReviewRetryFor,
  carriedConvergenceProgress,
} from "../src/convergence-progress-carry.js";
import type { ParkedConvergenceSource } from "../src/convergence-parking.js";

const logic = vi.hoisted(() => ({ contract: "adr-0532:aaaa" }));
vi.mock("../src/evaluation-contract.js", async (load) => ({
  ...(await load<typeof import("../src/evaluation-contract.js")>()),
  convergenceEvaluationContract: () => logic.contract,
}));
afterEach(() => {
  logic.contract = "adr-0532:aaaa";
});

const hash = (text: string) => sha256(text);

function baseline(sources: Record<string, string>): KnowledgeConvergenceBaseline {
  // Discovery captures sources in path order, so a new path can fall inside a judged span.
  const entries = Object.entries(sources)
    .map(([path, bytes]) => ({ path, contentHash: hash(bytes), kind: "text" as const }))
    .sort((left, right) => left.path.localeCompare(right.path));
  return {
    schemaVersion: 1,
    projectId: "prj_0123456789abcdef",
    sourceSnapshotId: "ksnap_fixture",
    sourceSnapshotHash: hash(JSON.stringify(sources)),
    policyHash: hash("policy"),
    debtDigest: hash("debt"),
    delegationHash: hash("delegation"),
    debtCounts: { canonicalization: 0, normalization: entries.length, lifecycle: 0, historical: 0 },
    sources: entries,
    assessmentPaths: entries.map((entry) => entry.path),
    normalizationPaths: [],
    historicalEvents: [],
  } as KnowledgeConvergenceBaseline;
}

function predecessor(
  sources: Record<string, string>,
  stageData: Record<string, unknown>,
): KnowledgeConvergenceInput {
  const opened = baseline(sources);
  return {
    schemaVersion: 1,
    obligationId: "kconv_predecessor",
    baseline: opened,
    snapshotHash: opened.sourceSnapshotHash,
    receipts: [],
    stageData,
  };
}

const judged = (sources: Record<string, string>, paths: string[]) =>
  paths.map((path) => ({ path, contentHash: hash(sources[path]!) }));

const before = { "AGENTS.md": "a", "docs/b.md": "b", "docs/c.md": "c", "docs/d.md": "d" };
const retry = (paths: string[], offset: number) => ({
  offset,
  count: 1,
  rationale: "Two dispositions are still needs_review.",
  sources: judged(before, paths),
});

it("keeps a rejected workset's retry over unchanged bytes and moves it to where they now stand", async () => {
  // An unrelated edit superseded the obligation, and an earlier source settled meanwhile.
  const { "AGENTS.md": _settled, ...rest } = before;
  const after = { ...rest, "docs/e.md": "e" };
  const carried = await carriedConvergenceProgress(
    "/unused",
    // The cursor is not carried: the settled source already left the successor's scope.
    predecessor(before, {
      canonicalOffset: 1,
      canonicalReviewRetry: retry(["docs/b.md", "docs/c.md"], 1),
    }),
    baseline(after),
  );
  expect(carried).toEqual({
    canonicalReviewRetry: { ...retry(["docs/b.md", "docs/c.md"], 1), offset: 0 },
  });
});

it("starts a workset over when one of its judged sources changed bytes", async () => {
  const carried = await carriedConvergenceProgress(
    "/unused",
    predecessor(before, { canonicalReviewRetry: retry(["docs/b.md", "docs/c.md"], 1) }),
    baseline({ ...before, "docs/c.md": "c edited" }),
  );
  expect(carried).toEqual({});
});

it("starts over a retry recorded before spans named their bytes", async () => {
  const { sources: _sources, ...legacy } = retry(["docs/b.md"], 1);
  const carried = await carriedConvergenceProgress(
    "/unused",
    predecessor(before, { canonicalReviewRetry: legacy }),
    baseline(before),
  );
  expect(carried).toEqual({});
});

it("keeps a halved span over its remaining sources and drops it once they are no longer adjacent", async () => {
  const isolation = {
    offset: 1,
    end: 4,
    limit: 1,
    sources: judged(before, ["docs/b.md", "docs/c.md", "docs/d.md"]),
  };
  // docs/b.md was approved and settled in the predecessor; the rest of the span stays halved.
  const { "docs/b.md": _settled, ...rest } = before;
  expect(
    await carriedConvergenceProgress(
      "/unused",
      predecessor(before, { canonicalIsolation: isolation }),
      baseline(rest),
    ),
  ).toEqual({
    canonicalIsolation: {
      offset: 1,
      end: 3,
      limit: 1,
      sources: judged(before, ["docs/c.md", "docs/d.md"]),
    },
  });
  // A new source between two judged ones means a different workset: it is judged afresh.
  expect(
    await carriedConvergenceProgress(
      "/unused",
      predecessor(before, { canonicalIsolation: isolation }),
      baseline({ ...before, "docs/ca.md": "new" }),
    ),
  ).toEqual({});
});

it("keeps parked sources whose bytes are unchanged and readmits an edited one", async () => {
  const parked = (path: string): ParkedConvergenceSource => ({
    stage: "canonical",
    path,
    contentHash: hash(before[path as keyof typeof before]),
    reason: "review_rejected",
    attempts: 2,
    reasons: ["Still needs_review."],
  });
  const carried = await carriedConvergenceProgress(
    "/unused",
    predecessor(before, { parkedSources: [parked("docs/b.md"), parked("docs/c.md")] }),
    baseline({ ...before, "docs/c.md": "c edited" }),
  );
  expect(carried).toEqual({ parkedSources: [parked("docs/b.md")] });
});

it("keeps a held source over unchanged bytes and judges it alone in the successor (ADR-0858)", async () => {
  const carried = await carriedConvergenceProgress(
    "/unused",
    predecessor(before, {
      canonicalHeldSources: judged(before, ["docs/b.md", "docs/d.md"]),
    }),
    baseline({ ...before, "docs/d.md": "d edited" }),
  );
  // An edited held source is judged again with the others; an unchanged one stays held.
  expect(carried).toEqual({ canonicalHeldSources: judged(before, ["docs/b.md"]) });
  const state = predecessor(before, carried);
  const sources = convergenceAssessmentSources(state) as never;
  // A workset stops before the held source, the held source is judged alone, and a source this
  // obligation already settled is skipped.
  expect(canonicalWorksetWindow(sources, 0, [], state)).toEqual({ offset: 0, maximumDocuments: 1 });
  expect(canonicalWorksetWindow(sources, 1, [], state)).toEqual({ offset: 1, maximumDocuments: 1 });
  const settled = predecessor(before, {
    ...carried,
    canonicalCoverage: [{ ...judged(before, ["docs/c.md"])[0], disposition: "no_change" }],
  });
  expect(canonicalWorksetWindow(sources, 2, [], settled)).toEqual({
    offset: 3,
    maximumDocuments: 1,
  });
});

it("carries a finished, unused assessment while every source it judged keeps its bytes (ADR-0852)", async () => {
  const batch = {
    offset: 1,
    count: 2,
    sources: judged(before, ["docs/b.md", "docs/c.md"]),
    assessment: { decisions: [], drafts: [] },
    context: [],
    batchId: hash("batch"),
    generatorAgentId: "agt_generator",
  };
  // An unrelated edit superseded the obligation before its review ran.
  const unrelated = { ...before, "docs/d.md": "d edited" };
  expect(
    await carriedConvergenceProgress(
      "/unused",
      predecessor(before, { canonicalBatch: batch }),
      baseline(unrelated),
    ),
  ).toEqual({ carriedAssessment: batch });
  // A carried assessment the predecessor never reached goes on to the next successor.
  expect(
    await carriedConvergenceProgress(
      "/unused",
      predecessor(before, { canonicalBatch: null, carriedAssessment: batch }),
      baseline(unrelated),
    ),
  ).toEqual({ carriedAssessment: batch });
  // An edit to a judged source, or a changed policy, assesses again.
  expect(
    await carriedConvergenceProgress(
      "/unused",
      predecessor(before, { canonicalBatch: batch }),
      baseline({ ...before, "docs/c.md": "c edited" }),
    ),
  ).toEqual({});
  for (const changed of [
    { policyHash: hash("policy edited") },
    { delegationHash: hash("delegation edited") },
    { historicalEvents: [{ eventId: "evt_historical" }] },
  ])
    expect(
      await carriedConvergenceProgress("/unused", predecessor(before, { canonicalBatch: batch }), {
        ...baseline(unrelated),
        ...changed,
      } as KnowledgeConvergenceBaseline),
    ).toEqual({});
  // A settled batch is cleared, so nothing is carried.
  expect(
    await carriedConvergenceProgress(
      "/unused",
      predecessor(before, { canonicalBatch: null }),
      baseline(unrelated),
    ),
  ).toEqual({});
});

it("carries a review approval with the approved batch it waits to integrate (ADR-0852)", async () => {
  const batch = {
    offset: 1,
    count: 2,
    sources: judged(before, ["docs/b.md", "docs/c.md"]),
    assessment: { decisions: [], drafts: [] },
    context: [],
    batchId: hash("batch"),
    generatorAgentId: "agt_generator",
  };
  const approval = { batchId: batch.batchId, decision: "approve", reviewerAgentId: "agt_reviewer" };
  const unrelated = baseline({ ...before, "docs/d.md": "d edited" });
  // Superseded while integration waits: the batch and its approval go on together.
  const first = await carriedConvergenceProgress(
    "/unused",
    predecessor(before, { canonicalBatch: batch, canonicalApproval: approval }),
    unrelated,
  );
  expect(first).toEqual({ carriedAssessment: batch, carriedApproval: approval });
  // A successor superseded before it used them hands both on again.
  expect(
    await carriedConvergenceProgress("/unused", predecessor(before, first), unrelated),
  ).toEqual(first);
  // An approval never goes without its batch.
  expect(
    await carriedConvergenceProgress(
      "/unused",
      predecessor(before, { canonicalBatch: batch, canonicalApproval: approval }),
      baseline({ ...before, "docs/b.md": "b edited" }),
    ),
  ).toEqual({});
});

it("keeps the normalization cursor and the rejections of unchanged bytes (pli_e9fd6a48)", async () => {
  const rejection = (path: keyof typeof before) => ({
    contentHash: hash(before[path]),
    attempts: 2,
    reasons: ["The rewrite dropped a rule."],
  });
  const carried = await carriedConvergenceProgress(
    "/unused",
    predecessor(before, {
      normalizationCursor: "docs/c.md",
      normalizationRejections: {
        "docs/b.md": rejection("docs/b.md"),
        "docs/c.md": rejection("docs/c.md"),
        "docs/gone.md": { ...rejection("docs/d.md") },
      },
      // A reviewed batch is bound to the snapshot its review saw, so it never goes along (ADR-0901).
      normalizationBatch: { paths: ["docs/d.md"] },
      normalizationAcceptedCandidateId: "candidate",
      normalizationReview: { decisions: [] },
      normalizationDocumentLimit: 1,
    }),
    baseline({ ...before, "docs/c.md": "c edited" }),
  );
  expect(carried).toEqual({
    normalizationCursor: "docs/c.md",
    normalizationRejections: { "docs/b.md": rejection("docs/b.md") },
  });
});

it("carries verification refusals only under the logic that met them (ADR-0919)", async () => {
  const verification = {
    evaluationContract: "adr-0532:aaaa",
    failedCommand: { suiteId: "docs", commandId: "docs-check" },
  };
  const reviewed = { contentHash: hash("b"), attempts: 1, reasons: ["Lost a rule."] };
  const refused = {
    ...reviewed,
    verification: { attempts: 1, reasons: ["The suite failed."], ...verification },
  };
  const parked: ParkedConvergenceSource = {
    stage: "normalization",
    path: "docs/c.md",
    contentHash: hash("c"),
    reason: "verification_failed",
    attempts: 3,
    reasons: ["The suite failed."],
    verification,
  };
  const carry = () =>
    carriedConvergenceProgress(
      "/unused",
      predecessor(before, {
        normalizationRejections: { "docs/b.md": refused },
        parkedSources: [parked],
      }),
      baseline(before),
    );
  expect(await carry()).toEqual({
    normalizationRejections: { "docs/b.md": refused },
    parkedSources: [parked],
  });
  logic.contract = "adr-0532:bbbb";
  expect(await carry()).toEqual({ normalizationRejections: { "docs/b.md": reviewed } });
});

it("carries no normalization progress where none was made", async () => {
  expect(
    await carriedConvergenceProgress(
      "/unused",
      predecessor(before, { normalizationCursor: "", normalizationRejections: {} }),
      baseline(before),
    ),
  ).toEqual({});
});

it("uses a retry only for a workset holding exactly the bytes it judged", () => {
  const judgedRetry = retry(["docs/b.md", "docs/c.md"], 1);
  expect(
    canonicalReviewRetryFor(
      { canonicalReviewRetry: judgedRetry },
      1,
      judged(before, ["docs/b.md", "docs/c.md"]),
    ),
  ).toBe(judgedRetry);
  for (const workset of [
    judged(before, ["docs/b.md", "docs/c.md", "docs/d.md"]),
    judged(before, ["docs/b.md"]),
    [...judged(before, ["docs/b.md"]), { path: "docs/c.md", contentHash: hash("c edited") }],
  ])
    expect(canonicalReviewRetryFor({ canonicalReviewRetry: judgedRetry }, 1, workset)).toBeNull();
  expect(
    canonicalReviewRetryFor(
      { canonicalReviewRetry: judgedRetry },
      2,
      judged(before, ["docs/b.md", "docs/c.md"]),
    ),
  ).toBe(null);
  // A retry recorded before retries named their bytes applies by offset, as it did before.
  const { sources: _sources, ...legacy } = judgedRetry;
  expect(
    canonicalReviewRetryFor({ canonicalReviewRetry: legacy }, 1, judged(before, ["docs/d.md"])),
  ).toBe(legacy);
});

it("gives a carried retry no workset that holds a source it never judged (pli_8f7dfbc1)", async () => {
  // The 512 KB bound makes the rejected workset [a, b]; only c, outside it, then shrinks, so the
  // successor's workset at the same offset is [a, b, c].
  const root = await mkdtemp(join(tmpdir(), "lervo-carry-workset-"));
  try {
    const kb = 1024;
    const files = (c: number) => ({
      "docs/a.md": "a".repeat(200 * kb),
      "docs/b.md": "b".repeat(200 * kb),
      "docs/c.md": "c".repeat(c * kb),
    });
    const ceilings = { maximumDocuments: 8, maximumSourceBytes: 512 * kb, maximumProviderCalls: 8 };
    const workset = async (bytes: Record<string, string>, state: KnowledgeConvergenceInput) => {
      for (const [path, text] of Object.entries(bytes)) {
        await mkdir(dirname(join(root, path)), { recursive: true });
        await writeFile(join(root, path), text);
      }
      const sources = convergenceAssessmentSources(state);
      const window = canonicalWorksetWindow(sources, 0, [], state);
      return {
        offset: window.offset,
        sources: prepareCanonicalAssessmentSources({
          repositoryRoot: root,
          sources,
          offset: window.offset,
          ceilings: { ...ceilings, maximumDocuments: window.maximumDocuments } as never,
        }),
      };
    };
    const first = predecessor(files(200), {});
    const rejected = await workset(files(200), first);
    expect(rejected.sources.map(({ path }) => path)).toEqual(["docs/a.md", "docs/b.md"]);
    const recorded = {
      offset: rejected.offset,
      count: 1,
      rationale: "Rejected.",
      sources: rejected.sources.map(({ path, contentHash }) => ({ path, contentHash })),
    };
    expect(
      canonicalReviewRetryFor(
        { canonicalReviewRetry: recorded },
        rejected.offset,
        rejected.sources,
      ),
    ).toBe(recorded);
    const successorBaseline = baseline(files(50));
    const carried = await carriedConvergenceProgress(
      root,
      predecessor(files(200), { canonicalReviewRetry: recorded }),
      successorBaseline,
    );
    expect(carried.canonicalReviewRetry).toMatchObject({ offset: 0 });
    const successor = {
      ...first,
      obligationId: "kconv_successor",
      baseline: successorBaseline,
      snapshotHash: successorBaseline.sourceSnapshotHash,
      stageData: carried,
    };
    const next = await workset(files(50), successor);
    expect(next.sources.map(({ path }) => path)).toEqual(["docs/a.md", "docs/b.md", "docs/c.md"]);
    expect(canonicalReviewRetryFor(carried, next.offset, next.sources)).toBe(null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
