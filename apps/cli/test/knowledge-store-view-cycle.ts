// The knowledge store view as one cycle of the background worker leaves it, through the runtime's
// public entrypoint: the cycle first stores what the view changed, then renews the view.
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { openKnowledgeStoreStorage, openProjectStorage } from "@lervo/project-storage";
import {
  applyKnowledgeStoreMigration,
  knowledgeStoreViewLocation,
  planKnowledgeStoreMigration,
  runAutonomousKnowledgeWorker,
} from "@lervo/repository-knowledge-runtime";
import { expect } from "vitest";

import { FakeForge, git, write } from "./knowledge-store-fixture.js";

/** A test runs several cycles, and each one takes seconds. */
export const KNOWLEDGE_CYCLE_TEST_TIMEOUT_MS = 90_000;

/** Runs one upkeep cycle in `root`, which has no provider, and returns the view's root. */
export async function runKnowledgeCycle(root: string): Promise<string> {
  const admissionDirectory = await mkdtemp(resolve(tmpdir(), "lervo-cycle-admission-"));
  const storage = await openProjectStorage(root);
  try {
    const cycle = await runAutonomousKnowledgeWorker({
      storage,
      workerId: "knowledge-cycle-test",
      provider: "claude",
      executable: join(root, "no-provider"),
      admissionDirectory,
      liveWorkPending: async () => false,
    });
    expect(cycle).toMatchObject({ status: "processed" });
  } finally {
    await storage.close();
    await rm(admissionDirectory, { recursive: true, force: true });
  }
  return knowledgeStoreViewLocation(await realpath(root)).viewRoot;
}

/**
 * Moves the knowledge of a `storeRepository` checkout to its store and merges the cleanup. The
 * placeholder lineage of that fixture is no record a cycle can scan, so it goes first.
 */
export async function moveKnowledgeToStore(root: string): Promise<void> {
  git(root, "rm", "-r", "--quiet", ".lervo/knowledge/source-lineage");
  await write(root, "AGENTS.md", "# Agents\n\nRead the guide.\n");
  git(root, "add", "AGENTS.md");
  git(root, "commit", "--quiet", "-m", "chore: leave only records a cycle can scan");
  git(root, "push", "--quiet", "origin", "main");
  const storage = await openKnowledgeStoreStorage(root);
  try {
    const context = {
      repositoryRoot: root,
      evidenceRoot: root,
      storage,
      forge: new FakeForge(),
      restoreReady: true,
      proposalOfferingReady: true,
    };
    const { plan } = await planKnowledgeStoreMigration(context, { record: true });
    await applyKnowledgeStoreMigration(context, { planId: plan.planId });
    git(root, "fetch", "--quiet", "origin", `lervo/knowledge-store-cleanup-${plan.planId}`);
    git(root, "merge", "--quiet", "--ff-only", "FETCH_HEAD");
  } finally {
    await storage.close();
  }
}
