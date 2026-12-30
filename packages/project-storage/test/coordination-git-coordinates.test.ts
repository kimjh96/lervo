import { execFile } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { gitCoordinates, type GitDiscovery } from "../src/index.js";

const execute = promisify(execFile);
const temporaryRoots: string[] = [];

// A GIT_* variable that may redirect discovery disables reuse, so tests run without the caller's.
let gitEnvironment: [string, string | undefined][] = [];
beforeEach(() => {
  gitEnvironment = Object.entries(process.env).filter(([name]) => name.startsWith("GIT_"));
  for (const [name] of gitEnvironment) delete process.env[name];
});
afterEach(async () => {
  for (const [name, value] of gitEnvironment) process.env[name] = value;
  await Promise.all(
    temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function temporaryDirectory(): Promise<string> {
  const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-git-coordinates-")));
  temporaryRoots.push(root);
  return root;
}

async function git(root: string, ...arguments_: string[]): Promise<void> {
  await execute("git", ["-C", root, ...arguments_]);
}

/** A main checkout with one commit and a linked worktree of it. */
async function linkedWorktree() {
  const main = await temporaryDirectory();
  await git(main, "init", "--quiet");
  await git(main, "config", "user.email", "lervo-test@example.invalid");
  await git(main, "config", "user.name", "Lervo Test");
  await git(main, "commit", "--quiet", "--allow-empty", "-m", "fixture");
  const worktree = resolve(await temporaryDirectory(), "worktree");
  await git(main, "worktree", "add", "--quiet", "--detach", worktree, "HEAD");
  const gitDirectory = resolve(main, ".git/worktrees/worktree");
  return { main, worktree, gitDirectory };
}

/** Runs `operation` with a Git that refuses to answer, which the checkout's files never overrule. */
async function whileGitRefuses<T>(operation: () => Promise<T>): Promise<T> {
  const path = process.env.PATH;
  const directory = await temporaryDirectory();
  await writeFile(resolve(directory, "git"), "#!/bin/sh\nexit 128\n", { mode: 0o755 });
  process.env.PATH = directory;
  try {
    return await operation();
  } finally {
    process.env.PATH = path;
  }
}

/** Asserts that the coordinates come back while Git refuses, so Git was not asked. */
async function reuses(root: string, expected: unknown, discovery?: GitDiscovery) {
  await whileGitRefuses(() =>
    expect(gitCoordinates(root, discovery === undefined ? {} : { discovery })).resolves.toEqual(
      expected,
    ),
  );
}

/** Asserts that Git is asked: while it refuses, which repository the root is in is unknown. */
async function asksGit(root: string, discovery?: GitDiscovery) {
  await whileGitRefuses(() =>
    expect(
      gitCoordinates(root, discovery === undefined ? {} : { discovery }),
    ).rejects.toMatchObject({ code: "coordination_git_unanswered" }),
  );
}

/** Moves a file's change time without changing its bytes, as a rewrite with the same text does. */
async function touch(path: string) {
  await writeFile(path, await readFile(path));
}

describe.skipIf(process.platform === "win32")("linked worktree Git coordinates", () => {
  it("reuses them while the worktree's inputs are unchanged, across commits", async () => {
    const { main, worktree, gitDirectory } = await linkedWorktree();
    const observed = await gitCoordinates(worktree);
    expect(observed).toEqual({
      topLevel: worktree,
      gitDirectory,
      commonDirectory: resolve(main, ".git"),
    });
    await reuses(worktree, observed);

    // A commit rewrites HEAD and adds objects; Git's answer stays the same.
    await git(worktree, "commit", "--quiet", "--allow-empty", "-m", "next");
    await reuses(worktree, observed);
  });

  it("asks Git again when any input it reads changes", async () => {
    const { main, worktree, gitDirectory } = await linkedWorktree();
    const observed = await gitCoordinates(worktree);
    const changes: [string, () => Promise<void>][] = [
      ["the .git file", () => touch(resolve(worktree, ".git"))],
      ["commondir", () => touch(resolve(gitDirectory, "commondir"))],
      [
        "the shared config",
        () => utimes(resolve(main, ".git/config"), new Date(), new Date("2001-01-01T00:00:00Z")),
      ],
      ["the worktree config", () => writeFile(resolve(gitDirectory, "config.worktree"), "")],
    ];
    for (const [input, change] of changes) {
      await reuses(worktree, observed);
      await change();
      await asksGit(worktree).catch((error: unknown) => {
        throw new Error(`a change to ${input} kept the coordinates`, { cause: error });
      });
      // The failed observation was not remembered; Git is asked and its answer reused again.
      await expect(gitCoordinates(worktree)).resolves.toEqual(observed);
    }
  });

  it("asks Git again once the worktree's HEAD is not one Git accepts", async () => {
    const { worktree, gitDirectory } = await linkedWorktree();
    const observed = await gitCoordinates(worktree);
    await writeFile(resolve(gitDirectory, "HEAD"), "not a reference\n");
    await asksGit(worktree);
    await expect(gitCoordinates(worktree)).rejects.toMatchObject({
      code: "coordination_git_unanswered",
    });
    await writeFile(resolve(gitDirectory, "HEAD"), "ref: refs/heads/main\n");
    await expect(gitCoordinates(worktree)).resolves.toEqual(observed);
  });

  it("never reuses a worktree whose .git file names another directory", async () => {
    const { main, worktree } = await linkedWorktree();
    const other = await linkedWorktree();
    await gitCoordinates(worktree);
    await writeFile(resolve(worktree, ".git"), `gitdir: ${other.gitDirectory}\n`);
    await asksGit(worktree);
    const moved = await gitCoordinates(worktree);
    expect(moved?.gitDirectory).toBe(other.gitDirectory);
    expect(moved?.commonDirectory).not.toBe(resolve(main, ".git"));
    await reuses(worktree, moved);
  });

  it("asks Git once for both discoveries when no variable tells them apart", async () => {
    const { worktree } = await linkedWorktree();
    const observed = await gitCoordinates(worktree, { discovery: "path" });
    await reuses(worktree, observed, "environment");
    const other = await linkedWorktree();
    const fromEnvironment = await gitCoordinates(other.worktree);
    await reuses(other.worktree, fromEnvironment, "path");
  });

  it("reuses path discovery while GIT_DIR is set, and environment discovery never", async () => {
    const { main, worktree, gitDirectory } = await linkedWorktree();
    process.env.GIT_DIR = resolve(main, ".git");
    try {
      // Git runs without GIT_DIR, so it answers for the worktree, not the repository it names.
      const fromPath = await gitCoordinates(worktree, { discovery: "path" });
      expect(fromPath?.gitDirectory).toBe(gitDirectory);
      await reuses(worktree, fromPath, "path");
      await asksGit(worktree, "environment");
      // Git, told by the environment, answers for the main repository instead.
      const fromEnvironment = await gitCoordinates(worktree, { discovery: "environment" });
      expect(fromEnvironment?.gitDirectory).toBe(resolve(main, ".git"));
      await asksGit(worktree, "environment");
      // Each discovery keeps its own answer, so the environment's never displaces the path's.
      await reuses(worktree, fromPath, "path");
    } finally {
      delete process.env.GIT_DIR;
    }
    process.env.GIT_CEILING_DIRECTORIES = "/";
    try {
      await asksGit(worktree, "path");
    } finally {
      delete process.env.GIT_CEILING_DIRECTORIES;
    }
  });

  // Git reads each of these alone as well, and each moves another part of its answer.
  it.each([
    {
      variable: "GIT_WORK_TREE",
      value: (other: string) => other,
      moved: (other: string) => ({ topLevel: other }),
    },
    {
      variable: "GIT_COMMON_DIR",
      value: (other: string) => resolve(other, ".git"),
      moved: (other: string) => ({ commonDirectory: resolve(other, ".git") }),
    },
  ])(
    "keeps the two discoveries apart when only $variable is set",
    async ({ variable, value, moved }) => {
      const { main, worktree, gitDirectory } = await linkedWorktree();
      const other = await linkedWorktree();
      const fromFiles = {
        topLevel: worktree,
        gitDirectory,
        commonDirectory: resolve(main, ".git"),
      };
      process.env[variable] = value(other.main);
      try {
        await expect(gitCoordinates(worktree, { discovery: "path" })).resolves.toEqual(fromFiles);
        await expect(gitCoordinates(worktree, { discovery: "environment" })).resolves.toEqual({
          ...fromFiles,
          ...moved(other.main),
        });
        await asksGit(worktree, "environment");
        await reuses(worktree, fromFiles, "path");
      } finally {
        delete process.env[variable];
      }
    },
  );

  it("remembers Git's answer only when it names the directories the inputs lead to", async () => {
    const { worktree } = await linkedWorktree();
    const other = await linkedWorktree();
    // A Git that answers for another repository than the worktree's files lead to.
    const shim = await temporaryDirectory();
    const answer = [worktree, other.gitDirectory, resolve(other.main, ".git")];
    await writeFile(
      resolve(shim, "git"),
      `#!/bin/sh\nprintf '%s\\n' ${answer.map((line) => `'${line}'`).join(" ")}\n`,
      { mode: 0o755 },
    );
    const path = process.env.PATH;
    process.env.PATH = shim;
    try {
      await expect(gitCoordinates(worktree)).resolves.toMatchObject({
        gitDirectory: other.gitDirectory,
      });
    } finally {
      process.env.PATH = path;
    }
    await asksGit(worktree);
  });
});
