import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyKnowledgeMigrationPlan,
  createKnowledgeMigrationPlan,
  inspectRepositoryKnowledgeCurrency,
  planInstructionBridgeAfterMigration,
} from "../src/index.js";

const roots: string[] = [];

async function initializedRepository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-bridge-missing-canonical-"));
  roots.push(root);
  await applyInitPlan(
    await createInitPlan({
      root,
      projectId: "prj_bridge_missing_canonical",
      now: new Date("2026-12-22T00:00:00.000Z"),
    }),
  );
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("instruction bridge before the canonical entrypoint exists (ADR-0872)", () => {
  it("waits for the migration that creates AGENTS.md and plans the bridge once it exists", async () => {
    const root = await initializedRepository();
    const migration = await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "migrate" });
    const bridgeInput = { repositoryRoot: root, provider: "claude" } as const;
    expect(await planInstructionBridgeAfterMigration(migration, bridgeInput)).toBeNull();

    await applyKnowledgeMigrationPlan(
      migration,
      new Date("2026-12-22T00:01:00.000Z"),
      () => undefined,
    );
    const migrated = await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "migrate" });
    const bridge = await planInstructionBridgeAfterMigration(migrated, bridgeInput);
    expect(bridge?.status).toBe("review_required");
  });

  it("does not wait when the repository already has its canonical entrypoint", async () => {
    const root = await initializedRepository();
    await writeFile(resolve(root, "AGENTS.md"), "# Agent instructions\n\nRepository policy.\n");
    const migration = await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "migrate" });
    const bridge = await planInstructionBridgeAfterMigration(migration, {
      repositoryRoot: root,
      provider: "claude",
    });
    expect(bridge).not.toBeNull();
  });

  it("reports pending migration and bridge instead of a reconciliation conflict", async () => {
    const root = await initializedRepository();
    const currency = await inspectRepositoryKnowledgeCurrency(root);
    expect(currency.current).toBe(false);
    expect(currency.reasons).toEqual(
      expect.arrayContaining(["knowledge_migration_pending", "instruction_bridge_pending"]),
    );
  });
});
