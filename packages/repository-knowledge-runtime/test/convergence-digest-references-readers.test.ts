import { expect, it } from "vitest";
import {
  openedConvergenceInput,
  putConvergenceInput,
  sha256,
  type KnowledgeConvergenceInput,
} from "@lervo/repository-knowledge";
import type { EventEnvelope } from "@lervo/schemas";
import type { ArtifactStore, OutboxStore } from "@lervo/storage-contract";

import { hasCanonicalNormalizationLineage } from "../src/canonical-normalization-lineage.js";
import type { ConvergenceRuntimeContext } from "../src/stage-context.js";

const before = sha256("before");
const after = sha256("after");
const sources = Array.from({ length: 300 }, (_, index) => ({
  path: index === 0 ? "docs/a.md" : `docs/source-${index}.md`,
  contentHash: index === 0 ? after : sha256(`source ${index}`),
  kind: "text" as const,
}));

function store() {
  const cas = new Map<string, Uint8Array>();
  const artifacts = {
    put: async (content: string | Uint8Array) => {
      const bytes = typeof content === "string" ? Buffer.from(content) : content;
      const contentHash = sha256(bytes);
      const uri = `lervo-cas://sha256/${contentHash.slice(7)}`;
      cas.set(uri, bytes);
      return { uri, contentHash, byteCount: bytes.byteLength, created: true };
    },
    get: async (uri: string) => {
      const bytes = cas.get(uri);
      if (!bytes) throw Object.assign(new Error("absent"), { code: "not_found" });
      return bytes;
    },
  } as unknown as ArtifactStore;
  return { cas, artifacts };
}

function referenced(stageData: Record<string, unknown> = {}): KnowledgeConvergenceInput {
  return openedConvergenceInput(
    {
      schemaVersion: 1,
      obligationId: "kconv_lineage",
      snapshotHash: sha256("snapshot"),
      receipts: [],
      stageData,
      baseline: {
        schemaVersion: 1,
        projectId: "prj_lineage",
        sourceSnapshotId: "snap",
        sourceSnapshotHash: sha256("snapshot"),
        policyHash: sha256("policy"),
        debtDigest: sha256("debt"),
        delegationHash: sha256("delegation"),
        debtCounts: { canonicalization: 0, normalization: 1, lifecycle: 0, historical: 0 },
        sources,
        normalizationPaths: [],
        historicalEvents: [],
      },
    },
    true,
  );
}

/** A settled normalization_apply stage whose result is stored in the referenced form. */
async function settledNormalization() {
  const { cas, artifacts } = store();
  const state = referenced();
  const proof = await artifacts.put(
    JSON.stringify({
      obligationId: state.obligationId,
      stage: "normalization_apply",
      resultSnapshotHash: state.snapshotHash,
      delegationHash: state.baseline.delegationHash,
      approvedEffects: [{ path: "docs/a.md", beforeHash: before, afterHash: after }],
      proof: {
        receipt: { operation: "normalize_documents", updated: ["docs/a.md"], created: [] },
        review: { reviewerAgentId: "reviewer" },
        verification: ["checked"],
      },
    }),
  );
  const result = await putConvergenceInput(artifacts, {
    ...state,
    receipts: [
      {
        stage: "normalization_apply",
        artifactHash: proof.contentHash,
        snapshotHash: state.snapshotHash,
      },
    ],
    stageData: {
      settledAssignment: { agentId: "generator", assignmentId: "assignment", status: "completed" },
    },
  });
  const event = {
    seq: 1,
    type: "repository.knowledge.stage.recorded",
    payload: {
      obligationId: state.obligationId,
      stage: "normalization_apply",
      state: "current",
      assignmentId: "assignment",
      snapshotHash: state.snapshotHash,
      resultArtifactHash: result.contentHash,
    },
  } as unknown as EventEnvelope;
  const events = {
    latest: () => event,
    list: (options: { afterSeq?: number } = {}) => ((options.afterSeq ?? 0) < 1 ? [event] : []),
  } as unknown as OutboxStore;
  const context = { storage: { artifacts, events } } as unknown as ConvergenceRuntimeContext;
  return { cas, state, result, context };
}

it("proves normalization lineage from a referenced normalization_apply result", async () => {
  const { state, result, cas, context } = await settledNormalization();
  const stored = JSON.parse(
    Buffer.from(cas.get(`lervo-cas://sha256/${result.contentHash.slice(7)}`)!).toString("utf8"),
  ) as Record<string, unknown>;
  expect(stored.baseline).toBeUndefined();
  // Canonical preflight, workspace and integration recovery all ask this question.
  expect(await hasCanonicalNormalizationLineage(context, state, "docs/a.md", before, after)).toBe(
    true,
  );
});

it("refuses lineage as uncertain when a referenced part is corrupt", async () => {
  const { state, cas, context } = await settledNormalization();
  cas.set(`lervo-cas://sha256/${state.baselineArtifactHash!.slice(7)}`, Buffer.from("{}"));
  await expect(
    hasCanonicalNormalizationLineage(context, state, "docs/a.md", before, after),
  ).rejects.toMatchObject({ code: "knowledge_effect_uncertain" });
});

/**
 * The 0.70.0 owner's input loader, unchanged: it reads only the embedded form. It runs before the
 * owner's stage `try`, so its plain error stops the cycle before any stage or provider call.
 */
function embeddedOnlyLoader(bytes: Uint8Array, projectId: string, obligationId: string) {
  const value = JSON.parse(
    new TextDecoder("utf8", { fatal: true }).decode(bytes),
  ) as KnowledgeConvergenceInput;
  if (
    value.schemaVersion !== 1 ||
    value.obligationId !== obligationId ||
    value.baseline?.projectId !== projectId ||
    !Array.isArray(value.receipts) ||
    value.stageData === null ||
    typeof value.stageData !== "object"
  )
    throw new Error("The convergence input identity is invalid.");
  return value;
}

it("makes an embedded-only reader refuse a referenced input instead of reading it", async () => {
  const { cas, artifacts } = store();
  const state = referenced({ canonicalBatch: { sources } });
  const stored = await putConvergenceInput(artifacts, state);
  const bytes = cas.get(`lervo-cas://sha256/${stored.contentHash.slice(7)}`)!;
  expect(() => embeddedOnlyLoader(bytes, "prj_lineage", state.obligationId)).toThrow(
    "The convergence input identity is invalid.",
  );
  // The same reader still reads the embedded form this release writes.
  const { baselineArtifactHash: _marker, ...embedded } = state;
  const plain = await putConvergenceInput(artifacts, embedded);
  expect(
    embeddedOnlyLoader(
      cas.get(`lervo-cas://sha256/${plain.contentHash.slice(7)}`)!,
      "prj_lineage",
      state.obligationId,
    ).baseline.sources,
  ).toHaveLength(sources.length);
});
