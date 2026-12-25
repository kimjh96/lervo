// Where the knowledge store view starts while the default branch has no Lervo setup (ADR-0942).
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  applyKnowledgeStoreMigration,
  planKnowledgeStoreMigration,
} from "@lervo/repository-knowledge-runtime";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { storedProposalBaseRef } from "../../../packages/repository-knowledge-runtime/src/document-proposal-base.js";
import { syncKnowledgeStoreView } from "../../../packages/repository-knowledge-runtime/src/knowledge-store-view-sync.js";
import { FakeForge, git, storeRepository, write } from "./knowledge-store-fixture.js";

const roots: string[] = [];
const configured = process.env.LERVO_USER_STATE_DIRECTORY;
beforeEach(async () => {
  const state = await mkdtemp(resolve(tmpdir(), "lervo-setup-branch-state-"));
  roots.push(state);
  process.env.LERVO_USER_STATE_DIRECTORY = state;
});
afterEach(async () => {
  if (configured === undefined) delete process.env.LERVO_USER_STATE_DIRECTORY;
  else process.env.LERVO_USER_STATE_DIRECTORY = configured;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const SETUP = "fix/set-up-lervo";
const GUIDE = "docs/guide.md";

async function withStore<T>(root: string, use: (storage: KnowledgeStoreStorage) => Promise<T>) {
  const storage = await openKnowledgeStoreStorage(root);
  try {
    return await use(storage);
  } finally {
    await storage.close();
  }
}

async function commitGuide(root: string, line: string): Promise<void> {
  await write(root, GUIDE, `# Guide\n\n${line}\n`);
  git(root, "add", GUIDE);
  git(root, "commit", "--quiet", "-m", "docs: change the guide");
}

/**
 * A checkout on the pushed branch that set Lervo up, which its store was moved from. `main`, the
 * default branch of its remote, never had a Lervo file. With `unpushedLine`, the store was moved
 * from a commit only this checkout has, before the clone learned which branch is origin's default.
 */
async function setUpOnBranch(unpushedLine?: string): Promise<string> {
  const root = await storeRepository(roots, { [GUIDE]: "# Guide\n\nPushed line.\n" });
  git(root, "branch", "-m", "main", SETUP);
  git(root, "push", "--quiet", "origin", SETUP);
  const emptyTree = git(root, "hash-object", "-t", "tree", "/dev/null").trim();
  const plain = git(root, "commit-tree", emptyTree, "-m", "chore: start").trim();
  git(root, "push", "--quiet", "--force", "origin", `${plain}:refs/heads/main`);
  git(root, "fetch", "--quiet", "origin");
  if (unpushedLine !== undefined) {
    await commitGuide(root, unpushedLine);
    git(root, "remote", "set-head", "origin", "--delete");
  }
  await withStore(root, async (storage) => {
    const context = {
      repositoryRoot: root,
      evidenceRoot: root,
      storage,
      forge: new FakeForge(),
      restoreReady: true,
      proposalOfferingReady: true,
      baseBranch: SETUP,
    };
    const { plan } = await planKnowledgeStoreMigration(context, { record: true });
    await applyKnowledgeStoreMigration(context, { planId: plan.planId });
  });
  git(root, "remote", "set-head", "origin", "main");
  return root;
}

/**
 * Origin's `main` gets the setup, while the local `main` checked out here stays one merge behind.
 * That holds the project file, which opens the store, but not the policy. The setup branch goes on
 * with a line of its own.
 */
async function checkOutMainBehindOrigin(root: string): Promise<void> {
  git(root, "checkout", "--quiet", "--no-track", "-b", "main", "refs/remotes/origin/main");
  git(root, "checkout", SETUP, "--", ".lervo/project.yaml");
  git(root, "commit", "--quiet", "-m", "chore: name the project");
  const behind = git(root, "rev-parse", "HEAD").trim();
  const merged = git(
    root,
    ...["commit-tree", `${SETUP}^{tree}`, "-p", behind, "-p", SETUP, "-m", "chore: set up Lervo"],
  ).trim();
  git(root, "push", "--quiet", "origin", `${merged}:refs/heads/main`);
  git(root, "checkout", "--quiet", SETUP);
  await commitGuide(root, "A later line of the old branch.");
  git(root, "push", "--quiet", "origin", SETUP);
  git(root, "checkout", "--quiet", "main");
  git(root, "fetch", "--quiet", "origin");
}

function deleteSetupBranch(root: string): void {
  git(root, "branch", "-D", SETUP);
  git(root, "update-ref", "-d", `refs/remotes/origin/${SETUP}`);
}

const sync = (root: string) => withStore(root, (store) => syncKnowledgeStoreView(root, store));
const viewGuide = async (root: string) =>
  readFile(join((await sync(root)).viewRoot, GUIDE), "utf8");
const proposalBase = (root: string) =>
  withStore(root, (store) => storedProposalBaseRef(root, store));
const checkoutState = (root: string) => [
  git(root, "rev-parse", "--symbolic-full-name", "HEAD"),
  git(root, "rev-parse", "HEAD"),
  // Lervo's run state, which the policy's branch ignores and a branch without it lists.
  git(root, "status", "--porcelain", "--", ".", ":(exclude).lervo/state"),
];

describe("the knowledge store view of a repository whose default branch has no Lervo setup", () => {
  it("starts from the setup branch's own HEAD while it is checked out, and writes nothing there", async () => {
    const root = await setUpOnBranch();
    await commitGuide(root, "The owner's unpushed line.");
    const before = checkoutState(root);
    expect(await viewGuide(root)).toContain("unpushed line");
    expect(checkoutState(root)).toEqual(before);
  });

  it("starts from the setup branch, never the feature branch checked out beside it", async () => {
    const root = await setUpOnBranch();
    git(root, "checkout", "--quiet", "-b", "feature");
    await commitGuide(root, "Unfinished feature text.");
    expect(await viewGuide(root)).toContain("Pushed line");
  });

  it("judges proposals on the setup branch's remote copy, so an unpushed commit settles none", async () => {
    const root = await setUpOnBranch();
    await commitGuide(root, "The owner's unpushed line.");
    expect(await proposalBase(root)).toBe(`refs/remotes/origin/${SETUP}`);
  });

  it("starts from the default branch once that holds the setup", async () => {
    const root = await setUpOnBranch();
    git(root, "push", "--quiet", "--force", "origin", `${SETUP}:refs/heads/main`);
    git(root, "fetch", "--quiet", "origin");
    await commitGuide(root, "A later line of the old branch.");
    expect(await viewGuide(root)).toContain("Pushed line");
    expect(await proposalBase(root)).toBe("refs/remotes/origin/main");
  });

  it("names the missing setup when no branch it may read holds one", async () => {
    const root = await setUpOnBranch();
    git(root, "checkout", "--quiet", "-b", "feature");
    deleteSetupBranch(root);
    await expect(sync(root)).rejects.toMatchObject({
      code: "knowledge_store_view_setup_uncommitted",
      message: expect.stringContaining("commit the .lervo files there"),
    });
  });

  it("shares origin's default branch with proposals while the local one is behind it", async () => {
    const root = await setUpOnBranch();
    await checkOutMainBehindOrigin(root);
    const before = checkoutState(root);
    expect(await viewGuide(root)).toContain("Pushed line");
    expect(await proposalBase(root)).toBe("refs/remotes/origin/main");
    deleteSetupBranch(root);
    expect(await viewGuide(root)).toContain("Pushed line");
    expect(checkoutState(root)).toEqual(before);
  });

  it("shares it as well while the local default branch holds commits of its own", async () => {
    const root = await setUpOnBranch();
    await checkOutMainBehindOrigin(root);
    await commitGuide(root, "The owner's line beside no setup.");
    expect(await viewGuide(root)).toContain("Pushed line");
    expect(await proposalBase(root)).toBe("refs/remotes/origin/main");
  });

  it("keeps the local setup branch as the base after a move from its unpushed commits", async () => {
    const root = await setUpOnBranch("The owner's unpushed line.");
    git(root, "checkout", "--quiet", "-b", "feature");
    await commitGuide(root, "Unfinished feature text.");
    expect(await viewGuide(root)).toContain("unpushed line");
    expect(await proposalBase(root)).toBe(`refs/heads/${SETUP}`);
  });

  it("says to pull when only origin's default branch holds the setup", async () => {
    const root = await setUpOnBranch("The owner's unpushed line.");
    await checkOutMainBehindOrigin(root);
    await commitGuide(root, "The owner's line beside no setup.");
    deleteSetupBranch(root);
    await expect(sync(root)).rejects.toMatchObject({
      code: "knowledge_store_view_setup_uncommitted",
      message: expect.stringContaining("pull it into the local default branch"),
    });
  });

  it("leaves a setup branch that lost the policy", async () => {
    const root = await setUpOnBranch();
    git(root, "rm", "--quiet", ".lervo/knowledge/policy.yaml");
    git(root, "commit", "--quiet", "-m", "chore: remove the policy");
    git(root, "push", "--quiet", "origin", SETUP);
    expect(await proposalBase(root)).toBe("refs/remotes/origin/main");
    await expect(sync(root)).rejects.toMatchObject({
      code: "knowledge_store_view_setup_uncommitted",
    });
  });
});
