import { execFile as execFileCallback } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, describe, expect, it } from "vitest";

import {
  collectChangedRepositoryPaths,
  observeRepositoryChange,
} from "../../distribution/changed-verification/git-changes.mjs";

const execFile = promisify(execFileCallback);
const roots = [];

afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

async function git(root, ...arguments_) {
  await execFile("git", arguments_, { cwd: root });
}

async function repositoryFixture() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-changed-runtime-verification-"));
  roots.push(root);
  await mkdir(resolve(root, "tracked"));
  await writeFile(resolve(root, "tracked/base.ts"), "export const base = 1;\n");
  await git(root, "init", "--initial-branch=main");
  await git(root, "config", "user.name", "Lervo Test");
  await git(root, "config", "user.email", "lervo-test@example.invalid");
  await git(root, "add", ".");
  await git(root, "commit", "-m", "test: initialize changed path fixture");
  return root;
}

async function linkedWorktree(root) {
  const path = resolve(root, "candidate");
  await git(root, "worktree", "add", "--detach", path, "HEAD");
  return path;
}

const record = (root, commit) =>
  git(root, "update-ref", "refs/worktree/lervo/verification-base", commit);

describe("changed repository path observation", () => {
  it("collects modified, staged, and untracked paths without newline ambiguity", async () => {
    const root = await repositoryFixture();
    await writeFile(resolve(root, "tracked/base.ts"), "export const base = 2;\n");
    await writeFile(resolve(root, "tracked/staged.ts"), "export const staged = true;\n");
    await git(root, "add", "tracked/staged.ts");
    await writeFile(resolve(root, "untracked\nfixture.json"), "{}\n");

    await expect(collectChangedRepositoryPaths(root)).resolves.toEqual([
      "tracked/base.ts",
      "tracked/staged.ts",
      "untracked\nfixture.json",
    ]);
  });

  it("returns an empty bounded observation for a clean repository", async () => {
    const root = await repositoryFixture();
    await expect(collectChangedRepositoryPaths(root)).resolves.toEqual([]);
  });

  it("counts what a checkout committed since its recorded base", async () => {
    const root = await repositoryFixture();
    const candidate = await linkedWorktree(root);
    await record(candidate, "HEAD");
    await expect(collectChangedRepositoryPaths(candidate)).resolves.toEqual([]);

    await writeFile(resolve(candidate, "tracked/base.ts"), "export const base = 2;\n");
    await git(candidate, "commit", "-am", "test: commit a candidate");
    await writeFile(resolve(candidate, "tracked/later.ts"), "export const later = true;\n");
    await expect(collectChangedRepositoryPaths(candidate)).resolves.toEqual([
      "tracked/base.ts",
      "tracked/later.ts",
    ]);
  });

  it("counts only what follows the last recorded base of a worktree that moved", async () => {
    const root = await repositoryFixture();
    const view = await linkedWorktree(root);
    await record(view, "HEAD");
    await writeFile(resolve(root, "tracked/base.ts"), "export const base = 2;\n");
    await git(root, "commit", "-am", "test: commit elsewhere");
    await git(view, "checkout", "--detach", "--force", "main");
    await record(view, "main");
    await writeFile(resolve(view, "tracked/document.md"), "changed\n");
    await expect(collectChangedRepositoryPaths(view)).resolves.toEqual(["tracked/document.md"]);
  });

  it("says when no base was recorded, so an empty list is not read as no change", async () => {
    const root = await repositoryFixture();
    const candidate = await linkedWorktree(root);
    // Another worktree's record is not this one's.
    await record(root, "HEAD");
    await writeFile(resolve(candidate, "tracked/base.ts"), "export const base = 2;\n");
    await git(candidate, "commit", "-am", "test: commit a candidate");
    await expect(observeRepositoryChange(candidate)).resolves.toEqual({ base: null, paths: [] });
  });

  it("preserves a typed failure when the target is not a Git repository", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-changed-runtime-verification-invalid-"));
    roots.push(root);
    await expect(collectChangedRepositoryPaths(root)).rejects.toThrow(
      "Changed repository paths could not be observed from Git.",
    );
  });
});
