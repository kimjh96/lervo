import { execFileSync } from "node:child_process";
import type * as FileSystem from "node:fs/promises";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { applyInitPlan, createInitPlan, initialKnowledgePolicyText } from "@lervo/project";
import { loadRepositoryKnowledgeAuthority } from "@lervo/repository-knowledge";
import type * as Runtime from "@lervo/repository-knowledge-runtime";
import { restoreKnowledgeStoreMigration } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runInitCommand } from "../src/init-command.js";
import { storeRecordedAuthority } from "../src/knowledge-host-authority.js";
import { knowledgeStoreMovePending } from "../src/knowledge-store-move-attention.js";
import { knowledgeStoreText } from "../src/knowledge-store-onboarding-text.js";
import { onboardKnowledgeStore } from "../src/knowledge-store-onboarding.js";
import { withKnowledgeStoreContext } from "../src/upgrade-knowledge-store-context.js";
import { git, rulePath, ruleText, write } from "./knowledge-store-fixture.js";

/** The path whose next write finds a full disk; a temporary file beside it counts as the path. */
const disk = vi.hoisted(() => ({ fullAt: null as string | null }));
/** A verify check that fails beside the real ones. */
const store = vi.hoisted(() => ({ failedCheck: null as string | null }));
vi.mock("@lervo/repository-knowledge-runtime", async (original) => {
  const actual = await original<typeof Runtime>();
  return {
    ...actual,
    moveKnowledgeToHostStore: async (
      ...args: Parameters<typeof actual.moveKnowledgeToHostStore>
    ) => {
      const moved = await actual.moveKnowledgeToHostStore(...args);
      if (store.failedCheck === null) return moved;
      const failed = { checkId: store.failedCheck, result: "failed" as const };
      const checks = [...moved.verification.checks, failed];
      return { ...moved, verification: { ...moved.verification, checks } };
    },
  };
});
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof FileSystem>();
  return {
    ...actual,
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      const path = String(args[0]);
      if (disk.fullAt === null || (path !== disk.fullAt && !path.startsWith(`${disk.fullAt}.`)))
        return actual.writeFile(...args);
      disk.fullAt = null;
      throw Object.assign(new Error("no space"), { code: "ENOSPC" });
    },
  };
});

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-store-onboarding-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  disk.fullAt = null;
  store.failedCheck = null;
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
  it("is in the host store, and the policy `lervo init` wrote says so", async () => {
    const root = await project();
    expect(await onboardKnowledgeStore(root, { policy: "name_when_initial" })).toMatchObject({
      status: "store",
      code: "store_authority",
      movedItemCount: 0,
    });
    expect(await storeRecordedAuthority(root)).toBe("store");
    expect(await loadRepositoryKnowledgeAuthority(root)).toBe("store");
    expect(await onboardKnowledgeStore(root, { policy: "leave" })).toMatchObject({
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
      const { planId } = await onboardKnowledgeStore(root, { policy: "name_when_initial" });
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
    const { planId } = await onboardKnowledgeStore(root, { policy: "name_when_initial" });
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
    expect(await onboardKnowledgeStore(root, { policy: "leave" })).toMatchObject({
      status: "store",
      movedItemCount: 1,
    });
    expect(await storeRecordedAuthority(root)).toBe("store");
    expect(await policy(root)).toBe(before);
    expect(await readFile(join(root, rulePath), "utf8")).toBe(ruleText);
  });

  it("says so too when an earlier start that failed wrote the policy", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-store-onboarding-"));
    roots.push(root);
    execFileSync("git", ["init", "--quiet", "--initial-branch=main"], { cwd: root });
    const io = { cwd: root, stdout: () => undefined, stderr: () => undefined };
    const init = () => runInitCommand(["--onboard", "--json"], io);
    // `init` publishes `.lervo` before it writes this file.
    disk.fullAt = join(root, ".gitignore");
    expect(await init()).toBe(1);
    expect(await policy(root)).toBe(initialKnowledgePolicyText);

    expect(await init()).toBe(0);

    expect(await storeRecordedAuthority(root)).toBe("store");
    expect(await loadRepositoryKnowledgeAuthority(root)).toBe("store");
  });

  it("says so at the next start when only writing the policy failed", async () => {
    const root = await project();
    disk.fullAt = join(root, ".lervo/knowledge/policy.yaml");
    const failed = await onboardKnowledgeStore(root, { policy: "name_when_initial" });
    expect(failed).toMatchObject({
      status: "store",
      code: "knowledge_store_policy_not_written",
      movedItemCount: 0,
    });
    expect(knowledgeStoreText(failed)).toContain("lervo init tries again");
    expect(await storeRecordedAuthority(root)).toBe("store");
    expect(await policy(root)).toBe(initialKnowledgePolicyText);

    // Adopting the folder changes no policy; the next `lervo init` does.
    await onboardKnowledgeStore(root, { policy: "leave" });
    expect(await policy(root)).toBe(initialKnowledgePolicyText);
    expect(await onboardKnowledgeStore(root, { policy: "name_when_initial" })).toMatchObject({
      status: "store",
      code: "store_authority",
    });
    expect(await loadRepositoryKnowledgeAuthority(root)).toBe("store");
  });

  it("leaves the policy to the cleanup when the move took files, at every start", async () => {
    const root = await project();
    await write(root, rulePath, ruleText);
    git(root, "add", "-A");
    git(root, "commit", "--quiet", "-m", "chore: seed");
    for (const movedItemCount of [1, 0]) {
      expect(await onboardKnowledgeStore(root, { policy: "name_when_initial" })).toMatchObject({
        status: "store",
        movedItemCount,
      });
      expect(await policy(root)).toBe(initialKnowledgePolicyText);
    }
  });

  it("does not name a store whose verification failed", async () => {
    const root = await project();
    store.failedCheck = "store_bytes";
    expect(await onboardKnowledgeStore(root, { policy: "name_when_initial" })).toMatchObject({
      status: "store",
      code: "knowledge_store_verification_failed",
    });
    expect(await policy(root)).toBe(initialKnowledgePolicyText);
  });

  it("keeps a policy that somebody changed since `lervo init` wrote it", async () => {
    const root = await project();
    const changed = `${await policy(root)}# ours\n`;
    await write(root, ".lervo/knowledge/policy.yaml", changed);
    expect(await onboardKnowledgeStore(root, { policy: "name_when_initial" })).toMatchObject({
      status: "store",
      code: "store_authority",
    });
    expect(await policy(root)).toBe(changed);
  });

  it("leaves the policy of a project that somebody else set up", async () => {
    const root = await project();
    const before = await policy(root);
    expect(await onboardKnowledgeStore(root, { policy: "leave" })).toMatchObject({
      status: "store",
      code: "store_authority",
    });
    expect(await policy(root)).toBe(before);
  });

  it("says why the knowledge waits, and leaves the policy alone, when it cannot move", async () => {
    const root = await project();
    git(root, "remote", "add", "origin", join(root, "missing.git"));
    const before = await policy(root);
    expect(await onboardKnowledgeStore(root, { policy: "name_when_initial" })).toMatchObject({
      status: "waiting",
      code: "knowledge_store_migration_plan_failed",
    });
    expect(await policy(root)).toBe(before);
    expect(await storeRecordedAuthority(root)).toBe("repository");
  });
});
