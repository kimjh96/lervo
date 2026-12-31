import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import { createKnowledgeMigrationPlanForScan, scanRepositoryKnowledge } from "../src/index.js";
import { defaultRepositoryKnowledgePolicy } from "../src/policy.js";

const roots: string[] = [];
const projectId = "prj_conceptboundfixture";
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** The index concept the plan writes: its sidecar, whose `path` is the index publication. */
function indexConcept(operations: readonly { path: string; content?: string }[]): string {
  const sidecar = operations.find(
    (operation) =>
      operation.path.includes("/structural/concepts/") &&
      operation.content?.includes("path: docs/knowledge/index.md") === true,
  );
  expect(sidecar?.content).toBeDefined();
  return sidecar!.content!;
}

describe("the index concept does not grow with the repository (root of #1157)", () => {
  it("writes the same small index concept for 4,000 and 40,000 file units", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "structural-concept-bound-"));
    roots.push(root);
    await applyInitPlan(await createInitPlan({ root, projectId }));
    await writeFile(resolve(root, "README.md"), "# Repository\n\nSource.\n");
    const scan = await scanRepositoryKnowledge({
      repositoryRoot: root,
      projectId,
      policy: defaultRepositoryKnowledgePolicy,
      observeRevision: async () => ({ status: "observed", content: `${"a".repeat(40)}\n` }),
    });
    // The index once cited every file unit of the publication, so 40,000 of them pushed its
    // concept past the 1 MiB registry bound and the whole compile was refused.
    const file = scan.units.find((unit) => unit.unitKind === "file")!;
    const withUnits = (count: number) => ({
      ...scan,
      units: [
        ...scan.units,
        ...Array.from({ length: count }, (_, index) => ({
          ...file,
          unitVersionId: `uv_${index.toString(16).padStart(24, "0")}`,
        })),
      ],
    });
    const small = await createKnowledgeMigrationPlanForScan({
      repositoryRoot: root,
      scan: withUnits(4_000),
      documentFacts: undefined,
    });
    const large = await createKnowledgeMigrationPlanForScan({
      repositoryRoot: root,
      scan: withUnits(40_000),
      documentFacts: undefined,
    });
    // Nothing is held or refused, and the index concept cites no unit and stays the same size.
    const smallIndex = indexConcept(small.operations as { path: string; content?: string }[]);
    const largeIndex = indexConcept(large.operations as { path: string; content?: string }[]);
    expect(largeIndex).toContain("sourceUnitVersionIds: []");
    expect(Buffer.byteLength(largeIndex)).toBe(Buffer.byteLength(smallIndex));
    expect(Buffer.byteLength(largeIndex)).toBeLessThan(2_048);
  });
});
