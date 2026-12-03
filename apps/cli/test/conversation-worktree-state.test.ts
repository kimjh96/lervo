import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { worktreeState } from "../src/conversation-worktree-state.js";

const roots: string[] = [];
let root = "";
let origin = "";

const git = (cwd: string, ...arguments_: string[]) =>
  execFileSync("git", ["-C", cwd, ...arguments_], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
  }).trim();

const commit = (cwd: string, name: string) => {
  execFileSync("sh", ["-c", `echo ${name} > ${name}.txt`], { cwd });
  git(cwd, "add", `${name}.txt`);
  git(cwd, "commit", "-q", "-m", name);
};

/** A worktree on a new `lervo/…` branch from `main`, as a conversation's. */
async function conversation(name: string): Promise<string> {
  const worktree = resolve(root, "..", `wt-${name}`);
  git(root, "worktree", "add", "-q", "-b", `lervo/${name}-abcdef`, worktree, "main");
  return worktree;
}

beforeEach(async () => {
  const base = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-sweep-")));
  roots.push(base);
  origin = resolve(base, "origin.git");
  root = resolve(base, "repo");
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "init", "-q", "-b", "main", root);
  git(root, "remote", "add", "origin", origin);
  await writeFile(resolve(root, ".gitignore"), "node_modules/\n.env\ncapture/\n");
  git(root, "add", ".gitignore");
  git(root, "commit", "-q", "-m", "base");
  git(root, "push", "-q", "-u", "origin", "main");
});

afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

const REMOVE = { kind: "remove" };
const leave = (reason: string) => ({ kind: "leave", reason });
const open = (reason: string) => ({ kind: "open", reason });

/** Writes a file of the worktree, with the directories it needs. */
async function put(worktree: string, path: string, text = "x"): Promise<void> {
  await mkdir(dirname(resolve(worktree, path)), { recursive: true });
  await writeFile(resolve(worktree, path), text);
}

const TAG = "Signature: 8a477f597d28d172789f06886806bc55\n";

/** A package with one source, committed. */
async function packaged(worktree: string): Promise<void> {
  const ignored = [
    "node_modules/",
    "dist/",
    "build/",
    "target/",
    ".env",
    "*.tsbuildinfo",
    ".lervo/",
  ];
  await put(worktree, ".gitignore", `${ignored.join("\n")}\n`);
  await put(worktree, "pkg/package.json", "{}");
  await put(worktree, "pkg/src/a.ts", "export {};");
  git(worktree, "add", ".");
  git(worktree, "commit", "-q", "-m", "package");
}

describe("what happens to a finished conversation's worktree (ADR-0700)", () => {
  it("goes when Git holds everything, or a tool marked the rest as its own", async () => {
    const worktree = await conversation("clean");
    await packaged(worktree);
    for (const path of ["pkg/node_modules/.modules.yaml", "pkg/node_modules/x/index.js"])
      await put(worktree, path);
    await put(worktree, "target/CACHEDIR.TAG", TAG);
    await put(worktree, "target/debug/a.o");
    expect(await worktreeState(worktree)).toEqual(REMOVE);
  });

  it("goes with commits only a local branch holds, and asks no remote", async () => {
    const worktree = await conversation("local");
    git(root, "remote", "remove", "origin");
    commit(worktree, "local");
    git(worktree, "switch", "-q", "-c", "eren/feature");
    commit(worktree, "feature");
    expect(await worktreeState(worktree)).toEqual(REMOVE);
  });

  it("stays open with a change, a new file, or an operation in progress", async () => {
    const worktree = await conversation("busy");
    await put(worktree, "draft.txt");
    expect(await worktreeState(worktree)).toEqual(open("uncommitted_changes"));
    await rm(resolve(worktree, "draft.txt"));
    const merging = resolve(git(worktree, "rev-parse", "--absolute-git-dir"), "MERGE_HEAD");
    await writeFile(merging, "");
    expect(await worktreeState(worktree)).toEqual(open("operation_in_progress"));
  });

  it("stays open when Git cannot be read", async () => {
    const worktree = await conversation("broken");
    await writeFile(resolve(worktree, ".git"), "gitdir: /nowhere");
    expect(await worktreeState(worktree)).toEqual(open("not_checked"));
    expect(await worktreeState(resolve(root, "..", "absent"))).toEqual(open("not_checked"));
  });

  it.each([
    ["a note under a directory named build", "notes/build/mine.md"],
    ["anything under dist, whatever made it", "pkg/dist/a.js"],
    ["a build record", "pkg/pkg.tsbuildinfo"],
    ["a directory named node_modules with no package", "notes/node_modules/mine.md"],
    ["node_modules no installer wrote", "pkg/node_modules/mine.md"],
    ["a target nothing marked", "target/mine.md"],
    ["Lervo's own state", ".lervo/state/cache/snapshot.json"],
    ["an environment file", ".env"],
  ])("is left for %s", async (_what, path) => {
    const worktree = await conversation("unknown");
    await packaged(worktree);
    await put(worktree, path);
    expect(await worktreeState(worktree)).toEqual(leave("ignored_files"));
  });

  it("is left for a node_modules with an installer's mark but no package beside it", async () => {
    const worktree = await conversation("copied");
    await packaged(worktree);
    // With a tracked file beside it, Git lists the directory itself.
    await put(worktree, "notes/keep.md");
    git(worktree, "add", ".");
    git(worktree, "commit", "-q", "-m", "notes");
    await put(worktree, "notes/node_modules/.modules.yaml");
    expect(await worktreeState(worktree)).toEqual(leave("ignored_files"));
  });

  it("is left when what a tool marked cannot be looked into", async () => {
    const worktree = await conversation("closed");
    await packaged(worktree);
    await put(worktree, "pkg/node_modules/.modules.yaml");
    await put(worktree, "pkg/node_modules/locked/index.js");
    const locked = resolve(worktree, "pkg/node_modules/locked");
    await chmod(locked, 0o000);
    try {
      expect(await worktreeState(worktree)).toEqual(leave("not_checked"));
    } finally {
      await chmod(locked, 0o700);
    }
  });

  it("is left for a mark that is not the tool's", async () => {
    const worktree = await conversation("forged");
    await packaged(worktree);
    await put(worktree, "target/CACHEDIR.TAG", "my notes");
    expect(await worktreeState(worktree)).toEqual(leave("ignored_files"));
  });

  it.each(["dist", "pkg/node_modules", "target"])(
    "is left for another repository inside %s",
    async (directory) => {
      const worktree = await conversation("nested");
      await packaged(worktree);
      await put(worktree, "pkg/node_modules/.modules.yaml");
      await put(worktree, "target/CACHEDIR.TAG", TAG);
      const nested = resolve(worktree, directory, "other");
      await mkdir(nested, { recursive: true });
      git(nested, "init", "-q");
      commit(nested, "inside");
      expect(await worktreeState(worktree)).toEqual(leave("ignored_files"));
    },
  );

  it.each(["--assume-unchanged", "--skip-worktree"])(
    "is left for a change Git was told not to look at: %s",
    async (flag) => {
      const worktree = await conversation("hidden");
      await packaged(worktree);
      git(worktree, "update-index", flag, "pkg/src/a.ts");
      expect(await worktreeState(worktree)).toEqual(REMOVE);
      await put(worktree, "pkg/src/a.ts", "changed");
      expect(git(worktree, "status", "--porcelain")).toBe("");
      expect(await worktreeState(worktree)).toEqual(leave("hidden_changes"));
    },
  );

  it("is left for submodules, which are not looked into", async () => {
    const worktree = await conversation("submodule");
    const head = git(root, "rev-parse", "HEAD");
    git(worktree, "update-index", "--add", "--cacheinfo", `160000,${head},vendor/lib`);
    git(worktree, "commit", "-q", "-m", "submodule");
    await mkdir(resolve(worktree, "vendor/lib"), { recursive: true });
    expect(await worktreeState(worktree)).toEqual(leave("not_checked"));
  });

  it("is left for a commit no branch holds, now or before", async () => {
    const detached = await conversation("detached");
    git(detached, "switch", "-q", "--detach");
    commit(detached, "lost");
    expect(await worktreeState(detached)).toEqual(leave("reflog_only_commits"));
    git(detached, "switch", "-q", "lervo/detached-abcdef");
    expect(await worktreeState(detached)).toEqual(leave("reflog_only_commits"));
    const reset = await conversation("reset");
    commit(reset, "dropped");
    git(reset, "reset", "-q", "--hard", "main");
    expect(await worktreeState(reset)).toEqual(leave("reflog_only_commits"));
    const deleted = await conversation("deleted");
    git(deleted, "switch", "-q", "-c", "eren/scratch");
    commit(deleted, "scratch");
    git(deleted, "switch", "-q", "lervo/deleted-abcdef");
    git(deleted, "branch", "-q", "-D", "eren/scratch");
    expect(await worktreeState(deleted)).toEqual(leave("reflog_only_commits"));
  });

  it("is left for a ref only the worktree has", async () => {
    const worktree = await conversation("refs");
    git(worktree, "update-ref", "refs/worktree/kept", "HEAD");
    expect(await worktreeState(worktree)).toEqual(leave("worktree_refs"));
  });
});
