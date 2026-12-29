import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  lintRepositoryKnowledge,
} from "../src/index.js";
import { lintConceptPublication } from "../src/concept-publication-lint.js";
import { legacyPublicationSnapshotId } from "../src/legacy-snapshot-ids.js";
import { loadRepositoryKnowledgePolicy } from "../src/policy.js";
import { generatedKnowledgePaths } from "../src/repository-publication-files.js";
import { scanRepositoryKnowledge } from "../src/scanner.js";
import { structuralManifestPath } from "../src/structural-projection.js";

const roots: string[] = [];
const DOCUMENT = "docs/adr/0001-decision.md";

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function compiledRepository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-concept-publication-"));
  roots.push(root);
  await mkdir(resolve(root, "docs/adr"), { recursive: true });
  for (const name of ["0001-decision", "0002-decision"])
    await writeFile(resolve(root, `docs/adr/${name}.md`), `# ${name}\n\nOne decision.\n`);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_conceptpublication" }));
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: root }),
    new Date("2026-12-01T00:00:00Z"),
    () => undefined,
  );
  return root;
}

const missing = async (root: string) => {
  const lint = await lintRepositoryKnowledge(root);
  return {
    valid: lint.valid,
    issues: lint.issues
      .filter(({ code }) => code === "publication_missing")
      .map(({ path, severity }) => ({ path, severity })),
  };
};

describe("concept publication lint", () => {
  it("reads a deleted document under an older generation as due for refresh, until one drops it", async () => {
    const root = await compiledRepository();
    expect(await missing(root)).toEqual({ valid: true, issues: [] });

    await rm(resolve(root, DOCUMENT));
    expect(await missing(root)).toEqual({
      valid: true,
      issues: [{ path: DOCUMENT, severity: "warning" }],
    });

    await applyKnowledgeMigrationPlan(
      await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "refresh" }),
      new Date("2026-12-02T00:00:00Z"),
      () => undefined,
    );
    expect(await missing(root)).toEqual({ valid: true, issues: [] });
  });

  it("keeps a lost generated page an error under an older generation", async () => {
    const root = await compiledRepository();
    await rm(resolve(root, DOCUMENT));
    await rm(resolve(root, "docs/knowledge/index.md"));
    const read = await missing(root);
    expect(read.valid).toBe(false);
    expect(read.issues).toContainEqual({ path: "docs/knowledge/index.md", severity: "error" });
  });

  it("reads a generation manifest of snapshot scheme 1 as current until a source moves", async () => {
    const root = await compiledRepository();
    const stale = async () =>
      (await lintRepositoryKnowledge(root)).issues.some(
        ({ code }) => code === "materialization_stale",
      );
    const scan = await scanRepositoryKnowledge({
      repositoryRoot: root,
      projectId: "prj_conceptpublication",
      policy: await loadRepositoryKnowledgePolicy(root),
      generatedPaths: await generatedKnowledgePaths(root),
    });
    const manifest = resolve(root, structuralManifestPath);
    const stored = JSON.parse(await readFile(manifest, "utf8")) as { sourceSnapshotId: string };
    const legacy = legacyPublicationSnapshotId(scan);
    expect(stored.sourceSnapshotId).not.toBe(legacy);
    await writeFile(manifest, JSON.stringify({ ...stored, sourceSnapshotId: legacy }));
    expect(await stale()).toBe(false);
    await writeFile(resolve(root, DOCUMENT), "# Decision\n\nAnother decision.\n");
    expect(await stale()).toBe(true);
  });

  describe("one concept", () => {
    const publication = async (
      root: string,
      snapshot: { currentUnits: Set<string>; materialized: boolean },
      concept: Partial<Parameters<typeof lintConceptPublication>[0]["concept"]> = {},
    ) =>
      (
        await lintConceptPublication({
          root,
          file: "concept.yaml",
          concept: {
            ownership: "user",
            path: DOCUMENT,
            sourceUnitVersionIds: ["uv_a"],
            ...concept,
          },
          snapshot,
        })
      )?.severity;
    const emptyRoot = async () => {
      const root = await mkdtemp(resolve(tmpdir(), "lervo-concept-publication-"));
      roots.push(root);
      return root;
    };
    const older = { currentUnits: new Set<string>(), materialized: false };

    it("keeps an absent document an error when a generation is current or still holds its units", async () => {
      const root = await emptyRoot();
      expect(await publication(root, older)).toBe("warning");
      expect(await publication(root, { ...older, materialized: true })).toBe("error");
      expect(await publication(root, { ...older, currentUnits: new Set(["uv_a"]) })).toBe("error");
      // A generated page is Lervo's own output, whatever happened to the documents it lists.
      expect(await publication(root, older, { ownership: "lervo_generated" })).toBe("error");
    });

    it("keeps an absent document an error when its concept names no unit", async () => {
      // Without a unit nothing shows that the document left the snapshot.
      expect(await publication(await emptyRoot(), older, { sourceUnitVersionIds: [] })).toBe(
        "error",
      );
    });

    it("does not take a symlink in the document's place for the document", async () => {
      const root = await emptyRoot();
      const current = { currentUnits: new Set(["uv_a"]), materialized: true };
      await mkdir(resolve(root, "docs/adr"), { recursive: true });
      await writeFile(resolve(root, "elsewhere.md"), "# Elsewhere\n");
      await symlink(resolve(root, "elsewhere.md"), resolve(root, DOCUMENT));
      expect(await publication(root, current)).toBe("error");

      await rm(resolve(root, DOCUMENT));
      await writeFile(resolve(root, DOCUMENT), "# Decision\n");
      expect(await publication(root, current)).toBeUndefined();
    });
  });
});
