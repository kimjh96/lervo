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

describe("bounding a structural concept where it is written (review of #1095, N1)", () => {
  it("names a concept past the registry's bound instead of writing a file every reader refuses", async () => {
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
    // The index concept lists every file unit of the publication. Enough of them push it past
    // 1 MiB, as an index of every page of a large repository would.
    const file = scan.units.find((unit) => unit.unitKind === "file")!;
    const units = Array.from({ length: 40_000 }, (_, index) => ({
      ...file,
      unitVersionId: `uv_${index.toString(16).padStart(24, "0")}`,
    }));
    await expect(
      createKnowledgeMigrationPlanForScan({
        repositoryRoot: root,
        scan: { ...scan, units: [...scan.units, ...units] },
      }),
    ).rejects.toMatchObject({
      code: "knowledge_source_limit_exceeded",
      message: expect.stringMatching(
        /^The structural concept concept_[a-f0-9]{24} of docs\/knowledge\/index\.md would be \d+ bytes, past the 1048576-byte concept registry bound; it was not written\.$/u,
      ),
    });
    // The repository as it is writes its concepts as before.
    await expect(
      createKnowledgeMigrationPlanForScan({ repositoryRoot: root, scan }),
    ).resolves.toMatchObject({ projectId });
  });
});
