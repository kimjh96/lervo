// The knowledge store view of a repository where nobody committed the Lervo setup (ADR-0987).
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  applyKnowledgeInstructionBridgePlan,
  createKnowledgeInstructionBridgePlan,
  loadRepositoryKnowledgeAuthority,
} from "@lervo/repository-knowledge";
import { inspectDocumentProposals } from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { viewChangedPaths } from "../../../packages/repository-knowledge-runtime/src/knowledge-store-view-git.js";
import { harvestKnowledgeStoreView } from "../../../packages/repository-knowledge-runtime/src/knowledge-store-view-harvest.js";
import { syncKnowledgeStoreView } from "../../../packages/repository-knowledge-runtime/src/knowledge-store-view-sync.js";
import { runKnowledgeProposal } from "../src/knowledge-proposal-command.js";
import { onboardKnowledgeStore } from "../src/knowledge-store-onboarding.js";
import { git, write } from "./knowledge-store-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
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

const POLICY = ".lervo/knowledge/policy.yaml";
const LAYOUT = ".lervo/knowledge/document-layout.yaml";
const DELEGATION = ".lervo/knowledge/convergence-delegation.json";
const IGNORE = ".lervo/.gitignore";
const GUIDE = "docs/guide.md";
const COMMITTED = "# Guide\n\nCommitted line.\n";

/** A repository with one committed document, where `lervo init` then ran and nobody committed. */
async function project(): Promise<string> {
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

async function withStore<T>(root: string, use: (storage: KnowledgeStoreStorage) => Promise<T>) {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    return await use(storage);
  } finally {
    await storage.close();
  }
}

const sync = (root: string) => withStore(root, (store) => syncKnowledgeStoreView(root, store));

/** Binds `AGENTS.md` and `CLAUDE.md` in the checkout and returns the record's path. */
async function bridge(root: string): Promise<string> {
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

const text = (root: string, path: string) => readFile(join(root, path), "utf8");
const viewText = async (root: string, path: string) => text((await sync(root)).viewRoot, path);
const viewPaths = async (root: string) =>
  git((await sync(root)).viewRoot, "ls-files")
    .trim()
    .split("\n");
const viewChanges = async (root: string) => {
  const { viewRoot } = await sync(root);
  return viewChangedPaths(viewRoot, git(viewRoot, "rev-parse", "HEAD").trim());
};
const checkoutState = (root: string) => [
  git(root, "rev-parse", "HEAD"),
  git(root, "for-each-ref", "refs/heads"),
  git(root, "status", "--porcelain", "--untracked-files=all"),
];

describe("the knowledge store view where nobody committed the Lervo setup", () => {
  it("holds the setup at repository authority and writes nothing in the checkout", async () => {
    const root = await project();
    const before = checkoutState(root);
    const { viewRoot } = await sync(root);
    expect(await loadRepositoryKnowledgeAuthority(viewRoot)).toBe("repository");
    expect(await loadRepositoryKnowledgeAuthority(root)).toBe("store");
    for (const path of [LAYOUT, ".lervo/project.yaml", IGNORE])
      expect(await text(viewRoot, path)).toBe(await text(root, path));
    expect(checkoutState(root)).toEqual(before);
  });

  it("leaves every uncommitted file outside .lervo out", async () => {
    const root = await project();
    await write(root, GUIDE, `${COMMITTED}Unfinished line.\n`);
    await write(root, "docs/draft.md", "# Draft\n");
    expect(await viewText(root, GUIDE)).toBe(COMMITTED);
    const held = await viewPaths(root);
    expect(held.filter((path) => !path.startsWith(".lervo/"))).toEqual([GUIDE]);
  });

  it("starts with no change of its own, so nothing is proposed for the setup", async () => {
    expect(await viewChanges(await project())).toEqual([]);
  });

  it("moves when the setup changes, and to the committed one once there is one", async () => {
    const root = await project();
    await sync(root);
    const ignore = await text(root, IGNORE);
    await write(root, IGNORE, `${ignore}scratch/\n`);
    expect(await viewText(root, IGNORE)).toBe(`${ignore}scratch/\n`);
    git(root, "add", "-A");
    git(root, "commit", "--quiet", "-m", "chore: set up Lervo");
    await write(root, IGNORE, `${ignore}uncommitted/\n`);
    expect(await viewText(root, IGNORE)).toBe(`${ignore}scratch/\n`);
  });

  it("neither holds nor reports one checkout's own state where no ignore file names it", async () => {
    const root = await project();
    await write(root, IGNORE, "");
    await write(root, DELEGATION, "{}\n");
    const held = await viewPaths(root);
    expect(held).toContain(POLICY);
    expect(held.filter((path) => /^\.lervo\/(data|state)\//u.test(path))).toEqual([]);
    expect(held).not.toContain(DELEGATION);
    const { viewRoot } = await sync(root);
    await write(viewRoot, DELEGATION, "{}\n");
    await write(viewRoot, ".lervo/state/cycle.json", "{}\n");
    await write(viewRoot, GUIDE, `${COMMITTED}Reviewed line.\n`);
    expect(await viewChangedPaths(viewRoot, git(viewRoot, "rev-parse", "HEAD").trim())).toEqual([
      GUIDE,
    ]);
  });

  it("does not follow a link that stands where a setup file belongs", async () => {
    const root = await project();
    await write(root, "private.txt", "private\n");
    await rm(join(root, LAYOUT));
    await symlink(join(root, "private.txt"), join(root, LAYOUT));
    expect(await viewPaths(root)).not.toContain(LAYOUT);
  });

  it("holds a bridge record only once the entrypoints it binds are committed", async () => {
    const root = await project();
    await write(root, "AGENTS.md", "# Agents\n\nRead the guide.\n");
    const record = await bridge(root);
    expect(await viewPaths(root)).not.toContain(record);
    git(root, "add", "AGENTS.md", "CLAUDE.md");
    git(root, "commit", "--quiet", "-m", "docs: add the entrypoints");
    expect(await viewText(root, record)).toBe(await text(root, record));
  });

  it("proposes a changed setup file and never replaces the owner's own with it", async () => {
    const root = await project();
    const own = await text(root, LAYOUT);
    const location = await sync(root);
    await write(location.viewRoot, LAYOUT, `${own}# Changed by Lervo.\n`);
    const now = () => new Date("2026-12-26T00:00:00.000Z");
    const harvested = await withStore(root, (storage) =>
      harvestKnowledgeStoreView({ location, storage, now }),
    );
    expect(harvested).toMatchObject({ status: "stored", proposals: 1 });
    const { proposals } = await withStore(root, (store) => inspectDocumentProposals(store, root));
    expect(proposals.map((proposal) => proposal.path)).toEqual([LAYOUT]);
    expect(await viewText(root, LAYOUT)).toContain("Changed by Lervo.");
    const refused: string[] = [];
    const applied = await runKnowledgeProposal(["apply", proposals[0]!.proposalId], {
      cwd: root,
      stdin: async () => "",
      stdout: () => undefined,
      stderr: (message) => refused.push(message),
    });
    expect(applied).toBe(1);
    expect(refused.join("")).toContain("knowledge_proposal_conflict");
    expect(await text(root, LAYOUT)).toBe(own);
  });

  it("still stops where Git ignores the setup, whose results the view could not see", async () => {
    const root = await project();
    await write(root, ".git/info/exclude", ".lervo/\n");
    await expect(sync(root)).rejects.toMatchObject({
      code: "knowledge_store_view_setup_uncommitted",
    });
  });

  it("leaves out a file of knowledge that moved to the store", async () => {
    const root = await project();
    const moved = ".lervo/knowledge/source-lineage/ab/lineage.json";
    await write(root, moved, '{"lineage":1}\n');
    expect(await viewPaths(root)).not.toContain(moved);
  });

  it("says to pull when origin holds the setup, whatever the checkout has uncommitted", async () => {
    const root = await project();
    git(root, "add", "-A");
    git(root, "commit", "--quiet", "-m", "chore: set up Lervo");
    git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    git(root, "reset", "--quiet", "HEAD~1");
    await write(root, GUIDE, `${COMMITTED}A line origin lacks.\n`);
    git(root, "commit", "--quiet", "-m", "docs: change the guide", "--", GUIDE);
    await expect(sync(root)).rejects.toMatchObject({
      code: "knowledge_store_view_setup_uncommitted",
      message: expect.stringContaining("pull"),
    });
  });

  it("still names the missing setup when the checkout holds none", async () => {
    const root = await project();
    await rm(join(root, POLICY));
    await expect(sync(root)).rejects.toMatchObject({
      code: "knowledge_store_view_setup_uncommitted",
    });
  });
});
