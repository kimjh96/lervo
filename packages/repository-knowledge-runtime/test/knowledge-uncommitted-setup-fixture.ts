// A repository where `lervo init` ran and nobody committed what it wrote (ADR-0987), with its
// knowledge store in a state folder of the test's own.
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { applyInitPlan, createInitPlan, writeAtomically } from "@lervo/project";
import {
  applyKnowledgeInstructionBridgePlan,
  createKnowledgeInstructionBridgePlan,
  withPolicyKnowledgeAuthority,
} from "@lervo/repository-knowledge";
import { expect } from "vitest";

import { moveKnowledgeToHostStore } from "../src/knowledge-store-host-move.js";
import { syncKnowledgeStoreView } from "../src/knowledge-store-view-sync.js";
import {
  activateEventWriter,
  temporaryDirectory,
  withStore,
} from "./knowledge-store-checkout-fixture.js";
import { FakeForge, git, write } from "./knowledge-store-migration-fixture.js";

export const POLICY = ".lervo/knowledge/policy.yaml";
export const LAYOUT = ".lervo/knowledge/document-layout.yaml";
export const DELEGATION = ".lervo/knowledge/convergence-delegation.json";
export const IGNORE = ".lervo/.gitignore";
export const GUIDE = "docs/guide.md";
export const COMMITTED = "# Guide\n\nCommitted line.\n";

/** A repository with one committed document, where `lervo init` then ran and nobody committed. */
export async function project(): Promise<string> {
  const root = await temporaryDirectory("lervo-uncommitted-setup-");
  execFileSync("git", ["init", "--quiet", "--initial-branch=main"], { cwd: root });
  await write(root, GUIDE, COMMITTED);
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "docs: add the guide");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_uncommitted_setup" }));
  await nameTheStore(root);
  return root;
}

/** Moves the knowledge, which holds no item yet, and names the store in the uncommitted policy. */
async function nameTheStore(root: string): Promise<void> {
  await activateEventWriter(root);
  const { movedItemCount } = await withStore(root, (storage) =>
    moveKnowledgeToHostStore({
      repositoryRoot: root,
      evidenceRoot: root,
      storage,
      forge: new FakeForge(),
      restoreReady: true,
      proposalOfferingReady: true,
    }),
  );
  expect(movedItemCount).toBe(0);
  const policy = join(root, POLICY);
  await writeAtomically(
    policy,
    withPolicyKnowledgeAuthority(await readFile(policy, "utf8"), "store"),
  );
}

export const sync = (root: string) =>
  withStore(root, (store) => syncKnowledgeStoreView(root, store));

/** Binds `AGENTS.md` and `CLAUDE.md` in the checkout and returns the record's path. */
export async function bridge(root: string): Promise<string> {
  const now = new Date("2026-12-26T00:00:00.000Z");
  const plan = await createKnowledgeInstructionBridgePlan({
    repositoryRoot: root,
    provider: "claude",
  });
  await applyKnowledgeInstructionBridgePlan({
    plan,
    approvedOperationId: plan.operationId,
    approvedHash: plan.approvalHash,
    now,
    recordApplied: () => undefined,
  });
  const files = git(root, "ls-files", "--others", ".lervo/knowledge/instruction-bridges").trim();
  expect(files).toMatch(/^\S+\.yaml$/u);
  return files;
}

export const text = (root: string, path: string) => readFile(join(root, path), "utf8");
export const viewText = async (root: string, path: string) =>
  text((await sync(root)).viewRoot, path);
