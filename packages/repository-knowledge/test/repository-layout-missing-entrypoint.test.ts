// Layout planning where the repository has no canonical AGENTS.md (ADR-0872).
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyRepositoryLayoutMigrationPlan,
  createRepositoryLayoutMigrationPlan,
  repositoryLayoutItemBindings,
} from "../src/index.js";

const roots: string[] = [];
const INSTRUCTION = "docs/instructions/generated/keep-replies-short.md";

async function write(root: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(resolve(root, path)), { recursive: true });
  await writeFile(resolve(root, path), content);
}

/** A set-up Git repository that holds one instruction and no AGENTS.md. */
async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-layout-missing-entrypoint-"));
  roots.push(root);
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  await applyInitPlan(
    await createInitPlan({
      root,
      projectId: "prj_layout_missing_entrypoint",
      now: new Date("2026-12-26T00:00:00.000Z"),
    }),
  );
  await write(root, INSTRUCTION, "# Keep replies short\n\nReply in two sentences.\n");
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("layout migration without a canonical AGENTS.md", () => {
  it("plans no route refresh and no conflict where the file is absent", async () => {
    const root = await repository();
    const plan = await createRepositoryLayoutMigrationPlan({ repositoryRoot: root });
    expect(plan.status).toBe("current");
    expect(plan.operations.map((operation) => operation.path)).not.toContain("AGENTS.md");
  });

  it("creates the file with its routes when a move recompiles the repository", async () => {
    const root = await repository();
    await write(
      root,
      ".claude/skills/health/SKILL.md",
      "---\nname: health\ndescription: Inspect service health\n---\n\n# Health\n",
    );
    const plan = await createRepositoryLayoutMigrationPlan({ repositoryRoot: root });
    await applyRepositoryLayoutMigrationPlan({
      plan,
      itemBindings: repositoryLayoutItemBindings(plan),
      now: new Date("2026-12-26T00:01:00.000Z"),
      recordApplied: () => undefined,
    });
    expect(await readFile(resolve(root, "AGENTS.md"), "utf8")).toContain("lervo knowledge query");
    const next = await createRepositoryLayoutMigrationPlan({ repositoryRoot: root });
    expect(next.status).toBe("current");
  });

  it("still refuses a file that is present but that the scan leaves out", async () => {
    const root = await repository();
    await write(root, "AGENTS.md", "# Private notes\n");
    await write(root, ".gitignore", "AGENTS.md\n");
    await expect(
      createRepositoryLayoutMigrationPlan({ repositoryRoot: root }),
    ).rejects.toMatchObject({ code: "knowledge_reconciliation_conflict" });
  });
});
