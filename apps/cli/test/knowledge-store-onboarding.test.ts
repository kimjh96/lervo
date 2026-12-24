import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { loadRepositoryKnowledgeAuthority } from "@lervo/repository-knowledge";
import { restoreKnowledgeStoreMigration } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { storeRecordedAuthority } from "../src/knowledge-host-authority.js";
import { knowledgeStoreMovePending } from "../src/knowledge-store-move-attention.js";
import { onboardKnowledgeStore } from "../src/knowledge-store-onboarding.js";
import { withKnowledgeStoreContext } from "../src/upgrade-knowledge-store-context.js";
import { git, rulePath, ruleText, write } from "./knowledge-store-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-store-onboarding-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** A project `lervo init` just made: its event writer is not active and nothing is committed. */
async function project(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-store-onboarding-"));
  roots.push(root);
  execFileSync("git", ["init", "--quiet", "--initial-branch=main"], { cwd: root });
  await applyInitPlan(await createInitPlan({ root, projectId: "prj_store_onboarding" }));
  return root;
}

const policy = (root: string) => readFile(join(root, ".lervo/knowledge/policy.yaml"), "utf8");

describe("a project's knowledge at its start", () => {
  it("is in the host store, and the policy this run made says so", async () => {
    const root = await project();
    expect(await onboardKnowledgeStore(root, { policyCreated: true })).toMatchObject({
      status: "store",
      code: "store_authority",
      movedItemCount: 0,
    });
    expect(await storeRecordedAuthority(root)).toBe("store");
    expect(await loadRepositoryKnowledgeAuthority(root)).toBe("store");
    expect(await onboardKnowledgeStore(root, { policyCreated: false })).toMatchObject({
      status: "store",
      code: "store_authority",
    });
  });

  it.each(["never", "before the start", "after the start"])(
    "comes back from the store with a policy that agrees, committed %s",
    async (committed) => {
      const root = await project();
      const commit = () => {
        git(root, "add", "-A");
        git(root, "commit", "--quiet", "-m", "chore: seed");
      };
      if (committed === "before the start") commit();
      const before = await policy(root);
      const { planId } = await onboardKnowledgeStore(root, { policyCreated: true });
      if (committed === "after the start") commit();
      const restore = () =>
        withKnowledgeStoreContext(root, {}, (context) =>
          restoreKnowledgeStoreMigration(context, { planId: planId! }),
        );
      expect(await restore()).toMatchObject({ state: "restored", returnedPolicy: true });
      expect(await storeRecordedAuthority(root)).toBe("repository");
      expect(await loadRepositoryKnowledgeAuthority(root)).toBe("repository");
      expect((await policy(root)).startsWith(before)).toBe(true);
      expect(await knowledgeStoreMovePending(root)).toBe(true);
      expect(await restore()).toMatchObject({ state: "restored", returnedPolicy: false });
    },
  );

  it("still waits for the move where a restored project's policy names the store", async () => {
    const root = await project();
    const { planId } = await onboardKnowledgeStore(root, { policyCreated: true });
    const named = await policy(root);
    await withKnowledgeStoreContext(root, {}, (context) =>
      restoreKnowledgeStoreMigration(context, { planId: planId! }),
    );
    await write(root, ".lervo/knowledge/policy.yaml", named);
    expect(await loadRepositoryKnowledgeAuthority(root)).toBe("store");
    expect(await knowledgeStoreMovePending(root)).toBe(true);
  });

  it("still waits for the move where the policy does not read", async () => {
    const root = await project();
    await write(root, ".lervo/knowledge/policy.yaml", `${await policy(root)}knowledge: [\n`);
    await expect(loadRepositoryKnowledgeAuthority(root)).rejects.toMatchObject({
      code: "knowledge_source_unsafe",
    });
    expect(await knowledgeStoreMovePending(root)).toBe(true);
  });

  it("moves knowledge a project already has and leaves its files alone", async () => {
    const root = await project();
    await write(root, rulePath, ruleText);
    git(root, "add", "-A");
    git(root, "commit", "--quiet", "-m", "chore: seed");
    const before = await policy(root);
    expect(await onboardKnowledgeStore(root, { policyCreated: false })).toMatchObject({
      status: "store",
      movedItemCount: 1,
    });
    expect(await storeRecordedAuthority(root)).toBe("store");
    expect(await policy(root)).toBe(before);
    expect(await readFile(join(root, rulePath), "utf8")).toBe(ruleText);
  });

  it("keeps the policy text of a file this run did not write", async () => {
    const root = await project();
    const before = await policy(root);
    expect(await onboardKnowledgeStore(root, { policyCreated: false })).toMatchObject({
      status: "store",
      code: "store_authority",
    });
    expect(await policy(root)).toBe(before);
  });

  it("says why the knowledge waits, and leaves the policy alone, when it cannot move", async () => {
    const root = await project();
    git(root, "remote", "add", "origin", join(root, "missing.git"));
    const before = await policy(root);
    expect(await onboardKnowledgeStore(root, { policyCreated: true })).toMatchObject({
      status: "waiting",
      code: "knowledge_store_migration_plan_failed",
    });
    expect(await policy(root)).toBe(before);
    expect(await storeRecordedAuthority(root)).toBe("repository");
  });
});
