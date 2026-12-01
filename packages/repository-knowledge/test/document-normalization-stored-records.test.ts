// Normalization under the store's authority (ADR-0687): the store's records replace the checkout's
// record files, and a record whose outputs wait as a document proposal settles its source until
// the source changes.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyDocumentNormalizationPlan,
  compileConfiguredDocumentNormalizationCandidate,
  createDocumentNormalizationPlan,
  documentNormalizationRecordPath,
  inspectConfiguredDocumentNormalization,
  sha256,
  type DocumentNormalizationPlan,
  type RepositoryDocumentNormalizationCompiler,
  type StoredDocumentNormalizationRecord,
} from "../src/index.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-normalization-stored-"));
  roots.push(root);
  await applyInitPlan(
    await createInitPlan({
      root,
      projectId: "prj_normalization_stored",
      now: new Date("2026-12-01T00:00:00.000Z"),
    }),
  );
  await mkdir(resolve(root, "docs/operations"), { recursive: true });
  await writeFile(resolve(root, "docs/operations/alpha.md"), "# Alpha\n\nOriginal.\n");
  await writeFile(resolve(root, "docs/operations/beta.md"), "# Beta\n\nOriginal.\n");
  return root;
}

const normalizer: RepositoryDocumentNormalizationCompiler = {
  descriptor: {
    compilerId: "lervo.fixture.document-normalizer",
    compilerVersion: "1",
    compilerBuildId: sha256("document-normalizer-stored-fixture"),
    provider: "codex",
    isolation: "external_no_capabilities",
  },
  async normalize(envelope) {
    return {
      schemaVersion: 1,
      documents: envelope.documents.map((document) => ({
        sourcePath: document.path,
        outputs: [
          {
            path: document.path,
            content: `# Normalized\n\nKeep ${document.path} current.\n`,
            coveredUnitIndexes: document.sourceUnits.map((unit) => unit.index),
          },
        ],
      })),
      telemetry: {
        filesystemReads: 0,
        filesystemWrites: 0,
        shellProcesses: 0,
        networkRequests: 0,
        externalActions: 0,
        toolCalls: 0,
        complete: true,
      },
    };
  },
};

async function plan(
  root: string,
  path: string,
  storedRecords?: readonly StoredDocumentNormalizationRecord[],
): Promise<{
  plan: DocumentNormalizationPlan;
  candidate: Awaited<ReturnType<typeof compileConfiguredDocumentNormalizationCandidate>>;
}> {
  const stored = storedRecords === undefined ? {} : { storedRecords };
  const candidate = await compileConfiguredDocumentNormalizationCandidate({
    repositoryRoot: root,
    compiler: normalizer,
    signal: new AbortController().signal,
    sourcePaths: [path],
    ...stored,
  });
  return {
    candidate,
    plan: await createDocumentNormalizationPlan({
      repositoryRoot: root,
      candidate,
      now: new Date("2026-12-01T01:00:00.000Z"),
      ...stored,
    }),
  };
}

/** The record a plan would write, as the store keeps it. */
function storedRecordOf(planned: DocumentNormalizationPlan): StoredDocumentNormalizationRecord {
  const operation = planned.operations.find((item) =>
    item.path.startsWith(".lervo/knowledge/document-normalizations/"),
  ) as { path: string; content: string };
  return { path: operation.path, content: operation.content };
}

describe("document normalization with the store's records", () => {
  it("ignores the checkout's record files and settles a source whose proposal waits", async () => {
    const root = await repository();
    // Alpha was normalized in the checkout while the repository held its knowledge.
    const alpha = await plan(root, "docs/operations/alpha.md");
    await applyDocumentNormalizationPlan({
      plan: alpha.plan,
      candidate: alpha.candidate,
      approvals: alpha.plan.items.map(({ operationId, approvalHash }) => ({
        operationId,
        approvalHash,
      })),
      now: new Date("2026-12-01T01:00:00.000Z"),
      recordApplied: () => undefined,
    });
    expect(
      (await inspectConfiguredDocumentNormalization({ repositoryRoot: root })).pendingDocuments,
    ).toEqual(["docs/operations/beta.md"]);
    // Under the store's authority the store's records are the only ones read.
    expect(
      (await inspectConfiguredDocumentNormalization({ repositoryRoot: root, storedRecords: [] }))
        .pendingDocuments,
    ).toEqual(["docs/operations/alpha.md", "docs/operations/beta.md"]);

    // Beta's result is stored, not written: its record settles beta while beta keeps its bytes.
    const beta = await plan(root, "docs/operations/beta.md", []);
    const record = storedRecordOf(beta.plan);
    expect(documentNormalizationRecordPath(record.content)).toBe(record.path);
    const inspection = await inspectConfiguredDocumentNormalization({
      repositoryRoot: root,
      storedRecords: [record],
    });
    expect(inspection.pendingDocuments).toEqual(["docs/operations/alpha.md"]);
    expect(inspection.records).toEqual([
      expect.objectContaining({ path: record.path, status: "current" }),
    ]);

    // An edit since the proposal makes the record stale and the document pending again.
    await writeFile(resolve(root, "docs/operations/beta.md"), "# Beta\n\nEdited.\n");
    const edited = await inspectConfiguredDocumentNormalization({
      repositoryRoot: root,
      storedRecords: [record],
    });
    expect(edited.pendingDocuments).toEqual([
      "docs/operations/alpha.md",
      "docs/operations/beta.md",
    ]);
    expect(edited.records).toEqual([expect.objectContaining({ status: "stale" })]);

    // A new plan for beta deletes the store's earlier record, not a checkout file.
    const replanned = await plan(root, "docs/operations/beta.md", [record]);
    expect(replanned.plan.operations.filter((operation) => operation.action === "delete")).toEqual([
      expect.objectContaining({
        path: record.path,
        expectedCurrentHash: sha256(record.content),
      }),
    ]);
  });

  it("reads text without a valid record ID as having no record path", () => {
    expect(documentNormalizationRecordPath("schemaVersion: 1\n")).toBeNull();
    expect(documentNormalizationRecordPath("recordId: [")).toBeNull();
  });
});
