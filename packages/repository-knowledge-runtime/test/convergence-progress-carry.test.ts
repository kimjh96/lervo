import { expect, it } from "vitest";
import {
  sha256,
  type KnowledgeConvergenceBaseline,
  type KnowledgeConvergenceInput,
} from "@lervo/repository-knowledge";

import { carriedConvergenceProgress } from "../src/convergence-progress-carry.js";
import type { ParkedConvergenceSource } from "../src/convergence-parking.js";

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
    predecessor(before, { canonicalReviewRetry: retry(["docs/b.md", "docs/c.md"], 1) }),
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
