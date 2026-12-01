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
  it("only reports where the knowledge is unless --knowledge-store asks for the move", async () => {
    const root = await repository();
    expect(await inspectKnowledgeStoreStage(root, false)).toMatchObject({
      disposition: "current",
      reason: "knowledge_store_not_requested",
      requested: false,
      authority: "repository",
    });
  });

  it("blocks an asked-for move it cannot plan, now that convergence stores its proposals", async () => {
    // pli_cd614736 opened the gate, so the stage plans; this checkout has no schema 20 writer and
    // no origin, so the step it cannot check is blocked, never reported current or waiting.
    const root = await repository();
    expect(await inspectKnowledgeStoreStage(root, true)).toMatchObject({
      disposition: "blocked",
      reason: "knowledge_store_unreadable",
      requested: true,
    });
  });

  it("applies nothing for a stage nobody asked for", async () => {
    const root = await repository();
    const stage: KnowledgeStoreStage = {
      disposition: "current",
      reason: "knowledge_store_not_requested",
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
