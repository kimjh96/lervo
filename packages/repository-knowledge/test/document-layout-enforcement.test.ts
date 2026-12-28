import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS } from "@lervo/schemas";
import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import {
  authorizeCurrentRepositoryDocumentLayout,
  builtinProviderDocumentSurfaces,
  contentBoundRewriterDescriptor,
  contentBoundTransformDescriptor,
  evaluateCurrentRepositoryDocumentLayout,
  inspectRepositoryDocumentRewriters,
  measureProcessCost,
  providerSurfaceRoles,
  scanCompleteConfiguredRepositoryKnowledge,
  sha256,
  type RepositoryKnowledgeScan,
} from "../src/index.js";

const roots: string[] = [];

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-layout-external-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_external_layout" }));
  await writeFile(resolve(root, "README.md"), "# External fixture\n");
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("repository document layout enforcement", () => {
  it("keeps exact provider paths inside provider descriptors and exposes neutral roles", () => {
    expect(builtinProviderDocumentSurfaces.map((item) => item.provider)).toEqual([
      "codex",
      "claude",
    ]);
    expect(providerSurfaceRoles()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ roleId: "canonical_agent_instruction", path: "AGENTS.md" }),
        expect.objectContaining({ roleId: "provider_instruction_bridge", path: "CLAUDE.md" }),
      ]),
    );
  });

  it("accepts a structurally different external repository and an explicit adapter", async () => {
    const root = await repository();
    const operation = {
      path: "guides/getting-started.mdx",
      action: "create" as const,
      desiredHash: sha256("# Start\n"),
    };
    const evaluation = await evaluateCurrentRepositoryDocumentLayout({
      repositoryRoot: root,
      operations: [operation],
    });
    expect(evaluation.status).toBe("bounded");
    await expect(
      authorizeCurrentRepositoryDocumentLayout({ repositoryRoot: root, operations: [operation] }),
    ).resolves.toMatchObject({ schemaVersion: 1, evaluatorVersion: 1 });

    const transform = contentBoundTransformDescriptor({
      rewriterId: "fixture-markdown-transform",
      version: "1",
      scopePaths: ["guides"],
      configurationHash: sha256("fixture-config"),
      lockHash: sha256("fixture-lock"),
      maximumObservations: 8,
    });
    const rewriters = await inspectRepositoryDocumentRewriters({
      repositoryRoot: root,
      rewriters: [transform],
      dryRuns: { [transform.rewriterId]: [] },
    });
    expect(rewriters.status).toBe("compatible");
    expect(rewriters.ownership).toEqual([]);
    expect(transform.compatibility.kind).toBe("content_bound_dry_run");
  });

  it("uses one ownership adapter contract for every rewrite capability", async () => {
    const root = await repository();
    const descriptors = (["format", "autofix", "transform", "generate"] as const).map(
      (capability) =>
        contentBoundRewriterDescriptor({
          rewriterId: `fixture-${capability}`,
          version: "1",
          capability,
          scopePaths: ["."],
          configurationHash: sha256(`config-${capability}`),
          lockHash: sha256(`lock-${capability}`),
          maximumObservations: 8,
        }),
    );
    const result = await inspectRepositoryDocumentRewriters({
      repositoryRoot: root,
      rewriters: descriptors,
      dryRuns: Object.fromEntries(descriptors.map((item) => [item.rewriterId, []])),
    });

    expect(result.status).toBe("compatible");
    expect(descriptors.map((item) => item.capability)).toEqual([
      "format",
      "autofix",
      "transform",
      "generate",
    ]);
  });

  it("blocks repository capacity before apply", async () => {
    const root = await repository();
    const operations = Array.from({ length: 4096 }, (_, index) => ({
      path: `catalog/${String(index).padStart(4, "0")}.md`,
      action: "create" as const,
      desiredHash: sha256(`# ${index}\n`),
    }));
    await expect(
      authorizeCurrentRepositoryDocumentLayout({ repositoryRoot: root, operations }),
    ).rejects.toMatchObject({
      code: "document_directory_file_capacity_exceeded",
      message: expect.stringContaining("in catalog (observed 0, projected 4096, limit 32)"),
    });
  });

  it("permits writes beside a user directory already over capacity and names it when grown", async () => {
    const root = await repository();
    await mkdir(resolve(root, "notes"));
    await Promise.all(
      Array.from({ length: 33 }, (_, index) =>
        writeFile(resolve(root, `notes/${String(index).padStart(2, "0")}.md`), `# ${index}\n`),
      ),
    );
    const evaluation = await evaluateCurrentRepositoryDocumentLayout({
      repositoryRoot: root,
      operations: [],
    });
    expect(evaluation.blockers).toEqual([]);
    expect(evaluation.advisories).toEqual([
      expect.objectContaining({ directory: "notes", observed: 33, projected: 33, limit: 32 }),
    ]);
    const beside = { path: "guides/a.md", action: "create" as const, desiredHash: sha256("# A\n") };
    await expect(
      authorizeCurrentRepositoryDocumentLayout({ repositoryRoot: root, operations: [beside] }),
    ).resolves.toMatchObject({ schemaVersion: 1 });
    const into = { path: "notes/34.md", action: "create" as const, desiredHash: sha256("# B\n") };
    await expect(
      authorizeCurrentRepositoryDocumentLayout({ repositoryRoot: root, operations: [into] }),
    ).rejects.toThrow(
      "blocked by document_directory_file_capacity_exceeded in notes (observed 33, projected 34, limit 32)",
    );
  });

  it("judges by the scan it is given, also for a generated document that scan leaves out", async () => {
    const root = await repository();
    await writeFile(resolve(root, "GUIDE.md"), "# Guide\n");
    const evaluate = (preparedScan?: RepositoryKnowledgeScan, requireComplete = false) =>
      evaluateCurrentRepositoryDocumentLayout({
        repositoryRoot: root,
        operations: [],
        requireComplete,
        ...(preparedScan === undefined ? {} : { preparedScan }),
      });
    const scans = async (preparedScan: RepositoryKnowledgeScan, requireComplete = false) => {
      const { value, cost } = await measureProcessCost(() =>
        evaluate(preparedScan, requireComplete),
      );
      const calls = Object.entries(cost.scopes)
        .filter(([name]) => name.split("/").at(-1) === "scan")
        .reduce((total, [, scope]) => total + scope.calls, 0);
      return { value, calls };
    };
    const { scan } = await scanCompleteConfiguredRepositoryKnowledge(root);
    expect(await scans(scan)).toEqual({ value: await evaluate(), calls: 0 });
    // Only the given scan can lack a document that is on disk.
    const partial = {
      ...scan,
      sources: scan.sources.filter((source) => source.path !== "GUIDE.md"),
    };
    expect(await evaluate(partial)).not.toEqual(await evaluate());

    const directory = resolve(root, ".lervo/generated/semantic-manifests");
    await mkdir(directory, { recursive: true });
    await writeFile(
      resolve(directory, "generation.json"),
      JSON.stringify({
        schemaVersion: 1,
        kind: "semantic",
        generationId: "gen_fixture",
        projectId: "prj_external_layout",
        sourceSnapshotId: "snapshot_fixture",
        outputs: [{ path: "GENERATED.md", contentHash: sha256("# Generated\n") }],
      }),
    );
    await writeFile(resolve(root, "GENERATED.md"), "# Generated\n");
    const leavingOut = (await scanCompleteConfiguredRepositoryKnowledge(root)).scan;
    expect(leavingOut.sources.map(({ path }) => path)).not.toContain("GENERATED.md");
    expect(leavingOut.generatedPathsLeftOut).toEqual(["GENERATED.md"]);
    const whole = await evaluate();
    expect(await scans(leavingOut)).toEqual({ value: whole, calls: 0 });
    // Its coverage says nothing about the page it left out, so a complete answer needs a new scan.
    expect(await scans(leavingOut, true)).toEqual({ value: whole, calls: 1 });
    expect(await scans(scan, true)).toMatchObject({ calls: 0 });

    // The page decides the answer, so equality above is not the page being ignored. A scan whose
    // left-out page is gone is no answer about this repository, and a new one is made.
    await unlink(resolve(root, "GENERATED.md"));
    expect(await evaluate()).not.toEqual(whole);
    expect(await scans(leavingOut)).toEqual({ value: await evaluate(), calls: 1 });
  });

  it("bounds the owner-rule folder by what context delivers, not the authored default", async () => {
    const root = await repository();
    const rules = resolve(root, "docs/instructions/generated");
    await mkdir(rules, { recursive: true });
    const rule = (index: number) =>
      `docs/instructions/generated/rule_${String(index).padStart(24, "0")}.md`;
    await Promise.all(
      Array.from({ length: 32 }, (_, index) => writeFile(resolve(root, rule(index)), "# Rule\n")),
    );
    const create = (index: number) => ({
      path: rule(index),
      action: "create" as const,
      desiredHash: sha256(`# Rule ${index}\n`),
    });
    // axli, 2026-11-30: eleven accepted owner rules were refused at the authored limit of 32.
    const eleven = Array.from({ length: 11 }, (_, index) => create(32 + index));
    await expect(
      authorizeCurrentRepositoryDocumentLayout({ repositoryRoot: root, operations: eleven }),
    ).resolves.toMatchObject({ schemaVersion: 1 });
    // The folder takes rules up to the generator bound, and refuses the next one.
    const bound = MAXIMUM_CONTEXT_QUALITY_OBLIGATIONS;
    await Promise.all(
      Array.from({ length: bound - 32 }, (_, index) =>
        writeFile(resolve(root, rule(32 + index)), "# Rule\n"),
      ),
    );
    await expect(
      authorizeCurrentRepositoryDocumentLayout({
        repositoryRoot: root,
        operations: [create(bound)],
      }),
    ).rejects.toThrow(
      `blocked by document_directory_file_capacity_exceeded in docs/instructions/generated (observed ${bound}, projected ${bound + 1}, limit ${bound})`,
    );
    // A sibling authored folder keeps the ordinary bound.
    const authored = Array.from({ length: 33 }, (_, index) => ({
      path: `docs/instructions/guide-${index}.md`,
      action: "create" as const,
      desiredHash: sha256(`# Guide ${index}\n`),
    }));
    await expect(
      authorizeCurrentRepositoryDocumentLayout({ repositoryRoot: root, operations: authored }),
    ).rejects.toThrow("in docs/instructions (observed 0, projected 33, limit 32)");
  });
});
