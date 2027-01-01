import { rm } from "node:fs/promises";

import type { KnowledgeConvergenceInput } from "@lervo/repository-knowledge";
import { afterEach, expect, it } from "vitest";

import { discoverConvergenceBaseline } from "../src/baseline.js";
import { assessCanonicalBaseline } from "../src/canonical-assessment.js";
import { convergenceSourceObservation } from "../src/source-observation.js";
import type { ConvergenceRuntimeContext } from "../src/stage-context.js";
import { fixture } from "./fixture.js";

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

it("ends the canonical stages in one look at the repository when nothing is left to assess (ADR-1213)", async () => {
  const f = await fixture(true);
  fixtures.push(f);
  const baseline = await discoverConvergenceBaseline(f.root, f.events, f.artifacts);
  baseline.assessmentPaths = [];
  const state: KnowledgeConvergenceInput = {
    schemaVersion: 1,
    obligationId: "kconv_empty",
    baseline,
    snapshotHash: baseline.sourceSnapshotHash,
    stageData: {},
    receipts: [],
  };
  const context: ConvergenceRuntimeContext = {
    storage: f.storage,
    provider: "claude",
    signal: new AbortController().signal,
    liveWorkPending: async () => false,
    assertSourceExact: () => {},
    assertSourceCurrent: async () => {},
  };
  const observed = convergenceSourceObservation(context);
  let looks = 0;
  context.sourceObservation = {
    ...observed,
    current: async (policyHash) => {
      looks += 1;
      return observed.current(policyHash);
    },
  };

  const result = await assessCanonicalBaseline(context, state, () => {});

  expect(looks).toBe(1);
  expect(result).toMatchObject({
    state: "current",
    nextStage: "normalization_generation",
    input: { stageData: { canonicalBatch: null, canonicalApproval: null, canonicalOffset: 0 } },
  });
  // Every stage keeps a receipt of its own: an obligation ends with one of each.
  const receipts = await Promise.all(
    result.input.receipts.map(async ({ stage, artifactHash }) => {
      const uri = `lervo-cas://sha256/${artifactHash.slice("sha256:".length)}`;
      const receipt = JSON.parse(new TextDecoder().decode(await f.artifacts.get(uri)));
      return { stage, names: receipt.stage, proof: receipt.proof.status };
    }),
  );
  expect(receipts).toEqual(
    ["assessment", "canonical_review", "canonical_integration"].map((stage) => ({
      stage,
      names: stage,
      proof: "empty_scope",
    })),
  );
});
