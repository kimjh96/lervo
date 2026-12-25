// A worktree known from its own Git entry is one `git worktree list` lists (`registered-worktree`).
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { isRegisteredWorktree } from "../src/registered-worktree.js";
import { listWorktrees } from "../src/workspace-start-effects.js";

const execute = promisify(execFile);
let home: string;
let app: string;
let linked: string;

const git = (root: string, ...arguments_: string[]) =>
  execute("git", [
    ...["-C", root, "-c", "user.name=Lervo Test", "-c", "user.email=lervo-test@example.invalid"],
    ...arguments_,
  ]);

async function repository(name: string): Promise<string> {
  const root = resolve(home, name);
  await mkdir(root);
  await git(root, "init", "--initial-branch", "main");
  await git(root, "commit", "--allow-empty", "-m", "base");
  return root;
}

beforeEach(async () => {
  home = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-registered-")));
  app = await repository("app");
  linked = resolve(home, "linked");
  await git(app, "worktree", "add", "-b", "work", linked);
});
afterEach(() => rm(home, { recursive: true, force: true }));

describe("a worktree known from its own Git entry", () => {
  it("is one the repository lists, asked from the main checkout or a linked one", async () => {
    await git(linked, "switch", "-c", "another");
    const second = resolve(home, "second");
    await git(app, "worktree", "add", "-b", "second", second);
    expect((await listWorktrees(app)).paths.has(linked)).toBe(true);
    expect(await isRegisteredWorktree(app, linked)).toBe(true);
    expect(await isRegisteredWorktree(second, linked)).toBe(true);
  });

  it("is found through a symbolic link to its folder", async () => {
    await symlink(home, resolve(home, "alias"));
    expect(await isRegisteredWorktree(app, resolve(home, "alias/linked"))).toBe(true);
  });

  it("is never another repository's, a repository of its own, or a plain folder", async () => {
    const other = await repository("other");
    await git(other, "worktree", "add", "-b", "theirs", resolve(home, "theirs"));
    await mkdir(resolve(linked, "inside"));
    for (const path of ["theirs", "other", "app", "linked/inside", "missing"])
      expect(await isRegisteredWorktree(app, resolve(home, path)), path).toBe(false);
  });

  it("is never a copy of a worktree, nor one whose entry Git pruned", async () => {
    const copy = resolve(home, "copy");
    await cp(linked, copy, { recursive: true });
    expect(await isRegisteredWorktree(app, copy)).toBe(false);
    await rm(resolve(app, ".git/worktrees/linked"), { recursive: true });
    expect((await listWorktrees(app)).paths.has(linked)).toBe(false);
    expect(await isRegisteredWorktree(app, linked)).toBe(false);
  });
});
