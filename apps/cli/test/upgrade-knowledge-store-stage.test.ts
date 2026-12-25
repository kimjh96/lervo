import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyKnowledgeStoreStep,
  inspectKnowledgeStoreStage,
  type KnowledgeStoreStage,
} from "../src/upgrade-knowledge-store-stage.js";

const roots: string[] = [];
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

async function repository(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-upgrade-store-stage-"));
  roots.push(root);
  execFileSync("git", ["init", "--quiet", "--initial-branch=main"], { cwd: root });
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_upgrade_store_stage" }));
  return root;
}

describe("the lervo upgrade knowledge-store stage", () => {
  it("defers its own move, unasked, to the run that meets an open rollout condition", async () => {
    const root = await repository();
    expect(await inspectKnowledgeStoreStage(root, false)).toMatchObject({
      disposition: "deferred",
      reason: "knowledge_store_writer_pending",
      requested: false,
      authority: "repository",
    });
  });

  it("holds an asked-for move as Lervo debt while a rollout condition is open", async () => {
    const root = await repository();
    expect(
      await inspectKnowledgeStoreStage(root, true, { convergenceProposalsStored: false }),
    ).toMatchObject({
      disposition: "lervo_debt",
      reason: "knowledge_store_convergence_pending",
      requested: true,
    });
    expect(await inspectKnowledgeStoreStage(root, true, { restoreReady: false })).toMatchObject({
      disposition: "lervo_debt",
      reason: "knowledge_store_restore_pending",
    });
    // Proposals wait for the commit gate that offers them.
    expect(
      await inspectKnowledgeStoreStage(root, true, {
        proposalOfferingReady: false,
      }),
    ).toMatchObject({
      disposition: "lervo_debt",
      reason: "knowledge_store_proposal_offering_pending",
    });
    // A checkout whose writer is below schema 21 cannot store convergence results.
    expect(await inspectKnowledgeStoreStage(root, true)).toMatchObject({
      disposition: "lervo_debt",
      reason: "knowledge_store_writer_pending",
    });
  });

  it("applies nothing for a stage that is current", async () => {
    const root = await repository();
    const stage: KnowledgeStoreStage = {
      disposition: "current",
      reason: "knowledge_store_restored",
      requested: false,
      authority: "repository",
      planId: null,
      blockers: [],
    };
    const run = { appliedStages: [], skippedStages: [], notices: [] };
    await applyKnowledgeStoreStep(
      { repositoryRoot: root, stages: { knowledgeStore: stage } as never },
      { ...run, confirmExclusion: async () => undefined },
    );
    expect(run).toEqual({ appliedStages: [], skippedStages: [], notices: [] });
  });
});
