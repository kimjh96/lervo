import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  applyKnowledgeDocumentMovePlan,
  applyKnowledgeDocumentDeletionPlan,
  applyKnowledgeMigrationPlan,
  createKnowledgeDocumentDeletionPlan,
  createKnowledgeDocumentMovePlan,
  createKnowledgeMigrationPlan,
  KNOWLEDGE_CONCEPT_MAXIMUM_BYTES,
  lintRepositoryKnowledge,
  queryRepositoryKnowledge,
  recoverKnowledgeMaterialization,
  shardedKnowledgeArtifactPath,
  structuralConceptDirectory,
} from "../src/index.js";

const roots: string[] = [];

async function repository(): Promise<{ root: string; sourcePath: string; bytes: string }> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-document-structure-move-"));
  roots.push(root);
  const sourcePath = "old-note.md";
  const bytes = "# Durable note\n\nThese exact user bytes move without changing identity.\n";
  await writeFile(resolve(root, sourcePath), bytes);
  await applyInitPlan(
    await createInitPlan({
      root,
      projectId: "prj_structure_move",
      now: new Date("2026-08-23T00:00:00.000Z"),
    }),
  );
  const migration = await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "migrate" });
  await applyKnowledgeMigrationPlan(
    migration,
    new Date("2026-08-23T00:01:00.000Z"),
    () => undefined,
  );
  return { root, sourcePath, bytes };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("user document structure move", () => {
  it("moves exact rewrite ownership without changing formatter configuration", async () => {
    const { root, sourcePath, bytes } = await repository();
    const destinationPath = "notes/current-note.md";
    const contentHash = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    const recordId = "knormdoc_aaaaaaaaaaaaaaaaaaaaaaaa";
    const recordPath = shardedKnowledgeArtifactPath(
      ".lervo/knowledge/document-normalizations",
      recordId,
      "yaml",
    );
    await mkdir(dirname(resolve(root, recordPath)), { recursive: true });
    await writeFile(
      resolve(root, recordPath),
      [
        "byteOwnership:",
        "  owner: reviewer",
        "  rewritePolicy: reviewed_exact",
        "formatVersion: lervo.document.v1",
        "outputLanguage: en",
        "outputs:",
        `  - contentHash: ${contentHash}`,
        `    path: ${sourcePath}`,
        "resourceBindings: []",
        `recordId: ${recordId}`,
        "schemaVersion: 2",
        `sourcePath: ${sourcePath}`,
        "",
      ].join("\n"),
    );
    const plan = await createKnowledgeDocumentMovePlan({
      repositoryRoot: root,
      fromPath: sourcePath,
      toPath: destinationPath,
    });
    const ownershipOperation = plan.operations.find(
      (item) => item.action === "update" && item.path === recordPath,
    );

    expect(ownershipOperation).toHaveProperty("content");
    if (ownershipOperation === undefined || !("content" in ownershipOperation)) {
      throw new TypeError("The document move did not relocate exact rewrite ownership.");
    }
    expect(ownershipOperation.content).toContain(destinationPath);
    expect(ownershipOperation.content).not.toContain(`${sourcePath}\n`);
    expect(plan.operations).not.toContainEqual(
      expect.objectContaining({ path: ".prettierignore" }),
    );
  });

  it("moves exact bytes while preserving concept and source-unit identity", async () => {
    const { root, sourcePath, bytes } = await repository();
    const destinationPath = "notes/current-note.md";
    const plan = await createKnowledgeDocumentMovePlan({
      repositoryRoot: root,
      fromPath: sourcePath,
      toPath: destinationPath,
    });
    const conceptId = plan.preservedConceptIds[0]!;
    const conceptPath = shardedKnowledgeArtifactPath(structuralConceptDirectory, conceptId, "yaml");
    const conceptBefore = await readFile(resolve(root, conceptPath), "utf8");
    await applyKnowledgeDocumentMovePlan({
      plan,
      approvedOperationId: plan.operationId,
      approvedHash: plan.approvalHash,
      now: new Date("2026-08-23T00:02:00.000Z"),
      recordApplied: () => undefined,
    });

    await expect(access(resolve(root, sourcePath))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(resolve(root, destinationPath), "utf8")).toBe(bytes);
    const conceptAfter = await readFile(resolve(root, conceptPath), "utf8");
    expect(conceptAfter).not.toBe(conceptBefore);
    expect(conceptAfter).toContain(`path: ${destinationPath}`);
    expect((await lintRepositoryKnowledge(root)).valid).toBe(true);
    expect(
      (await queryRepositoryKnowledge({ repositoryRoot: root, query: "Durable note" })).hits[0],
    ).toMatchObject({ conceptId, path: destinationPath });
    const refresh = await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "refresh" });
    expect(refresh.operations.filter((item) => item.action !== "unchanged")).toEqual([]);
  });

  it("rolls back source, lineage, and generated navigation after an interrupted move", async () => {
    const { root, sourcePath, bytes } = await repository();
    const destinationPath = "notes/current-note.md";
    const plan = await createKnowledgeDocumentMovePlan({
      repositoryRoot: root,
      fromPath: sourcePath,
      toPath: destinationPath,
    });
    const last =
      plan.operations.filter(
        (item) => item.action === "create" || item.action === "update" || item.action === "move",
      ).length - 1;
    const onWritesKept = vi.fn();
    await expect(
      applyKnowledgeDocumentMovePlan({
        plan,
        approvedOperationId: plan.operationId,
        approvedHash: plan.approvalHash,
        now: new Date("2026-08-23T00:02:00.000Z"),
        recordApplied: () => undefined,
        onWritesKept,
        failureInjector: (checkpoint) =>
          checkpoint === `published:${last}` ? "interrupt" : undefined,
      }),
    ).rejects.toMatchObject({ code: "knowledge_recovery_required" });
    expect(onWritesKept).toHaveBeenCalledTimes(1);
    expect(
      (await recoverKnowledgeMaterialization({ repositoryRoot: root, eventRecorded: () => false }))
        .disposition,
    ).toBe("rolled_back");
    expect(await readFile(resolve(root, sourcePath), "utf8")).toBe(bytes);
    await expect(access(resolve(root, destinationPath))).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      (
        await createKnowledgeDocumentMovePlan({
          repositoryRoot: root,
          fromPath: sourcePath,
          toPath: destinationPath,
        })
      ).planId,
    ).toBe(plan.planId);
  });

  it("rolls back the move when the required event recorder fails", async () => {
    const { root, sourcePath, bytes } = await repository();
    const destinationPath = "notes/current-note.md";
    const plan = await createKnowledgeDocumentMovePlan({
      repositoryRoot: root,
      fromPath: sourcePath,
      toPath: destinationPath,
    });
    await expect(
      applyKnowledgeDocumentMovePlan({
        plan,
        approvedOperationId: plan.operationId,
        approvedHash: plan.approvalHash,
        now: new Date("2026-08-23T00:02:00.000Z"),
        recordApplied: () => {
          throw new Error("event unavailable");
        },
      }),
    ).rejects.toMatchObject({ code: "knowledge_apply_failed" });
    expect(await readFile(resolve(root, sourcePath), "utf8")).toBe(bytes);
    await expect(access(resolve(root, destinationPath))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("fails closed when a persisted move-lineage sidecar is tampered", async () => {
    const { root, sourcePath } = await repository();
    const plan = await createKnowledgeDocumentMovePlan({
      repositoryRoot: root,
      fromPath: sourcePath,
      toPath: "current.md",
    });
    await applyKnowledgeDocumentMovePlan({
      plan,
      approvedOperationId: plan.operationId,
      approvedHash: plan.approvalHash,
      now: new Date("2026-08-23T00:02:00.000Z"),
      recordApplied: () => undefined,
    });
    await writeFile(
      resolve(root, `.lervo/knowledge/source-lineage/${plan.lineageId}.yaml`),
      "schemaVersion: 1\nkind: document_move\n",
    );
    await expect(
      createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "refresh" }),
    ).rejects.toMatchObject({ code: "knowledge_source_unsafe" });
  });

  it("keeps one identity across chained moves and rejects collisions or instruction-boundary changes", async () => {
    const { root, sourcePath } = await repository();
    const first = await createKnowledgeDocumentMovePlan({
      repositoryRoot: root,
      fromPath: sourcePath,
      toPath: "middle.md",
    });
    await applyKnowledgeDocumentMovePlan({
      plan: first,
      approvedOperationId: first.operationId,
      approvedHash: first.approvalHash,
      now: new Date("2026-08-23T00:02:00.000Z"),
      recordApplied: () => undefined,
    });
    const second = await createKnowledgeDocumentMovePlan({
      repositoryRoot: root,
      fromPath: "middle.md",
      toPath: "final.md",
    });
    expect(second.preservedConceptIds).toEqual(first.preservedConceptIds);
    await applyKnowledgeDocumentMovePlan({
      plan: second,
      approvedOperationId: second.operationId,
      approvedHash: second.approvalHash,
      now: new Date("2026-08-23T00:03:00.000Z"),
      recordApplied: () => undefined,
    });
    expect(
      (await queryRepositoryKnowledge({ repositoryRoot: root, query: "Durable note" })).hits[0],
    ).toMatchObject({ conceptId: first.preservedConceptIds[0], path: "final.md" });
    const deletion = await createKnowledgeDocumentDeletionPlan({
      repositoryRoot: root,
      documentPath: "final.md",
    });
    await applyKnowledgeDocumentDeletionPlan({
      plan: deletion,
      approvedOperationId: deletion.operationId,
      approvedHash: deletion.approvalHash,
      now: new Date("2026-08-23T00:04:00.000Z"),
      recordApplied: () => undefined,
    });
    await writeFile(
      resolve(root, "final.md"),
      "# Reused path\n\nThis is a new document identity.\n",
    );
    const reuseRefresh = await createKnowledgeMigrationPlan({
      repositoryRoot: root,
      mode: "refresh",
    });
    await applyKnowledgeMigrationPlan(
      reuseRefresh,
      new Date("2026-08-23T00:05:00.000Z"),
      () => undefined,
    );
    expect(
      (await queryRepositoryKnowledge({ repositoryRoot: root, query: "Reused path" })).hits[0]
        ?.conceptId,
    ).not.toBe(first.preservedConceptIds[0]);
    await writeFile(resolve(root, "occupied.md"), "# Occupied\n");
    await expect(
      createKnowledgeDocumentMovePlan({
        repositoryRoot: root,
        fromPath: "final.md",
        toPath: "occupied.md",
      }),
    ).rejects.toMatchObject({ code: "knowledge_reconciliation_conflict" });
    await expect(
      createKnowledgeDocumentMovePlan({
        repositoryRoot: root,
        fromPath: "final.md",
        toPath: "AGENTS.md",
      }),
    ).rejects.toMatchObject({ code: "knowledge_reconciliation_conflict" });
  }, 10_000);

  it("rejects a move into the Git-ignored generated publication root", async () => {
    const { root, sourcePath, bytes } = await repository();
    await expect(
      createKnowledgeDocumentMovePlan({
        repositoryRoot: root,
        fromPath: sourcePath,
        toPath: "docs/knowledge/repository/knowledge.md",
      }),
    ).rejects.toMatchObject({
      code: "knowledge_reconciliation_conflict",
      message: expect.stringContaining("generated publication root"),
    });
    expect(await readFile(resolve(root, sourcePath), "utf8")).toBe(bytes);
  });
});

// pli_0fb2e0eb: one concept file Lervo cannot read safely holds only its own document's operation.
describe("a structure operation beside a held concept", () => {
  async function twoDocuments(): Promise<{ root: string; heldConcept: string }> {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-document-structure-held-"));
    roots.push(root);
    await writeFile(resolve(root, "old-note.md"), "# Durable note\n\nIt moves.\n");
    await writeFile(resolve(root, "other-note.md"), "# Other note\n\nIts concept is held.\n");
    await applyInitPlan(
      await createInitPlan({
        root,
        projectId: "prj_structure_held",
        now: new Date("2026-08-23T00:00:00.000Z"),
      }),
    );
    await applyKnowledgeMigrationPlan(
      await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "migrate" }),
      new Date("2026-08-23T00:01:00.000Z"),
      () => undefined,
    );
    for (const shard of await readdir(resolve(root, structuralConceptDirectory))) {
      for (const name of await readdir(resolve(root, structuralConceptDirectory, shard))) {
        const file = `${structuralConceptDirectory}/${shard}/${name}`;
        if ((await readFile(resolve(root, file), "utf8")).includes("path: other-note.md\n"))
          return { root, heldConcept: file };
      }
    }
    throw new Error("The other note has no concept.");
  }

  it("moves one document while another's concept is over the bound, and holds that one", async () => {
    const { root, heldConcept } = await twoDocuments();
    const head = await readFile(resolve(root, heldConcept), "utf8");
    await writeFile(resolve(root, heldConcept), head + "#".repeat(KNOWLEDGE_CONCEPT_MAXIMUM_BYTES));
    const plan = await createKnowledgeDocumentMovePlan({
      repositoryRoot: root,
      fromPath: "old-note.md",
      toPath: "notes/old-note.md",
    });
    expect(plan.operations).toContainEqual(
      expect.objectContaining({ action: "move", path: "old-note.md" }),
    );
    // The other document's held concept is neither read nor rewritten by this move.
    expect(plan.operations.some((operation) => operation.path === heldConcept)).toBe(false);
    await expect(
      createKnowledgeDocumentMovePlan({
        repositoryRoot: root,
        fromPath: "other-note.md",
        toPath: "notes/other-note.md",
      }),
    ).rejects.toMatchObject({
      code: "knowledge_reconciliation_conflict",
      message: `The move of other-note.md is held: its concept ${heldConcept.split("/").at(-1)} is over the 1 MiB concept bound.`,
    });
  });

  it("moves one document while another's concept file is a link, and holds that one", async () => {
    const { root, heldConcept } = await twoDocuments();
    await writeFile(resolve(root, "outside.yaml"), await readFile(resolve(root, heldConcept)));
    await rm(resolve(root, heldConcept));
    await symlink(resolve(root, "outside.yaml"), resolve(root, heldConcept));
    const plan = await createKnowledgeDocumentMovePlan({
      repositoryRoot: root,
      fromPath: "old-note.md",
      toPath: "notes/old-note.md",
    });
    expect(plan.operations).toContainEqual(
      expect.objectContaining({ action: "move", path: "old-note.md" }),
    );
    expect(plan.operations.some((operation) => operation.path === heldConcept)).toBe(false);
    await expect(
      createKnowledgeDocumentMovePlan({
        repositoryRoot: root,
        fromPath: "other-note.md",
        toPath: "notes/other-note.md",
      }),
    ).rejects.toMatchObject({
      message: `The move of other-note.md is held: its concept ${heldConcept.split("/").at(-1)} is a symbolic link.`,
    });
  });
});
