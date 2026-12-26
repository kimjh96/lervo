import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it } from "vitest";
import { knowledgeConvergenceStages, type KnowledgeConvergenceStage } from "@lervo/schemas";
import type { ArtifactStore } from "@lervo/storage-contract";

import { SQLiteEventStore } from "../../event-store-sqlite/src/index.js";
import { canonicalJson, sha256 } from "../src/integrity.js";
import { processKnowledgeConvergence } from "../src/knowledge-convergence-owner.js";
import {
  convergenceInputArtifactHash,
  putConvergenceStageResult,
  resolveConvergenceInput,
} from "../src/knowledge-convergence-artifact.js";
import type {
  KnowledgeConvergenceBaseline,
  KnowledgeConvergenceHost,
  KnowledgeConvergenceInput,
} from "../src/knowledge-convergence-contract.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** About the size of the lervo repository's private baseline on 2026-11-29: 8,000 sources. */
const SOURCES = Array.from({ length: 8_000 }, (_, index) => ({
  path: `docs/area-${index % 40}/document-${index}.md`,
  contentHash: sha256(`source ${index}`),
  kind: "text" as const,
}));
/** Canonical review repeats its stage once per bounded batch, as a real obligation does. */
const REVIEW_BATCHES = 6;

function baseline(projectId: string, debt: boolean): KnowledgeConvergenceBaseline {
  return {
    schemaVersion: 1,
    projectId,
    sourceSnapshotId: "ksnap_fixture",
    sourceSnapshotHash: sha256("unchanged source"),
    sourceCommit: "0".repeat(40),
    policyHash: sha256("policy"),
    debtDigest: sha256(debt ? "debt" : "none"),
    delegationHash: sha256("delegation"),
    debtCounts: { canonicalization: debt ? 1 : 0, normalization: 0, lifecycle: 0, historical: 0 },
    sources: SOURCES,
    assessmentPaths: SOURCES.slice(0, 2_000).map((source) => source.path),
    sourceDispositions: SOURCES.map((source) => ({
      ...source,
      kind: "semantic_source" as const,
      reason: "repository_markdown",
    })),
    normalizationPaths: [],
    historicalEvents: [],
  };
}

const assignment = (stage: string, round: number) =>
  `asn_${sha256(`${stage} ${round}`).slice(7, 31)}`;

async function measure(digestReferences: boolean, switchAt = Infinity) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-convergence-growth-"));
  roots.push(root);
  const projectId = "prj_0123456789abcdef";
  const events = await SQLiteEventStore.open({
    path: resolve(root, "events.sqlite"),
    projectId,
    writableEventSchemaVersion: 4,
  });
  const cas = new Map<string, Uint8Array>();
  const artifacts: ArtifactStore = {
    put: async (content) => {
      const bytes = typeof content === "string" ? Buffer.from(content) : content;
      const contentHash = sha256(bytes);
      const uri = `lervo-cas://sha256/${contentHash.slice(7)}`;
      const created = !cas.has(uri);
      cas.set(uri, bytes);
      return { uri, contentHash, byteCount: bytes.byteLength, created };
    },
    putStream: async () => {
      throw new Error("unused");
    },
    has: async (uri) => cas.has(uri),
    get: async (uri) => cas.get(uri)!,
  };
  let settled = false;
  let reviews = 0;
  const host: KnowledgeConvergenceHost = {
    discover: async () => baseline(projectId, !settled),
    assertCurrent: async () => {},
    assertSettlement: () => {},
    assertSettlementAuthority: () => {},
    dependencyCurrent: async () => true,
    runStage: async (stage, input, assertLease) => {
      assertLease();
      const proof = await artifacts.put(
        canonicalJson({
          schemaVersion: 1,
          obligationId: input.obligationId,
          stage,
          sourceSnapshotHash: input.snapshotHash,
          resultSnapshotHash: input.snapshotHash,
          policyHash: input.baseline.policyHash,
          delegationHash: input.baseline.delegationHash,
          round: reviews,
        }),
      );
      const batch = Math.floor(reviews / 2);
      const repeat = stage === "canonical_review" && ++reviews < REVIEW_BATCHES;
      const state: KnowledgeConvergenceInput = {
        ...input,
        receipts: [
          ...input.receipts.filter((receipt) => receipt.stage !== stage),
          { stage, artifactHash: proof.contentHash, snapshotHash: input.snapshotHash },
        ],
        stageData: {
          ...input.stageData,
          // A later stage's own capture: the same sources at another HEAD, about 0.9 MB.
          sourceCapture: { head: "1".repeat(40), snapshotHash: sha256("own"), sources: SOURCES },
          // A review batch and its bounded context, shared by the review and its integration.
          canonicalBatch: {
            offset: batch,
            context: SOURCES.slice(batch * 500, batch * 500 + 500).map((source) => ({
              ...source,
              excerpt: `${source.path} `.repeat(8),
            })),
          },
          settledAssignment: { assignmentId: assignment(stage, reviews), status: "completed" },
        },
      };
      if (stage === "lifecycle_verification") settled = true;
      const index = knowledgeConvergenceStages.indexOf(stage);
      const result = {
        state: "current" as const,
        input: state,
        assignmentId: assignment(stage, reviews),
        leaseGeneration: sha256(`lease ${stage} ${reviews}`),
        failureCode: null,
        dependencyHash: null,
        nextStage: repeat
          ? stage
          : ((knowledgeConvergenceStages[index + 1] ?? null) as KnowledgeConvergenceStage | null),
        ...(settled ? { knowledgeSnapshotHash: input.snapshotHash } : {}),
      };
      // The assignment's own result record, as `withConvergenceAssignment` stores it.
      await putConvergenceStageResult(artifacts, result);
      return result;
    },
  };
  const bytes = () => [...cas.values()].reduce((total, body) => total + body.byteLength, 0);
  const perCycle: number[] = [];
  for (let cycle = 0; cycle < 24; cycle++) {
    const before = bytes();
    await processKnowledgeConvergence({
      events,
      artifacts,
      host,
      workerId: "worker",
      writableEventSchemaVersion: 4,
      maximumStages: 1,
      // A host that turns references on mid-obligation keeps that obligation's form.
      digestReferences: cycle >= switchAt ? !digestReferences : digestReferences,
    });
    perCycle.push(bytes() - before);
  }
  const latest = events.latest()!;
  events.close();
  return { perCycle, settled, latest, cas, artifacts };
}

it("bounds CAS growth per convergence cycle over an unchanged repository", async () => {
  const embedded = await measure(false);
  const referenced = await measure(true);
  expect(embedded.settled).toBe(true);
  expect(referenced.settled).toBe(true);
  const stages = knowledgeConvergenceStages.length + REVIEW_BATCHES - 1;
  const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0);
  const average = (values: number[]) => Math.round(total(values) / values.length);
  // The first cycle opens the obligation and runs its first stage; the baseline is new bytes.
  const later = (run: { perCycle: number[] }) => run.perCycle.slice(1, stages);
  // Measured on this fixture: 8.0 MB per stage embedded; 1.8 KB per stage referenced, plus about
  // 0.2 MB once for each new review batch's context.
  expect(average(later(embedded))).toBeGreaterThan(6_000_000);
  expect(average(later(referenced))).toBeLessThan(80_000);
  expect(Math.max(...later(referenced))).toBeLessThan(200_000);
  expect(total(later(referenced))).toBeLessThan(total(later(embedded)) / 100);
  // The first cycle stores the baseline and the capture once instead of twice.
  expect(referenced.perCycle[0]).toBeLessThan(embedded.perCycle[0]! / 2);
  // After the obligation settles, a cycle over the unchanged repository writes nothing.
  expect(referenced.perCycle.slice(stages + 1)).toEqual(
    Array(referenced.perCycle.length - stages - 1).fill(0),
  );
  expect(embedded.perCycle.slice(stages + 1)).toEqual(
    Array(embedded.perCycle.length - stages - 1).fill(0),
  );
});

it("stores each referenced input under the hash its readers compute and reads it back whole", async () => {
  const run = await measure(true);
  const hash = run.latest.payload.lifecycleReceiptDigest as string;
  const stored = JSON.parse(
    Buffer.from(run.cas.get(`lervo-cas://sha256/${hash.slice(7)}`)!).toString("utf8"),
  ) as Record<string, unknown>;
  expect(stored.baseline).toBeUndefined();
  expect(stored.baselineArtifactHash).toMatch(/^sha256:[a-f0-9]{64}$/u);
  const input = (await resolveConvergenceInput(run.artifacts, stored)) as KnowledgeConvergenceInput;
  expect(input.baseline.sources).toHaveLength(SOURCES.length);
  expect((input.stageData.sourceCapture as { sources: unknown[] }).sources).toHaveLength(
    SOURCES.length,
  );
  expect(convergenceInputArtifactHash(input)).toBe(hash);
  // An embedded input keeps the hash every earlier release computed for it.
  const { baselineArtifactHash: _marker, ...embedded } = input;
  expect(convergenceInputArtifactHash(embedded)).toBe(sha256(canonicalJson(embedded)));
});

it("keeps an obligation opened in the embedded form embedded after references turn on", async () => {
  const run = await measure(false, 3);
  expect(run.settled).toBe(true);
  const inputs = [...run.cas.values()]
    .map((body) => JSON.parse(Buffer.from(body).toString("utf8")) as Record<string, unknown>)
    .filter((value) => "receipts" in value && "obligationId" in value);
  expect(inputs.length).toBeGreaterThan(knowledgeConvergenceStages.length);
  for (const input of inputs) {
    expect(input.baseline).toBeDefined();
    expect(input.baselineArtifactHash).toBeUndefined();
  }
});
