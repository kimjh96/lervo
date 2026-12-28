import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import { lintRepositoryKnowledge } from "../src/index.js";
import { structuralManifestPath } from "../src/structural-projection.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function manifestIssues(prepare: (path: string) => Promise<unknown>) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-generation-manifest-"));
  roots.push(root);
  await writeFile(resolve(root, "README.md"), "# Manifest fixture\n\nStable source.\n");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_generationmanifest" }));
  const path = resolve(root, structuralManifestPath);
  await mkdir(dirname(path), { recursive: true });
  await prepare(path);
  const { issues } = await lintRepositoryKnowledge(root);
  return issues
    .filter((issue) => issue.code.endsWith("_generation_manifest"))
    .map(({ code, severity, path, message }) => ({ code, severity, path, message }));
}

describe("generation manifest lint", () => {
  it("warns once when no generation was applied", async () => {
    expect(await manifestIssues(async () => undefined)).toEqual([
      expect.objectContaining({
        code: "missing_generation_manifest",
        severity: "warning",
        path: structuralManifestPath,
      }),
    ]);
  });

  it.each([
    ["text that is not JSON", "{"],
    ["no snapshot", JSON.stringify({ outputs: [] })],
    [
      "an output without its hash",
      JSON.stringify({ sourceSnapshotId: "s", outputs: [{ path: "a" }] }),
    ],
  ])("refuses a manifest with %s, and does not call it missing", async (_name, content) => {
    expect(await manifestIssues((path) => writeFile(path, content))).toEqual([
      {
        code: "invalid_generation_manifest",
        severity: "error",
        path: structuralManifestPath,
        message: "The generation manifest JSON cannot be read.",
      },
    ]);
  });

  it("is refused before the lint when the manifest is not a regular file", async () => {
    await expect(manifestIssues((path) => mkdir(path))).rejects.toMatchObject({
      code: "knowledge_source_unsafe",
    });
  });
});
