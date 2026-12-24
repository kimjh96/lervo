// ADR-0935: a routine upgrade moves a repository's knowledge into this host's store by itself, and
// leaves every repository file, ref, and remote branch as it was.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import {
  ghKnowledgeStoreMigrationForge,
  restoreKnowledgeStoreMigration,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  applyKnowledgeStoreStep,
  inspectKnowledgeStoreStage,
  type KnowledgeStoreStage,
} from "../src/upgrade-knowledge-store-stage.js";
import { FakeForge, git, rulePath, storeRepository, write } from "./knowledge-store-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-host-move-stage-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const POLICY = ".lervo/knowledge/policy.yaml";

const repositoryState = (root: string) => ({
  status: git(root, "status", "--porcelain"),
  refs: git(root, "for-each-ref", "--format=%(refname) %(objectname)"),
  remote: git(root, "ls-remote", "origin"),
});

async function step(root: string, stage: KnowledgeStoreStage, forge = new FakeForge()) {
  const receipt: Pick<
    Parameters<typeof applyKnowledgeStoreStep>[1],
    "appliedStages" | "skippedStages" | "notices"
  > = { appliedStages: [], skippedStages: [], notices: [] };
  await applyKnowledgeStoreStep(
    { repositoryRoot: root, stages: { knowledgeStore: stage } as never },
    { ...receipt, confirmExclusion: async () => undefined },
    { forge },
  );
  return receipt;
}

async function restore(root: string, planId: string) {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    await restoreKnowledgeStoreMigration(
      {
        repositoryRoot: root,
        evidenceRoot: root,
        storage,
        forge: ghKnowledgeStoreMigrationForge(root),
      },
      { planId },
    );
  } finally {
    await storage.close();
  }
}

describe("the knowledge move of a routine upgrade", () => {
  it("moves the knowledge, changes nothing in the repository, and leaves the cleanup to a request", async () => {
    const root = await storeRepository(roots);
    const before = repositoryState(root);
    const forge = new FakeForge();
    const ready = await inspectKnowledgeStoreStage(root, false, { forge });
    expect(ready).toMatchObject({
      disposition: "safe_apply",
      reason: "knowledge_store_migration_ready",
      planId: null,
    });
    const receipt = await step(root, ready, forge);
    expect(receipt).toMatchObject({ appliedStages: ["knowledge_store"], skippedStages: [] });
    expect(receipt.notices).toHaveLength(1);
    expect(receipt.notices[0]!.summary).toContain("No repository file changed");
    expect(repositoryState(root)).toEqual(before);
    expect(forge.pulls).toEqual([]);

    const after = await inspectKnowledgeStoreStage(root, false, { forge });
    expect(after).toMatchObject({
      disposition: "current",
      reason: "knowledge_store_cleanup_pending",
      authority: "store",
    });
    expect(receipt.notices[0]!.undo).toBe(`lervo knowledge store restore --plan ${after.planId}`);
    expect(await step(root, after, forge)).toMatchObject({ appliedStages: [], notices: [] });

    const asked = await inspectKnowledgeStoreStage(root, true, { forge });
    expect(asked).toMatchObject({
      disposition: "safe_apply",
      reason: "knowledge_store_cleanup_resume",
      planId: after.planId,
    });
    expect(await step(root, asked, forge)).toMatchObject({ appliedStages: ["knowledge_store"] });
    expect(forge.pulls).toHaveLength(1);
  });

  it("moves in the run that meets an open condition", async () => {
    const root = await storeRepository(roots);
    const deferred = await inspectKnowledgeStoreStage(root, false, { restoreReady: false });
    expect(deferred).toMatchObject({
      disposition: "deferred",
      reason: "knowledge_store_restore_pending",
    });
    expect(await step(root, deferred)).toMatchObject({ appliedStages: ["knowledge_store"] });
  });

  it("holds as debt, naming the file, while the checkout has knowledge its base lacks", async () => {
    const root = await storeRepository(roots);
    const ready = await inspectKnowledgeStoreStage(root, false);
    await write(root, rulePath, "edited\n");
    const blocked = await inspectKnowledgeStoreStage(root, false);
    expect(blocked).toMatchObject({
      disposition: "lervo_debt",
      reason: "knowledge_store_migration_blocked",
      blockers: [{ code: "knowledge_store_migration_checkout_differs", path: rulePath }],
    });
    expect(await step(root, blocked)).toMatchObject({
      appliedStages: [],
      skippedStages: [{ stage: "knowledge_store", reason: "knowledge_store_migration_blocked" }],
    });
    // The edit came after the plan: the step reports it and the rest of the upgrade goes on.
    expect(await step(root, ready)).toMatchObject({
      appliedStages: [],
      skippedStages: [{ stage: "knowledge_store", reason: "knowledge_store_migration_blocked" }],
    });
    expect(await inspectKnowledgeStoreStage(root, false)).toMatchObject({
      authority: "repository",
    });
  });

  it("holds as debt with the reason when the base branch cannot be read", async () => {
    const root = await storeRepository(roots);
    git(root, "remote", "set-url", "origin", join(root, "missing.git"));
    const stage = await inspectKnowledgeStoreStage(root, false);
    expect(stage).toMatchObject({ disposition: "lervo_debt", authority: "repository" });
    expect(stage.reason).toBe("knowledge_store_migration_plan_failed");
    expect(stage.blockers).toHaveLength(1);
  });

  it("names the plan or the forge, never the store, when an asked-for step cannot read them", async () => {
    const root = await storeRepository(roots);
    const url = git(root, "remote", "get-url", "origin").trim();
    git(root, "remote", "set-url", "origin", join(root, "missing.git"));
    expect(await inspectKnowledgeStoreStage(root, true)).toMatchObject({
      disposition: "blocked",
      authority: "repository",
      reason: "knowledge_store_migration_plan_failed",
    });
    git(root, "remote", "set-url", "origin", url);
    await step(root, await inspectKnowledgeStoreStage(root, false));
    const forge = new FakeForge();
    forge.pullRequest = async () => {
      throw new Error("gh is not signed in");
    };
    expect(await inspectKnowledgeStoreStage(root, true, { forge })).toMatchObject({
      disposition: "blocked",
      authority: "store",
      reason: "knowledge_store_forge_unreadable",
      blockers: [{ code: "knowledge_store_forge_unreadable", message: "gh is not signed in" }],
    });
  });

  it("leaves a repository its owner restored where it is until somebody asks", async () => {
    const root = await storeRepository(roots);
    await step(root, await inspectKnowledgeStoreStage(root, false));
    await restore(root, (await inspectKnowledgeStoreStage(root, false)).planId!);
    const held = await inspectKnowledgeStoreStage(root, false);
    expect(held).toMatchObject({ disposition: "current", reason: "knowledge_store_restored" });
    expect(await step(root, held)).toMatchObject({ appliedStages: [], skippedStages: [] });
    expect(await inspectKnowledgeStoreStage(root, true, { forge: new FakeForge() })).toMatchObject({
      disposition: "safe_apply",
      reason: "knowledge_store_migration_ready",
    });
  });

  it("does not start an empty store where the policy names one this host lacks", async () => {
    const root = await storeRepository(roots);
    await write(
      root,
      POLICY,
      `${git(root, "show", `HEAD:${POLICY}`)}knowledge:\n  authority: store\n`,
    );
    expect(await inspectKnowledgeStoreStage(root, false)).toMatchObject({
      disposition: "current",
      reason: "knowledge_store_empty_host",
    });
  });
});
