// Under the store's authority Lervo writes only files Git neither tracks nor would track
// (ADR-0687). A fresh clone after the cleanup pull request must still rebuild its ignored
// projections, or it would wait on knowledge_migration_pending forever (Orin, #922).
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import {
  applyKnowledgeInstructionBridgePlan,
  applyKnowledgeMigrationPlan,
  createKnowledgeInstructionBridgePlan,
  createKnowledgeMigrationPlan,
} from "@lervo/repository-knowledge";
import { afterEach, expect, it } from "vitest";

import { storeAuthorityMayWrite } from "../src/store-authority-write-boundary.js";

const roots: string[] = [];
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@lervo.invalid", ...args], {
    cwd,
    encoding: "utf8",
  });
}

const changedPaths = (plan: { operations: readonly { action: string; path: string }[] }) =>
  plan.operations.filter((operation) => operation.action !== "unchanged").map((op) => op.path);

/** An origin whose generated outputs were applied and committed, as a migrated repository is. */
async function origin(): Promise<{ directory: string; root: string }> {
  const directory = await mkdtemp(join(tmpdir(), "lervo-store-write-boundary-"));
  roots.push(directory);
  const root = join(directory, "origin");
  await mkdir(join(root, "docs/specs"), { recursive: true });
  git(root, "init", "-q", "-b", "main");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_store_write_boundary" }));
  await writeFile(join(root, "README.md"), "# Project\n");
  await writeFile(join(root, "AGENTS.md"), "# Agents\n");
  await writeFile(join(root, "docs/specs/a.md"), "# A\n\nText.\n");
  const bridge = await createKnowledgeInstructionBridgePlan({
    repositoryRoot: root,
    provider: "claude",
  });
  await applyKnowledgeInstructionBridgePlan({
    plan: bridge,
    now: new Date(),
    recordApplied: () => undefined,
    ...(bridge.status === "review_required"
      ? { approvedOperationId: bridge.operationId, approvedHash: bridge.approvalHash }
      : {}),
  });
  await applyKnowledgeMigrationPlan(
    await createKnowledgeMigrationPlan({ repositoryRoot: root, mode: "migrate" }),
    new Date(),
    () => undefined,
  );
  git(root, "add", "-A");
  git(root, "commit", "-qm", "seed");
  return { directory, root };
}

it("lets a fresh clone rebuild its ignored projections, and nothing Git tracks", async () => {
  const { directory, root } = await origin();
  const clone = join(directory, "clone");
  git(directory, "clone", "-q", root, clone);
  const migration = changedPaths(
    await createKnowledgeMigrationPlan({ repositoryRoot: clone, mode: "migrate" }),
  );
  const bridge = changedPaths(
    await createKnowledgeInstructionBridgePlan({ repositoryRoot: clone, provider: "claude" }),
  );
  // The clone lacks the ignored docs/knowledge/ projection and Lervo's private state.
  expect(migration.some((path) => path.startsWith("docs/knowledge/"))).toBe(true);
  expect(migration.some((path) => path.startsWith(".lervo/state/"))).toBe(true);
  expect(await storeAuthorityMayWrite(clone, migration)).toBe(true);
  expect(await storeAuthorityMayWrite(clone, bridge)).toBe(true);
  // A tracked file is repository bytes, even beside ignored ones.
  expect(await storeAuthorityMayWrite(clone, [...migration, "README.md"])).toBe(false);
});

it("refuses a tracked file that matches an ignore pattern, and an unignored new file", async () => {
  const { root } = await origin();
  await mkdir(join(root, "docs/knowledge"), { recursive: true });
  await writeFile(join(root, "docs/knowledge/forced.md"), "# Forced\n");
  git(root, "add", "-f", "docs/knowledge/forced.md");
  expect(await storeAuthorityMayWrite(root, ["docs/knowledge/forced.md"])).toBe(false);
  expect(await storeAuthorityMayWrite(root, ["docs/specs/new.md"])).toBe(false);
  expect(await storeAuthorityMayWrite(root, ["docs/knowledge/other.md"])).toBe(true);
  expect(await storeAuthorityMayWrite(root, [])).toBe(true);
});

it("answers false where the check cannot run", async () => {
  const directory = await mkdtemp(join(tmpdir(), "lervo-store-write-boundary-none-"));
  roots.push(directory);
  expect(await storeAuthorityMayWrite(directory, [".lervo/state/x.json"])).toBe(false);
});
