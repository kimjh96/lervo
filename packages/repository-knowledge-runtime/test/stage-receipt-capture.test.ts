import { expect, it } from "vitest";
import { sha256, type KnowledgeConvergenceInput } from "@lervo/repository-knowledge";
import type { ArtifactStore } from "@lervo/storage-contract";

import { completeConvergenceStage } from "../src/stage-receipt.js";
import type { ConvergenceSourceCapture } from "../src/source-capture.js";

const sources = [{ path: "docs/a.md", contentHash: sha256("a"), kind: "text" as const }];
const baselineCapture: ConvergenceSourceCapture = {
  head: "0".repeat(40),
  snapshotId: "ksnap_baseline",
  snapshotHash: sha256("baseline snapshot"),
  sources,
};

const artifacts = {
  put: async (content: string | Uint8Array) => ({
    uri: "lervo-cas://sha256/unused",
    contentHash: sha256(content),
    byteCount: content.length,
    created: true,
  }),
} as unknown as ArtifactStore;

function state(stageData: Record<string, unknown>): KnowledgeConvergenceInput {
  return {
    schemaVersion: 1,
    obligationId: "kconv_capture",
    baseline: {
      schemaVersion: 1,
      projectId: "prj_capture",
      sourceSnapshotId: baselineCapture.snapshotId,
      sourceSnapshotHash: baselineCapture.snapshotHash,
      sourceCommit: baselineCapture.head,
      policyHash: sha256("policy"),
      debtDigest: sha256("debt"),
      delegationHash: sha256("delegation"),
      debtCounts: { canonicalization: 1, normalization: 0, lifecycle: 0, historical: 0 },
      sources,
      normalizationPaths: [],
      historicalEvents: [],
    },
    snapshotHash: baselineCapture.snapshotHash,
    receipts: [],
    stageData,
  };
}

const complete = (input: KnowledgeConvergenceInput, capture: ConvergenceSourceCapture) =>
  completeConvergenceStage({
    sources: {
      exact: () => capture,
      evidence: async () => capture,
      current: async () => capture,
      noteChange: () => {},
    },
    artifacts,
    state: input,
    stage: "assessment",
    nextStage: null,
    stageData: { settled: true },
    proof: {},
  });

it("leaves out a capture equal to the baseline's and drops an earlier stage's capture", async () => {
  const earlier = { ...baselineCapture, head: "1".repeat(40), snapshotHash: sha256("own") };
  const result = await complete(state({ sourceCapture: earlier, kept: 1 }), baselineCapture);
  expect(result.input.stageData).toEqual({ kept: 1, settled: true });
});

it("keeps a capture that differs from the baseline's", async () => {
  const moved: ConvergenceSourceCapture = {
    head: "2".repeat(40),
    snapshotId: "ksnap_moved",
    snapshotHash: sha256("moved"),
    sources,
  };
  const input = { ...state({}), snapshotHash: moved.snapshotHash };
  const result = await complete(input, moved);
  expect(result.input.stageData).toEqual({ settled: true, sourceCapture: moved });
});
