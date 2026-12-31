// The knowledge store view of a repository where nobody committed the Lervo setup (ADR-0987).
import { rm, symlink } from "node:fs/promises";
import { join } from "node:path";

import { loadRepositoryKnowledgeAuthority } from "@lervo/repository-knowledge";
import { describe, expect, it } from "vitest";

import { viewChangedPaths } from "../src/knowledge-store-view-files.js";
import { isolateKnowledgeStoreState } from "./knowledge-store-checkout-fixture.js";
import { git, write } from "./knowledge-store-migration-fixture.js";
import {
  bridge,
  COMMITTED,
  DELEGATION,
  GUIDE,
  IGNORE,
  LAYOUT,
  POLICY,
  project,
  sync,
  text,
  viewText,
} from "./knowledge-uncommitted-setup-fixture.js";

isolateKnowledgeStoreState();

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

  it("leaves out a bridge record that binds an uncommitted edit of a committed entrypoint", async () => {
    const root = await project();
    await write(root, "AGENTS.md", "# Agents\n");
    await write(root, "CLAUDE.md", "@AGENTS.md\n");
    git(root, "add", "AGENTS.md", "CLAUDE.md");
    git(root, "commit", "--quiet", "-m", "docs: add the entrypoints");
    await write(root, "AGENTS.md", "# Agents\n\nAn unfinished line.\n");
    const record = await bridge(root);
    expect(await viewPaths(root)).not.toContain(record);
  });

  it("reads a setup that is staged, without a file that is gone from the working tree", async () => {
    const root = await project();
    git(root, "add", ".lervo");
    await rm(join(root, LAYOUT));
    const held = await viewPaths(root);
    expect(held).toContain(POLICY);
    expect(held).not.toContain(LAYOUT);
  });

  it("keeps the committed bytes of a setup file that alone is committed", async () => {
    const root = await project();
    const ignore = await text(root, IGNORE);
    git(root, "add", IGNORE);
    git(root, "commit", "--quiet", "-m", "chore: ignore Lervo state");
    await write(root, IGNORE, `${ignore}unfinished/\n`);
    expect(await viewText(root, IGNORE)).toBe(ignore);
    expect(await viewText(root, LAYOUT)).toBe(await text(root, LAYOUT));
  });

  it("fails a cycle that reads a policy half written, and runs the next one", async () => {
    const root = await project();
    const policy = await text(root, POLICY);
    for (const part of ["", policy.slice(0, policy.indexOf("publication:"))]) {
      await write(root, POLICY, part);
      await expect(sync(root)).rejects.toMatchObject({ code: "knowledge_source_unsafe" });
    }
    await write(root, POLICY, policy);
    const { viewRoot } = await sync(root);
    expect(await loadRepositoryKnowledgeAuthority(viewRoot)).toBe("repository");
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
