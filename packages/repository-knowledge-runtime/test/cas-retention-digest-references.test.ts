import { utimes, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  canonicalJson,
  putConvergenceStageResult,
  openedConvergenceInput,
  putConvergenceInput,
  sha256,
  type KnowledgeConvergenceInput,
} from "@lervo/repository-knowledge";
import { planProjectConvergenceArtifactRetention } from "../src/cas-retention-plan.js";
import {
  readConvergenceAssignmentResult,
  readConvergenceStageArtifact,
} from "../src/convergence-stage-artifact.js";
import { finishRetention, oldDate, retentionFixture } from "./cas-retention-fixture.js";

type Fixture = Awaited<ReturnType<typeof retentionFixture>>;

const fixtures: Fixture[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const f of fixtures.splice(0)) await f.dispose();
});
async function fixture() {
  const f = await retentionFixture();
  fixtures.push(f);
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-10-25T00:00:00Z"));
  return f;
}

async function age(f: Fixture, hash: string) {
  const path = resolve(f.storage.paths.cas, "sha256", hash.slice(7, 9), hash.slice(9));
  await utimes(path, oldDate, oldDate);
}

/** Every object the referenced form wrote is past grace, like the fixture's own objects. */
async function stored(f: Fixture, written: string[]) {
  for (const hash of written) await age(f, hash);
}

function referencedState(obligationId: string, round: number): KnowledgeConvergenceInput {
  const sources = Array.from({ length: 400 }, (_, index) => ({
    path: `docs/source-${index}.md`,
    contentHash: sha256(`source ${index}`),
    kind: "text" as const,
  }));
  return openedConvergenceInput(
    {
      schemaVersion: 1,
      obligationId,
      baseline: {
        schemaVersion: 1,
        projectId: "prj_retention_fixture",
        sourceSnapshotId: "ksnap_fixture",
        sourceSnapshotHash: sha256("snapshot"),
        policyHash: sha256("policy"),
        debtDigest: sha256("debt"),
        delegationHash: sha256("delegation"),
        debtCounts: { canonicalization: 1, normalization: 0, lifecycle: 0, historical: 0 },
        sources,
        normalizationPaths: [],
        historicalEvents: [],
      },
      snapshotHash: sha256("snapshot"),
      receipts: [],
      stageData: { round, canonicalBatch: { sources } },
    },
    true,
  );
}

/** A stage result record as the workforce writes it, aged past grace. */
async function storedRecord(f: Fixture, result: Parameters<typeof putConvergenceStageResult>[1]) {
  const stored = await putConvergenceStageResult(f.artifacts, result);
  await age(f, stored.contentHash);
  return {
    contentHash: stored.contentHash,
    uri: `lervo-cas://sha256/${stored.contentHash.slice(7)}`,
  };
}

/** Writes through the production writer and returns every hash it stored, parts included. */
async function writeInput(f: Fixture, state: KnowledgeConvergenceInput) {
  const written: string[] = [];
  const artifacts = {
    put: async (content: string | Uint8Array) => {
      const result = await f.artifacts.put(content);
      written.push(result.contentHash);
      return result;
    },
  };
  const input = await putConvergenceInput(artifacts, state);
  await stored(f, written);
  return { hash: input.contentHash, parts: written.slice(0, -1) };
}

it("keeps every referenced part and the input a retained record names, and collects the rest", async () => {
  const f = await fixture();
  const obligationId = "kconv_referenced";
  const first = await writeInput(f, referencedState(obligationId, 1));
  const latest = await writeInput(f, referencedState(obligationId, 2));
  // The obsolete input shares the baseline and batch parts with the latest one.
  expect(first.parts).toEqual(latest.parts);
  expect(first.parts).toHaveLength(2);
  f.event("repository.knowledge.baseline.requested", {
    obligationId,
    inputArtifactHash: first.hash,
  });
  f.event("repository.knowledge.stage.recorded", {
    obligationId,
    stage: "assessment",
    state: "current",
    inputArtifactHash: first.hash,
    resultArtifactHash: first.hash,
  });
  f.event("assignment.created", {
    assignmentId: "asn_referenced_latest",
    convergenceObligationId: obligationId,
    convergenceInputArtifactHash: latest.hash,
  });
  const record = await storedRecord(f, {
    state: "current",
    input: referencedState(obligationId, 2),
    assignmentId: "asn_referenced_latest",
    leaseGeneration: sha256("lease"),
    failureCode: null,
    dependencyHash: null,
    nextStage: null,
  });
  f.event("assignment.completed", {
    assignmentId: "asn_referenced_latest",
    status: "completed",
    artifactHashes: [record.contentHash],
  });
  f.event("repository.knowledge.stage.recorded", {
    obligationId,
    stage: "lifecycle_verification",
    state: "current",
    assignmentId: "asn_referenced_latest",
    inputArtifactHash: latest.hash,
    resultArtifactHash: latest.hash,
  });
  f.event("repository.knowledge.convergence.recorded", {
    obligationId,
    terminalState: "current",
    lifecycleReceiptDigest: latest.hash,
  });

  const plan = await planProjectConvergenceArtifactRetention(f.storage, new Date("2026-11-18"));
  expect(plan.collectable.objects).toBe(1);
  expect(await finishRetention(f.storage)).toMatchObject({
    status: "collected",
    removedObjects: 1,
  });
  // Only the obsolete input goes; the parts it shared stay with the latest input and its record.
  expect(await f.artifacts.has(`lervo-cas://sha256/${first.hash.slice(7)}`)).toBe(false);
  for (const hash of [latest.hash, record.contentHash, ...latest.parts])
    expect(await f.artifacts.has(`lervo-cas://sha256/${hash.slice(7)}`)).toBe(true);

  // Readers restore the embedded fields from the referenced parts.
  const read = await readConvergenceStageArtifact(f.artifacts, latest.hash);
  expect(read).toMatchObject({ state: "available" });
  expect(read.state === "available" && canonicalJson(read.value)).toBe(
    canonicalJson(referencedState(obligationId, 2)),
  );
  const result = await readConvergenceAssignmentResult(f.artifacts, record.contentHash);
  expect(result).toMatchObject({
    state: "available",
    value: { assignmentId: "asn_referenced_latest", input: { obligationId } },
  });
  expect(result.state === "available" && "obligationId" in (result.value as object)).toBe(false);
});

it("collects a superseded referenced stage result by its own classification", async () => {
  const f = await fixture();
  const obligationId = "kconv_superseded";
  f.event("repository.knowledge.baseline.requested", { obligationId });
  const parts = new Set<string>();
  for (const [assignmentId, round] of [
    ["asn_superseded_old", 1],
    ["asn_superseded_latest", 2],
  ] as const) {
    const input = await writeInput(f, referencedState(obligationId, round));
    for (const part of input.parts) parts.add(part);
    f.event("assignment.created", {
      assignmentId,
      convergenceObligationId: obligationId,
      convergenceInputArtifactHash: input.hash,
    });
  }
  const old = await storedRecord(f, {
    state: "current",
    input: referencedState(obligationId, 1),
    assignmentId: "asn_superseded_old",
    leaseGeneration: sha256("lease"),
    failureCode: null,
    dependencyHash: null,
    nextStage: null,
  });
  f.event("assignment.completed", {
    assignmentId: "asn_superseded_old",
    status: "completed",
    artifactHashes: [old.contentHash],
  });
  f.event("repository.knowledge.stage.recorded", {
    obligationId,
    stage: "assessment",
    state: "current",
    assignmentId: "asn_superseded_old",
  });
  f.event("repository.knowledge.stage.recorded", {
    obligationId,
    stage: "lifecycle_verification",
    state: "current",
    assignmentId: "asn_superseded_latest",
  });
  f.event("repository.knowledge.convergence.recorded", { obligationId, terminalState: "current" });

  const plan = await planProjectConvergenceArtifactRetention(f.storage, new Date("2026-11-18"));
  expect(plan.collectable.byReason.stage_result_superseded.objects).toBeGreaterThanOrEqual(1);
  await finishRetention(f.storage);
  expect(await f.artifacts.has(old.uri)).toBe(false);
  // The parts are never retention candidates: no event names them, so no pass removes them.
  expect(parts.size).toBe(2);
  for (const hash of parts)
    expect(await f.artifacts.has(`lervo-cas://sha256/${hash.slice(7)}`)).toBe(true);
});

it("reads an absent part as an absent body and a corrupt part as invalid", async () => {
  const f = await fixture();
  const state = referencedState("kconv_parts", 1);
  const input = await writeInput(f, state);
  const missing = {
    get: async (uri: string) => {
      if (uri.endsWith(state.baselineArtifactHash!.slice(7)))
        throw Object.assign(new Error("absent"), { code: "not_found" });
      return f.artifacts.get(uri);
    },
  } as typeof f.artifacts;
  expect(await readConvergenceStageArtifact(missing, input.hash)).toEqual({
    state: "input_unavailable",
  });
  const corrupt = {
    get: async (uri: string) =>
      uri.endsWith(state.baselineArtifactHash!.slice(7))
        ? new TextEncoder().encode("{}")
        : f.artifacts.get(uri),
  } as typeof f.artifacts;
  expect(await readConvergenceStageArtifact(corrupt, input.hash)).toEqual({ state: "invalid" });
});

it("releases an input that only a released record names, and keeps one a retained record names", async () => {
  const f = await fixture();
  const obligationId = "kconv_orphan";
  f.event("repository.knowledge.baseline.requested", { obligationId });
  const assignments = ["asn_orphan_old", "asn_orphan_kept", "asn_orphan_latest"] as const;
  for (const [round, assignmentId] of assignments.entries()) {
    const input = await writeInput(f, referencedState(obligationId, round));
    f.event("assignment.created", {
      assignmentId,
      convergenceObligationId: obligationId,
      convergenceInputArtifactHash: input.hash,
    });
  }
  const result = (assignmentId: string, round: number) =>
    storedRecord(f, {
      state: "current",
      input: referencedState(obligationId, round + 10),
      assignmentId,
      leaseGeneration: sha256("lease"),
      failureCode: null,
      dependencyHash: null,
      nextStage: null,
    });
  // The owner settled neither record's input, so no convergence event names either one.
  const orphan = await result("asn_orphan_old", 1);
  const named = await result("asn_orphan_kept", 2);
  const orphanInput = await writeInput(f, referencedState(obligationId, 11));
  const keptInput = await writeInput(f, referencedState(obligationId, 12));
  // A live workforce record outside the store still names the second input.
  await writeFile(
    resolve(f.root, ".lervo", "kept-reference.json"),
    JSON.stringify({ input: keptInput.hash }),
  );
  for (const [assignmentId, record] of [
    ["asn_orphan_old", orphan],
    ["asn_orphan_kept", named],
  ] as const)
    f.event("assignment.completed", {
      assignmentId,
      status: "completed",
      artifactHashes: [record.contentHash],
    });
  f.event("repository.knowledge.stage.recorded", {
    obligationId,
    stage: "lifecycle_verification",
    state: "current",
    assignmentId: "asn_orphan_latest",
  });
  f.event("repository.knowledge.convergence.recorded", { obligationId, terminalState: "current" });

  await finishRetention(f.storage);
  for (const uri of [orphan.uri, named.uri, `lervo-cas://sha256/${orphanInput.hash.slice(7)}`])
    expect(await f.artifacts.has(uri)).toBe(false);
  for (const hash of [keptInput.hash, ...keptInput.parts])
    expect(await f.artifacts.has(`lervo-cas://sha256/${hash.slice(7)}`)).toBe(true);
});
