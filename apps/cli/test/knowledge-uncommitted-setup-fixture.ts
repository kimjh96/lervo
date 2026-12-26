// A repository where `lervo init` ran and nobody committed what it wrote (ADR-0987), with its
// knowledge store in a state folder of the test's own.
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  applyKnowledgeInstructionBridgePlan,
  createKnowledgeInstructionBridgePlan,
} from "@lervo/repository-knowledge";
import { afterEach, beforeEach, expect } from "vitest";

import { syncKnowledgeStoreView } from "../../../packages/repository-knowledge-runtime/src/knowledge-store-view-sync.js";
import { onboardKnowledgeStore } from "../src/knowledge-store-onboarding.js";
import { git, write } from "./knowledge-store-fixture.js";

export const POLICY = ".lervo/knowledge/policy.yaml";
export const LAYOUT = ".lervo/knowledge/document-layout.yaml";
export const DELEGATION = ".lervo/knowledge/convergence-delegation.json";
export const IGNORE = ".lervo/.gitignore";
export const GUIDE = "docs/guide.md";
export const COMMITTED = "# Guide\n\nCommitted line.\n";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;

/** Gives each test its own store state and removes what it created. */
export function isolateUncommittedSetups(): void {
  beforeEach(async () => {
    const state = await mkdtemp(resolve(tmpdir(), "lervo-uncommitted-setup-state-"));
    roots.push(state);
    process.env.LERVO_USER_STATE_DIRECTORY = state;
  });
  afterEach(async () => {
    if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
    else process.env.LERVO_USER_STATE_DIRECTORY = configured;
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });
}

/** A repository with one committed document, where `lervo init` then ran and nobody committed. */
export async function project(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-uncommitted-setup-"));
  roots.push(root);
  execFileSync("git", ["init", "--quiet", "--initial-branch=main"], { cwd: root });
  await write(root, GUIDE, COMMITTED);
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "docs: add the guide");
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_uncommitted_setup" }));
  await onboardKnowledgeStore(root, { policyCreated: true });
  return root;
}

export async function withStore<T>(
  root: string,
  use: (storage: KnowledgeStoreStorage) => Promise<T>,
) {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    return await use(storage);
  } finally {
    await storage.close();
  }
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
