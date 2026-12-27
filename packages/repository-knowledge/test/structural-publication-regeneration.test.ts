import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  lintRepositoryKnowledge,
  scanCompleteConfiguredRepositoryKnowledge,
} from "../src/index.js";

const roots: string[] = [];
const header = "<!-- lervo:generated repository-knowledge-v1 -->\n";

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function materializedRepository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-publication-regeneration-"));
  roots.push(root);
  await mkdir(resolve(root, "docs/adr"), { recursive: true });
  for (let index = 1; index <= 61; index += 1)
    await writeFile(
      resolve(root, `docs/adr/${String(index).padStart(4, "0")}-decision.md`),
      `# Decision ${index}\n\nBounded decision ${index}.\n`,
    );
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_publicationregen" }));
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: root }),
    new Date("2026-10-01T00:00:00Z"),
    () => undefined,
  );
  return root;
}

describe("structural publication regeneration", () => {
  it("regenerates an edited page that still carries the generated header", async () => {
    const root = await materializedRepository();
    const page = "docs/knowledge/decisions/page-001.md";
    const generated = await readFile(resolve(root, page), "utf8");
    expect(generated.startsWith(header)).toBe(true);
    await writeFile(resolve(root, page), `${generated}\nA local edit to generated navigation.\n`);

    const refresh = await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "refresh" });
    expect(refresh.status).toBe("ready");
    expect(refresh.operations).toContainEqual(
      expect.objectContaining({
        path: page,
        action: "update",
        ownership: "lervo_generated",
        reason: "regenerate_edited_generated_publication",
      }),
    );
    // ADR-0933: only the edited page is not known as Lervo's own bytes.
    const updates = refresh.operations.filter((operation) => operation.action === "update");
    expect(
      updates.filter((item) => item.replacesLervoBytes !== true).map((item) => item.path),
    ).toEqual([page]);
    await applyKnowledgeMigrationPlan(refresh, new Date("2026-10-01T00:01:00Z"), () => undefined);
    expect(await readFile(resolve(root, page), "utf8")).toBe(generated);
    expect(
      (await lintRepositoryKnowledge(root)).issues.filter(
        (issue) => issue.code === "generated_output_modified",
      ),
    ).toEqual([]);
  });

  it("says that a recorded page it replaces or deletes holds Lervo's own bytes", async () => {
    const root = await materializedRepository();
    await writeFile(resolve(root, "docs/adr/0001-decision.md"), "# Renamed decision\n\nText.\n");
    const refresh = await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "refresh" });
    const changed = refresh.operations.filter((operation) => operation.action !== "unchanged");
    const pages = changed.filter((operation) => operation.path.startsWith("docs/knowledge/"));
    expect(pages.map((operation) => operation.action)).toContain("update");
    for (const operation of changed)
      expect([operation.path, operation.replacesLervoBytes]).toEqual([
        operation.path,
        operation.action === "create" ? undefined : true,
      ]);
  });

  it("keeps a page without the generated header user-owned, even with --rebuild", async () => {
    const root = await materializedRepository();
    const page = "docs/knowledge/decisions/page-001.md";
    const userBytes = "# My decision notes\n\nThese bytes are user-owned now.\n";
    await writeFile(resolve(root, page), userBytes);

    for (const repairMode of ["none", "replace_unrecorded_structural_records"] as const) {
      const refresh = await createKnowledgeMigrationPlan({
        repositoryRoot: root,
        mode: "refresh",
        repairMode,
      });
      expect(refresh.status).toBe("blocked");
      expect(refresh.operations).toContainEqual(
        expect.objectContaining({
          path: page,
          action: "conflict",
          reason: "existing_bytes_are_not_a_recorded_lervo_generation",
        }),
      );
    }
    expect(await readFile(resolve(root, page), "utf8")).toBe(userBytes);
  });

  it("does not regenerate generated-looking files outside the publication root", async () => {
    const root = await materializedRepository();
    await writeFile(resolve(root, "docs/adr/0001-decision.md"), `${header}# Decision 1\n`);
    const refresh = await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "refresh" });
    expect(
      refresh.operations.some((operation) => operation.path === "docs/adr/0001-decision.md"),
    ).toBe(false);
    expect(await readFile(resolve(root, "docs/adr/0001-decision.md"), "utf8")).toBe(
      `${header}# Decision 1\n`,
    );
  });

  // ADR-1014: a clone of a repository that committed its pages has the pages and no record of them.
  it("reads a page that carries the header as Lervo's when no record names it", async () => {
    const root = await materializedRepository();
    const page = resolve(root, "docs/knowledge/index.md");
    await rm(resolve(root, ".lervo/state/knowledge"), { recursive: true });
    await rm(resolve(root, "docs/knowledge/.gitignore"), { force: true });
    const scanned = async () =>
      (await scanCompleteConfiguredRepositoryKnowledge(root)).scan.sources.map(({ path }) => path);
    const generated = await readFile(page, "utf8");
    await writeFile(page, "# My own index\n");
    expect(await scanned()).toContain("docs/knowledge/index.md");
    await writeFile(page, generated);
    expect(await scanned()).not.toContain("docs/knowledge/index.md");

    const plan = await createKnowledgeMigrationPlan({ repositoryRoot: root });
    let lint: Awaited<ReturnType<typeof lintRepositoryKnowledge>> | undefined;
    await applyKnowledgeMigrationPlan(plan, new Date("2026-10-01T00:02:00Z"), async () => {
      lint = await lintRepositoryKnowledge(root);
    });
    expect(lint?.issues.filter((issue) => issue.severity === "error")).toEqual([]);
  });

  it("reads a marked document outside the publication root, and a marked README, as a person's", async () => {
    const root = await materializedRepository();
    const policyPath = resolve(root, ".lervo/knowledge/policy.yaml");
    const policy = await readFile(policyPath, "utf8");
    await writeFile(resolve(root, "docs/adr/0001-decision.md"), `${header}# Decision 1\n`);
    await writeFile(resolve(root, "README.md"), `${header}# My project\n`);
    const scanned = async () =>
      (await scanCompleteConfiguredRepositoryKnowledge(root)).scan.sources.map(({ path }) => path);
    expect(await scanned()).toContain("docs/adr/0001-decision.md");
    await writeFile(policyPath, policy.replace(/^publicationRoot:.*$/mu, 'publicationRoot: "."'));
    expect(await scanned()).toContain("README.md");
  });
});
