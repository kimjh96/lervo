import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { openKnowledgeStoreStorage } from "@lervo/project-storage";
import { sha256 } from "@lervo/repository-knowledge";
import {
  planKnowledgeStoreMigration,
  readKnowledgeStore,
  writeKnowledge,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  applyKnowledgeStoreStep,
  inspectKnowledgeStoreStage,
  type KnowledgeStoreStageOptions,
} from "../src/upgrade-knowledge-store-stage.js";
import { FakeForge, storeRepository } from "./knowledge-store-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-upgrade-resume-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const repository = () => storeRepository(roots);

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

describe("lervo upgrade --knowledge-store after an apply interrupted past its import", () => {
  it("resumes an apply stopped after `applied` under the same plan and finishes it once", async () => {
    const root = await repository();
    const forge = new FakeForge();
    const options = { forge, restoreReady: true, proposalOfferingReady: true };
    forge.failCreate = true;
    const first = await inspectKnowledgeStoreStage(root, true, options);
    expect(first).toMatchObject({ disposition: "safe_apply", requested: true });
    await expect(
      applyKnowledgeStoreStep(
        { repositoryRoot: root, stages: { knowledgeStore: first } as never },
        run(),
        options,
      ),
    ).rejects.toThrow("interrupted before the cleanup pull request");
    // The authority moved, and the cycle stopped before its cleanup and verify.
    expect(await phases(root, first.planId!)).toEqual({
      authority: "store",
      phases: ["planned", "applied"],
    });

    forge.failCreate = false;
    const { stage, receipt } = await upgrade(root, options);
    expect(stage).toMatchObject({
      disposition: "safe_apply",
      reason: "knowledge_store_migration_resume",
      planId: first.planId,
    });
    expect(receipt.appliedStages).toEqual(["knowledge_store"]);
    expect(receipt.notices[0]!.summary).toContain(first.planId!);
    expect(forge.pulls).toHaveLength(1);
    expect((await phases(root, first.planId!)).phases).toEqual(["planned", "applied", "verified"]);

    // Run again, the step has nothing left to do.
    const again = await upgrade(root, options);
    expect(again.stage).toMatchObject({
      disposition: "current",
      reason: "knowledge_store_cleanup_proposed",
    });
    expect(again.receipt.appliedStages).toEqual([]);
    expect(forge.pulls).toHaveLength(1);
  });

  it("verifies a move stopped after `applied` in a routine upgrade, and proposes no cleanup", async () => {
    const root = await repository();
    const forge = new FakeForge();
    forge.failCreate = true;
    const first = await inspectKnowledgeStoreStage(root, true, { forge });
    await expect(
      applyKnowledgeStoreStep(
        { repositoryRoot: root, stages: { knowledgeStore: first } as never },
        run(),
        { forge },
      ),
    ).rejects.toThrow("interrupted before the cleanup pull request");
    const resumed = await inspectKnowledgeStoreStage(root, false, { forge });
    expect(resumed).toMatchObject({
      disposition: "safe_apply",
      reason: "knowledge_store_migration_resume",
    });
    const receipt = run();
    await applyKnowledgeStoreStep(
      { repositoryRoot: root, stages: { knowledgeStore: resumed } as never },
      receipt,
      { forge },
    );
    expect(receipt.appliedStages).toEqual(["knowledge_store"]);
    expect((await phases(root, first.planId!)).phases).toEqual(["planned", "applied", "verified"]);
    expect(forge.pulls).toEqual([]);
    expect(await inspectKnowledgeStoreStage(root, false, { forge })).toMatchObject({
      disposition: "current",
      reason: "knowledge_store_cleanup_pending",
    });
  });

  it("applies the posted plan when the store moved on after it was planned", async () => {
    const root = await repository();
    const forge = new FakeForge();
    const options = { forge, restoreReady: true, proposalOfferingReady: true };
    // Sena posts the plan; another write moves the store before the upgrade runs.
    const storage = await openKnowledgeStoreStorage(root);
    let posted: string;
    try {
      const context = {
        repositoryRoot: root,
        evidenceRoot: root,
        storage,
        forge,
        restoreReady: true,
        proposalOfferingReady: true,
      };
      posted = (await planKnowledgeStoreMigration(context, { record: true })).plan.planId;
      const other = new TextEncoder().encode("catalog\n");
      await writeKnowledge(storage, {
        request: {
          requestId: `kwr_${"e".repeat(24)}`,
          origin: "lervo",
          baseVersion: readKnowledgeStore(storage).version,
          afterRequestIds: [],
          changes: [
            {
              itemId: `catalog_${"e".repeat(24)}`,
              kind: "catalog_entry",
              contentHash: sha256(other),
            },
          ],
        },
        contents: new Map([[sha256(other), other]]),
        writer: "local",
      });
    } finally {
      await storage.close();
    }
    const { stage, receipt } = await upgrade(root, options);
    expect(stage).toMatchObject({ disposition: "safe_apply", planId: posted });
    expect(receipt.appliedStages).toEqual(["knowledge_store"]);
    expect(await phases(root, posted)).toEqual({
      authority: "store",
      phases: ["planned", "applied", "verified"],
    });
  });
});
