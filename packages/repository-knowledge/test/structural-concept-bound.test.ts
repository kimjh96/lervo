import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  createKnowledgeMigrationPlanForScan,
  scanRepositoryKnowledge,
  type KnowledgeMigrationPlan,
} from "../src/index.js";
import { defaultRepositoryKnowledgePolicy } from "../src/policy.js";
import {
  structuralBundleDirectory,
  structuralConceptDirectory,
  structuralManifestPath,
} from "../src/structural-projection.js";

const roots: string[] = [];
const projectId = "prj_conceptboundfixture";
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "structural-concept-bound-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId }));
  await writeFile(resolve(root, "README.md"), "# Repository\n\nSource.\n");
  return root;
}

/**
 * The scan with enough file units that the index concept, which lists every file unit of the
 * publication, passes 1 MiB, as an index of every page of a large repository would.
 */
async function oversizedScan(root: string) {
  const scan = await scanRepositoryKnowledge({
    repositoryRoot: root,
    projectId,
    policy: defaultRepositoryKnowledgePolicy,
    observeRevision: async () => ({ status: "observed", content: `${"a".repeat(40)}\n` }),
  });
  const file = scan.units.find((unit) => unit.unitKind === "file")!;
  const units = Array.from({ length: 40_000 }, (_, index) => ({
    ...file,
    unitVersionId: `uv_${index.toString(16).padStart(24, "0")}`,
  }));
  return { scan, oversized: { ...scan, units: [...scan.units, ...units] } };
}

const contentOf = (plan: KnowledgeMigrationPlan, prefix: string) =>
  plan.operations.find((operation) => operation.path.startsWith(prefix)) as
    { path: string; content: string } | undefined;

// ADR-0713 follow-up (pli_f40f2e2c): one oversized concept no longer stops the whole compile.
describe("holding a structural concept past the registry's bound", () => {
  it("holds only that concept by name and compiles every other output", async () => {
    const root = await repository();
    const { scan, oversized } = await oversizedScan(root);
    const plan = await createKnowledgeMigrationPlanForScan({
      repositoryRoot: root,
      scan: oversized,
    });
    expect(plan.status).toBe("ready");
    expect(plan.heldConcepts).toEqual([
      {
        path: expect.stringMatching(
          new RegExp(
            `^${structuralConceptDirectory}/[a-f0-9]{2}/concept_[a-f0-9]{24}\\.yaml$`,
            "u",
          ),
        ),
        conceptId: expect.stringMatching(/^concept_[a-f0-9]{24}$/u),
        documentPath: "docs/knowledge/index.md",
        bytes: expect.any(Number),
        reason: "over the 1 MiB concept bound",
      },
    ]);
    const held = plan.heldConcepts![0]!;
    expect(held.bytes).toBeGreaterThan(1024 * 1024);
    // The held concept is neither written nor recorded; the rest of the publication compiles.
    expect(plan.operations.some((operation) => operation.path === held.path)).toBe(false);
    expect(plan.operations.some((operation) => operation.path === "docs/knowledge/index.md")).toBe(
      true,
    );
    expect(
      plan.operations.some((operation) =>
        operation.path.startsWith(`${structuralConceptDirectory}/`),
      ),
    ).toBe(true);
    // Never written before, it is left out of the bundle, which names no missing concept file.
    expect(contentOf(plan, `${structuralBundleDirectory}/`)!.content).not.toContain(held.conceptId);
    expect(contentOf(plan, structuralManifestPath)!.content).not.toContain(held.path);
    // The repository as it is still writes that concept.
    const current = await createKnowledgeMigrationPlanForScan({ repositoryRoot: root, scan });
    expect(current.heldConcepts).toBeUndefined();
    expect(current.operations.some((operation) => operation.path === held.path)).toBe(true);
  });

  it("keeps the file, bundle entry, and manifest record of a concept an earlier compile wrote", async () => {
    const root = await repository();
    const first = await createKnowledgeMigrationPlan({ repositoryRoot: root });
    await applyKnowledgeMigrationPlan(first, new Date("2026-12-05T00:00:00Z"), () => undefined);
    const { oversized } = await oversizedScan(root);
    const plan = await createKnowledgeMigrationPlanForScan({
      repositoryRoot: root,
      scan: oversized,
    });
    const held = plan.heldConcepts![0]!;
    const written = await readFile(resolve(root, held.path), "utf8");
    const recorded = (
      JSON.parse(await readFile(resolve(root, structuralManifestPath), "utf8")) as {
        outputs: Array<{ path: string; contentHash: string }>;
      }
    ).outputs.find((output) => output.path === held.path);
    expect(recorded).toBeDefined();
    expect(plan.operations.some((operation) => operation.path === held.path)).toBe(false);
    // Its file exists, so the bundle still names it.
    expect(contentOf(plan, `${structuralBundleDirectory}/`)!.content).toContain(held.conceptId);
    const manifest = JSON.parse(contentOf(plan, structuralManifestPath)!.content) as {
      outputs: Array<{ path: string; contentHash: string }>;
    };
    expect(manifest.outputs.find((output) => output.path === held.path)).toEqual(recorded);
    expect(await readFile(resolve(root, held.path), "utf8")).toBe(written);
  });
});
