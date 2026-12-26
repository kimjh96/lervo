import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
});
