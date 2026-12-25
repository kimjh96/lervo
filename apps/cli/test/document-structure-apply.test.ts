import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
} from "@lervo/repository-knowledge";
import { afterEach, expect, it } from "vitest";

import { applyDocumentStructureOperation } from "../src/document-structure-apply.js";
import { agreeingCrossCheck } from "./plan-cross-check-fixture.js";

const DOCUMENT = "docs/adr/0001-decision.md";
const DELETED_BY_ITS_AUTHOR = "docs/adr/0002-decision.md";
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function compiledRepository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-cli-structure-apply-"));
  roots.push(root);
  execFileSync("git", ["-C", root, "init", "-q", "-b", "main"]);
  await mkdir(resolve(root, "docs/adr"), { recursive: true });
  for (const path of [DOCUMENT, DELETED_BY_ITS_AUTHOR])
    await writeFile(resolve(root, path), `# ${path}\n\nOne decision.\n`);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_structureapply" }));
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: root }),
    new Date("2026-12-01T00:00:00Z"),
    () => undefined,
  );
  return root;
}

/** A deletion that does `effect` and records it, with a concept list it leaves as it was. */
function applyDeletion(root: string, effect: () => Promise<void>) {
  const plan = {
    planId: "plan_structureapply",
    operationId: "operation_structureapply",
    approvalHash: `sha256:${"a".repeat(64)}`,
    projectId: "prj_structureapply",
    sourceSnapshotId: "snapshot_structureapply",
    policyHash: `sha256:${"b".repeat(64)}`,
    coverage: "complete",
    registryDigest: `sha256:${"c".repeat(64)}`,
    afterRegistryDigest: `sha256:${"d".repeat(64)}`,
    operations: [{ path: DOCUMENT, action: "delete" }],
  };
  return applyDocumentStructureOperation({
    repositoryRoot: root,
    structure: {
      operation: "delete",
      plan,
      reason: "The decision is retired.",
      conceptIds: { created: [], updated: [], deprecated: [] },
      counts: () => ({ created: 0, updated: 0, unchanged: 0 }),
      apply: async ({ recordApplied }) => {
        await effect();
        const receipt = { planId: plan.planId, appliedAt: "2026-12-02T00:00:00.000Z" };
        await recordApplied(receipt);
        return receipt;
      },
      describe: () => "Deleted one document.",
    },
    supplementalSources: [],
    json: false,
    io: { cwd: root, stdout: () => undefined, stderr: () => undefined },
    crossCheckPlan: agreeingCrossCheck.crossCheckPlan!,
  });
}

it("refuses an operation that removed a document its concept still names", async () => {
  const root = await compiledRepository();
  await expect(applyDeletion(root, () => rm(resolve(root, DOCUMENT)))).rejects.toThrow(
    "Deterministic lint failed after the document delete.",
  );
});

it("is not stopped by a document its author deleted before", async () => {
  const root = await compiledRepository();
  await rm(resolve(root, DELETED_BY_ITS_AUTHOR));
  expect(await applyDeletion(root, () => Promise.resolve())).toBe(0);
  expect(await readFile(resolve(root, DOCUMENT), "utf8")).toContain("One decision.");
});
