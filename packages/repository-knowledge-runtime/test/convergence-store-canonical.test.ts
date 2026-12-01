// Canonical integration under the store's authority (ADR-0687): reviewed drafts become proposals
// in the store; no document, workspace, ref, or commit appears in the repository.
import { execFileSync } from "node:child_process";
import { access, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { canonicalJson, sha256, type KnowledgeConvergenceInput } from "@lervo/repository-knowledge";
import { afterEach, expect, it, vi } from "vitest";

import { discoverConvergenceBaseline } from "../src/baseline.js";
import { integrateCanonicalBaseline } from "../src/canonical-integration-stage.js";
import type { CanonicalBatch } from "../src/canonical-review.js";
import type { ConvergenceKnowledgeStore } from "../src/convergence-store-results.js";
import { commitSettledOutputsAtBoundary } from "../src/settled-output-boundary.js";
import { fixture } from "./fixture.js";

const fixtures: Awaited<ReturnType<typeof fixture>>[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const f of fixtures.splice(0)) {
    await f.storage.close();
    await rm(f.directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

function gitState(root: string): string {
  const run = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  return `${run("status", "--porcelain")}\n${run("for-each-ref", "--format=%(refname) %(objectname)")}`;
}

async function approvedBatch(draftPaths: string[]) {
  const f = await fixture(true);
  fixtures.push(f);
  await writeFile(resolve(f.root, "candidate.ts"), "export const fact = 1;\n");
  const baseline = await discoverConvergenceBaseline(f.root, f.events, f.artifacts);
  baseline.assessmentPaths = ["candidate.ts"];
  const source = baseline.sources.find((item) => item.path === "candidate.ts")!;
  const batch: CanonicalBatch = {
    offset: 0,
    count: 1,
    sources: [source],
    context: [],
    batchId: "store",
    generatorAgentId: "generator",
    assessment: {
      decisions: [
        {
          path: source.path,
          contentHash: source.contentHash,
          disposition: "candidate",
          rationale: "Exact fixture decision.",
          canonicalReferences: [],
        },
      ],
      drafts: draftPaths.map((path) => ({ path, beforeHash: null, content: "# Reviewed\n" })),
    },
  };
  const state: KnowledgeConvergenceInput = {
    schemaVersion: 1,
    obligationId: "kconv_store",
    baseline,
    snapshotHash: baseline.sourceSnapshotHash,
    stageData: {
      canonicalBatch: batch,
      canonicalApproval: {
        assessmentHash: sha256(canonicalJson(batch.assessment)),
        delegationHash: baseline.delegationHash,
        policyHash: baseline.policyHash,
      },
    },
    receipts: [],
  };
  const stored: unknown[] = [];
  const knowledgeStore: ConvergenceKnowledgeStore = {
    version: async () => 0,
    normalizationRecords: async () => [],
    storeNormalization: async () => {
      throw new Error("not expected");
    },
    storeCanonicalization: async (drafts) => {
      stored.push(drafts);
      return {
        storeVersion: 7,
        proposals: drafts.map((draft) => ({ proposalId: "kpr_x", documentPath: draft.path })),
        records: [],
      };
    },
  };
  const context = {
    storage: f.storage,
    provider: "claude" as const,
    signal: new AbortController().signal,
    liveWorkPending: async () => false,
    assertSourceExact: () => {},
    assertSourceCurrent: () => {},
    knowledgeStore,
  };
  return { f, state, batch, stored, context };
}

it("stores approved drafts as proposals and changes nothing in the repository", async () => {
  const { f, state, batch, stored, context } = await approvedBatch(["docs/specs/new-a.md"]);
  const before = gitState(f.root);
  const result = await integrateCanonicalBaseline(context, state, () => {});
  expect(stored).toEqual([batch.assessment.drafts]);
  expect(result).toMatchObject({
    state: "current",
    nextStage: "normalization_generation",
    failureCode: null,
    input: { stageData: { canonicalOffset: 1, canonicalBatch: null } },
  });
  expect(result.input.stageData.canonicalCoverage).toEqual([
    expect.objectContaining({ path: "candidate.ts", disposition: "candidate" }),
  ]);
  const receipt = result.input.receipts.find((item) => item.stage === "canonical_integration")!;
  const proof = JSON.parse(
    Buffer.from(
      await f.artifacts.get(`lervo-cas://sha256/${receipt.artifactHash.slice(7)}`),
    ).toString("utf8"),
  );
  // No byte changed, so the stage approves no effect.
  expect(proof.approvedEffects).toEqual([]);
  expect(proof.proof).toMatchObject({
    status: "stored_as_proposals",
    stored: { storeVersion: 7, proposals: [{ documentPath: "docs/specs/new-a.md" }] },
  });
  await expect(access(resolve(f.root, "docs/specs/new-a.md"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(gitState(f.root)).toBe(before);
});

it("keeps proposals inside the delegation's canonical roots, as written drafts are", async () => {
  const { state, stored, context } = await approvedBatch(["outside/new.md"]);
  await expect(integrateCanonicalBaseline(context, state, () => {})).rejects.toMatchObject({
    code: "knowledge_authority_unavailable",
  });
  expect(stored).toEqual([]);
});

it("commits no settled output at a batch boundary, because none was written", async () => {
  const { f, state, context } = await approvedBatch(["docs/specs/new-a.md"]);
  // A dirty document Lervo did not write must stay the author's, uncommitted.
  await writeFile(resolve(f.root, "docs/specs/draft.md"), "# Someone's draft\n");
  const before = gitState(f.root);
  expect(await commitSettledOutputsAtBoundary(context, state, "assessment")).toBeNull();
  expect(gitState(f.root)).toBe(before);
});
