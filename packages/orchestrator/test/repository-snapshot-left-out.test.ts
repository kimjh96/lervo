import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { readRepositoryFile } from "@lervo/context";
import { afterEach, expect, it } from "vitest";

import {
  captureRepositorySnapshot,
  inspectManagedRepositoryChanges,
  revisionWithinOneCheckout,
} from "../src/index.js";
import {
  captureRepositorySnapshotWithCache,
  defaultRepositorySnapshotPolicy,
} from "../src/repository-snapshot.js";
import { createCachedRepositorySnapshotCapture } from "../src/repository-snapshot-cache.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function repository(files: readonly string[]): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-snapshot-left-out-"));
  roots.push(root);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  for (const path of files) await put(root, path, "text\n");
  return root;
}

async function put(root: string, path: string, text: string): Promise<void> {
  await mkdir(dirname(resolve(root, path)), { recursive: true });
  await writeFile(resolve(root, path), text);
}

it("names what its policy left out, in one order, and none of it is in the revision", async () => {
  const root = await repository(["a.txt", "vendor/b.txt", "docs/.vercel/c.md", ".lervo/state/d"]);
  const { files, leftOut } = await captureRepositorySnapshot(root);
  expect(Object.keys(files)).toEqual(["a.txt"]);
  expect(leftOut).toEqual({
    paths: [".git", ".lervo/state", "docs/.vercel", "vendor"],
    ignored: [],
  });
});

it("does not name what Git ignores, also when Git began to ignore it since", async () => {
  const root = await repository([
    "a.txt",
    "vendor/b.txt",
    "docs/.vercel/c.md",
    ".lervo/state/d",
    ".lervo/e",
  ]);
  const capture = createCachedRepositorySnapshotCapture();
  expect(await capture(root)).toMatchObject({
    leftOut: { paths: [".git", ".lervo/state", "docs/.vercel", "vendor"] },
  });
  await put(root, ".gitignore", "vendor/\n.lervo/state/\n");
  expect(await capture(root)).toMatchObject({ leftOut: { paths: [".git", "docs/.vercel"] } });
  await put(root, ".gitignore", "docs/\n.lervo/state/\n");
  expect(await capture(root)).toMatchObject({ leftOut: { paths: [".git", "vendor"] } });
});

it("names what Git ignores inside what its policy left out", async () => {
  const root = await repository(["a.txt", "vendor/b.txt", "vendor/out/c.txt", "vendor/d.log"]);
  await put(root, ".gitignore", "out/\n*.log\n");
  await put(root, "e.log", "not inside\n");
  const { leftOut } = await captureRepositorySnapshot(root);
  expect(leftOut).toEqual({
    paths: [".git", "vendor"],
    ignored: ["vendor/d.log", "vendor/out/"],
  });
  execFileSync("git", ["add", "-f", "vendor/d.log"], { cwd: root });
  expect((await captureRepositorySnapshot(root)).leftOut.ignored).toEqual(["vendor/out/"]);
});

/** A repository of these files with one commit, and a linked worktree of it. */
async function linkedWorktree(files: readonly string[]) {
  const root = await repository(files);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.invalid", ...args], {
      cwd: root,
    });
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  const worktree = `${root}-linked`;
  roots.push(worktree);
  git("worktree", "add", "-q", "-b", "linked", worktree);
  return { root, worktree };
}

it("gives a linked worktree of the same files the capture of its repository", async () => {
  const { root, worktree } = await linkedWorktree(["a.txt", "vendor/b.txt"]);
  const { writes: _writes, gitEntry, ...expected } = await captureRepositorySnapshot(root);
  const { writes: _own, gitEntry: named, ...linked } = await captureRepositorySnapshot(worktree);
  expect(linked).toEqual(expected);
  expect(named).not.toBe(gitEntry);
  await put(worktree, "a.txt", "changed\n");
  expect((await captureRepositorySnapshot(worktree)).revision).not.toBe(expected.revision);
});

it.each<[string, (worktree: string) => Promise<void>]>([
  [
    "names another folder",
    async (worktree) => {
      const other = `${worktree}-other-git`;
      roots.push(other);
      execFileSync("git", ["clone", "-q", "--bare", worktree, other]);
      execFileSync("git", ["--git-dir", other, "config", "core.bare", "false"]);
      await put(worktree, ".git", `gitdir: ${other}\n`);
    },
  ],
  ["is gone", (worktree) => rm(resolve(worktree, ".git"))],
  [
    "became a folder",
    async (worktree) => {
      await rename(resolve(worktree, ".git"), resolve(worktree, "vendor/git-file"));
      execFileSync("git", ["init", "-q"], { cwd: worktree });
    },
  ],
])("names the Git file of a worktree as changed once it %s", async (_how, change) => {
  const { worktree } = await linkedWorktree(["a.txt", "vendor/b.txt"]);
  const before = await captureRepositorySnapshot(worktree);
  const revision = revisionWithinOneCheckout(
    (root) => captureRepositorySnapshot(root),
    before.gitEntry,
  );
  expect([await revision(worktree), await revision(worktree)]).toEqual([
    before.revision,
    before.revision,
  ]);

  await change(worktree);
  const after = await captureRepositorySnapshot(worktree);
  expect(after.revision).toBe(before.revision);
  expect(inspectManagedRepositoryChanges({ before, after, managedChanges: [] })).toMatchObject({
    changedPaths: [".git"],
    unmanagedPaths: [".git"],
  });
  expect(await revision(worktree)).not.toBe(before.revision);
});

it("leaves the Git file out of a capture that starts from hashes that hold it", async () => {
  const root = await repository(["a.txt"]);
  execFileSync("git", ["init", "-q", `--separate-git-dir=${root}-git`], { cwd: root });
  roots.push(`${root}-git`);
  const { snapshot, state } = await captureRepositorySnapshotWithCache({
    repositoryRoot: root,
    policy: defaultRepositorySnapshotPolicy,
    previous: undefined,
    readFile: readRepositoryFile,
  });
  expect(Object.keys(snapshot.files)).toEqual(["a.txt"]);
  // An earlier release kept the hash of the file; its own stat identity still holds.
  const held = { kind: "file", identity: "1:2:3:4:5", hash: "sha256:0", byteLength: 1 } as const;
  const next = await captureRepositorySnapshotWithCache({
    repositoryRoot: root,
    policy: defaultRepositorySnapshotPolicy,
    previous: { ...state, entries: new Map([...state.entries, [".git", held]]) },
    readFile: readRepositoryFile,
  });
  expect(next.snapshot).toEqual(snapshot);
  expect([...next.state.entries.keys()]).toEqual(["a.txt"]);
});
