// pli_14a78362: a local plan (pli_b0304b57) verifies before its cleanup commit, so a commit that
// waited, such as behind a stale Git index lock, leaves `verified` in the store and the moved files
// in the checkout. `lervo upgrade --knowledge-store --apply` must commit that cleanup when run
// again, not read `verified` as a finished move.
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { readKnowledgeStore } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  applyKnowledgeStoreStep,
  inspectKnowledgeStoreStage,
  type KnowledgeStoreStageOptions,
} from "../src/upgrade-knowledge-store-stage.js";
import {
  FakeForge,
  git,
  ruleId,
  rulePath,
  ruleText,
  storeRepository,
  write,
} from "./knowledge-store-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-upgrade-local-cleanup-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

function run(): Parameters<typeof applyKnowledgeStoreStep>[1] {
  return {
    appliedStages: [],
    skippedStages: [],
    notices: [],
    confirmExclusion: async () => undefined,
  };
}

async function upgrade(root: string, options: KnowledgeStoreStageOptions) {
  const stage = await inspectKnowledgeStoreStage(root, true, options);
  const receipt = run();
  await applyKnowledgeStoreStep(
    { repositoryRoot: root, stages: { knowledgeStore: stage } as never },
    receipt,
    options,
  );
  return { stage, receipt };
}

async function phases(root: string, planId: string) {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    const ledger = readKnowledgeStore(storage);
    return {
      authority: ledger.authorities.get(storage.manifest.projectId),
      phases: ledger.migrations.get(planId)?.phases.map((phase) => phase.phase) ?? [],
    };
  } finally {
    await storage.close();
  }
}

/** A repository whose own main holds a rule its remote lacks, so the plan reads it locally. */
async function localPlanRepository(): Promise<{ root: string; extraPath: string }> {
  const root = await storeRepository(roots);
  const extra = `rule_${"d".repeat(24)}`;
  const extraPath = `docs/instructions/generated/${extra}.md`;
  await write(root, extraPath, ruleText.replaceAll(ruleId, extra));
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "-m", "docs: a rule only this checkout has");
  return { root, extraPath };
}

describe("lervo upgrade --knowledge-store after a local cleanup commit waited", () => {
  it("commits the waiting cleanup when run again, instead of reporting the move finished", async () => {
    const { root, extraPath } = await localPlanRepository();
    const options = { forge: new FakeForge(), restoreReady: true, proposalOfferingReady: true };
    // Off its base branch the cleanup commit waits, as it does behind a stale index lock.
    git(root, "checkout", "--quiet", "-b", "feature");
    const first = await inspectKnowledgeStoreStage(root, true, options);
    expect(first).toMatchObject({ disposition: "safe_apply" });
    await expect(
      applyKnowledgeStoreStep(
        { repositoryRoot: root, stages: { knowledgeStore: first } as never },
        run(),
        options,
      ),
    ).rejects.toMatchObject({ code: "knowledge_store_migration_cleanup_held" });
    const planId = first.planId!;
    // The store took the authority and verified; the moved files are all still here.
    expect(await phases(root, planId)).toEqual({
      authority: "store",
      phases: ["planned", "applied", "verified"],
    });
    expect(await exists(join(root, rulePath))).toBe(true);
    expect(await exists(join(root, extraPath))).toBe(true);
    // Unasked, the upgrade names the waiting cleanup and leaves the repository's files alone.
    expect(await inspectKnowledgeStoreStage(root, false, options)).toMatchObject({
      disposition: "current",
      reason: "knowledge_store_cleanup_pending",
      planId,
    });

    git(root, "checkout", "--quiet", "main");
    const { stage, receipt } = await upgrade(root, options);
    expect(stage).toMatchObject({
      disposition: "safe_apply",
      reason: "knowledge_store_cleanup_resume",
      planId,
    });
    expect(receipt.appliedStages).toEqual(["knowledge_store"]);
    expect(receipt.notices[0]?.summary).not.toContain("cleanup commit none");
    const message = git(root, "log", "-1", "--format=%B");
    expect(message).toContain("Lervo-Effect: knowledge_store_cleanup");
    expect(message).toContain(`Lervo-Effect-Plan: ${planId}`);
    expect(await exists(join(root, rulePath))).toBe(false);
    expect(await exists(join(root, extraPath))).toBe(false);
    expect(await inspectKnowledgeStoreStage(root, true, options)).toMatchObject({
      disposition: "current",
      reason: "store_authority",
    });

    // A branch cut before the cleanup lacks the commit, but the base branch holds it: not pending.
    git(root, "checkout", "--quiet", "-b", "older", "HEAD~1");
    expect(await inspectKnowledgeStoreStage(root, false, options)).toMatchObject({
      disposition: "current",
      reason: "store_authority",
    });
  });
});
