import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeInstructionBridgePlan,
  createKnowledgeMigrationPlan,
  createRepositoryLayoutMigrationPlan,
  lintRepositoryKnowledge,
} from "../src/index.js";
import { recordedGenerations } from "../src/recorded-generations.js";
import { generatedKnowledgePaths } from "../src/repository-publication-files.js";

const roots: string[] = [];
const now = new Date("2026-12-26T00:00:00.000Z");

/** A repository whose README.md and AGENTS.md Lervo generated and recorded. */
async function generatedRepository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-entrypoint-ownership-"));
  roots.push(root);
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_entrypoint_ownership", now }));
  await migrate(root);
  return root;
}

async function migrate(root: string): Promise<void> {
  const plan = await createKnowledgeMigrationPlan({ repositoryRoot: root });
  expect(plan.status).toBe("ready");
  await applyKnowledgeMigrationPlan(plan, now, () => undefined);
}

/** What another checkout of the commit has: the entrypoints, without the ignored local record. */
async function forgetRecord(root: string): Promise<void> {
  await rm(resolve(root, ".lervo/state/knowledge"), { recursive: true });
}

const agentsPath = (root: string) => resolve(root, "AGENTS.md");

/** The generated file as an earlier Lervo wrote it: one line of the route block differs. */
async function writeEarlierGeneration(root: string): Promise<string> {
  const current = await readFile(agentsPath(root), "utf8");
  const earlier = current.replace(/^- Never record owner rules.*$/mu, "- An earlier route line.");
  expect(earlier).not.toBe(current);
  await writeFile(agentsPath(root), earlier);
  return earlier;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("ownership of a generated root entrypoint", () => {
  it("keeps a marked AGENTS.md this checkout has no record of and binds the bridge to it", async () => {
    const root = await generatedRepository();
    await forgetRecord(root);
    const earlier = await writeEarlierGeneration(root);

    const migration = await createKnowledgeMigrationPlan({ repositoryRoot: root });
    expect(migration.status).toBe("ready");
    expect(migration.entrypoints.agents.action).toBe("preserve_user");
    expect(migration.operations.map((operation) => operation.path)).not.toContain("AGENTS.md");
    const bridge = await createKnowledgeInstructionBridgePlan({
      repositoryRoot: root,
      provider: "claude",
    });
    expect(bridge.canonical.byteCount).toBe(Buffer.byteLength(earlier));

    await migrate(root);
    expect(await readFile(agentsPath(root), "utf8")).toBe(earlier);
  });

  it("refreshes only Lervo's own block in such a file", async () => {
    const root = await generatedRepository();
    await forgetRecord(root);
    await writeEarlierGeneration(root);
    const layout = await createRepositoryLayoutMigrationPlan({ repositoryRoot: root });
    expect(layout.operations.filter((operation) => operation.path === "AGENTS.md")).toMatchObject([
      { action: "update", ownership: "managed_blocks" },
    ]);
  });

  it("gives a recorded entrypoint that a person edited to the repository", async () => {
    const root = await generatedRepository();
    const edited = `${await readFile(agentsPath(root), "utf8")}\nA rule of this repository.\n`;
    await writeFile(agentsPath(root), edited);

    const migration = await createKnowledgeMigrationPlan({ repositoryRoot: root });
    expect(migration.entrypoints.agents.action).toBe("preserve_user");
    await migrate(root);
    expect(await readFile(agentsPath(root), "utf8")).toBe(edited);
    const lint = await lintRepositoryKnowledge(root);
    expect(lint.issues.filter((issue) => issue.severity === "error")).toEqual([]);
  });

  it("still regenerates an entrypoint whose bytes are the recorded generation", async () => {
    const root = await generatedRepository();
    const migration = await createKnowledgeMigrationPlan({ repositoryRoot: root });
    expect(migration.entrypoints.agents).toMatchObject({
      status: "present_generated",
      action: "create_generated",
    });
    expect(migration.operations.find((item) => item.path === "AGENTS.md")?.action).toBe(
      "unchanged",
    );
  });

  it("keeps an entrypoint without a record when its bytes are the current generation", async () => {
    const root = await generatedRepository();
    await forgetRecord(root);
    const migration = await createKnowledgeMigrationPlan({ repositoryRoot: root });
    expect(migration.status).toBe("ready");
    expect(migration.entrypoints.agents.action).toBe("preserve_user");
    expect(migration.entrypoints.readme.action).toBe("preserve_user");
  });

  it("keeps a link and what it points to, and the bridge refuses it", async () => {
    const root = await generatedRepository();
    const target = resolve(root, "elsewhere.md");
    await writeFile(target, "Someone's text.\n");
    await rm(agentsPath(root));
    await symlink("elsewhere.md", agentsPath(root));

    const migration = await createKnowledgeMigrationPlan({ repositoryRoot: root });
    expect(migration.entrypoints.agents.action).toBe("preserve_user");
    await migrate(root);
    expect(await readFile(target, "utf8")).toBe("Someone's text.\n");
    await expect(
      createKnowledgeInstructionBridgePlan({ repositoryRoot: root, provider: "claude" }),
    ).rejects.toMatchObject({ code: "knowledge_source_unsafe" });
  });
});

/** Whether each reader of recorded paths still counts the entrypoint as Lervo's. */
async function lervoOwned(root: string, path: string) {
  const recorded = await recordedGenerations(root);
  return {
    compiler: recorded.paths.has(path),
    structural: recorded.structuralPaths.has(path),
    lintAndQuery: (await generatedKnowledgePaths(root)).has(path),
  };
}

describe.each(["README.md", "AGENTS.md"])("every reader of recorded paths, for %s", (path) => {
  const lervos = { compiler: true, structural: true, lintAndQuery: true };
  const repositorys = { compiler: false, structural: false, lintAndQuery: false };

  it("counts the recorded bytes as Lervo's, and any other bytes as the repository's", async () => {
    const root = await generatedRepository();
    expect(await lervoOwned(root, path)).toEqual(lervos);
    await writeFile(resolve(root, path), "Someone's text.\n");
    expect(await lervoOwned(root, path)).toEqual(repositorys);
  });

  it("counts a missing one as Lervo's, which it creates again", async () => {
    const root = await generatedRepository();
    await rm(resolve(root, path));
    expect(await lervoOwned(root, path)).toEqual(lervos);
    await migrate(root);
    expect(await readFile(resolve(root, path), "utf8")).not.toBe("");
  });

  it("does not judge a link by what it points to", async () => {
    const root = await generatedRepository();
    await writeFile(resolve(root, "elsewhere.md"), "Someone's text.\n");
    await rm(resolve(root, path));
    await symlink("elsewhere.md", resolve(root, path));
    expect(await lervoOwned(root, path)).toEqual(lervos);
  });
});
