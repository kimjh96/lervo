import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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

  it("keeps an absent document an error when a generation is current or still holds its units", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-concept-publication-"));
    roots.push(root);
    const severity = async (
      snapshot: { currentUnits: Set<string>; materialized: boolean },
      ownership: "user" | "lervo_generated" = "user",
    ) =>
      (
        await lintConceptPublication({
          root,
          file: "concept.yaml",
          concept: { ownership, path: DOCUMENT, sourceUnitVersionIds: ["uv_a"] },
          snapshot,
        })
      )?.severity;
    expect(await severity({ currentUnits: new Set(), materialized: false })).toBe("warning");
    expect(await severity({ currentUnits: new Set(), materialized: true })).toBe("error");
    expect(await severity({ currentUnits: new Set(["uv_a"]), materialized: false })).toBe("error");
    // A generated page is Lervo's own output, whatever happened to the documents it lists.
    expect(
      await severity({ currentUnits: new Set(), materialized: false }, "lervo_generated"),
    ).toBe("error");
  });
});
