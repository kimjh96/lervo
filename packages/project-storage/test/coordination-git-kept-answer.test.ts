import { execFile, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-git-kept-")));
  temporaryRoots.push(root);
  return root;
}

async function git(root: string, ...arguments_: string[]): Promise<void> {
  await execute("git", ["-C", root, ...arguments_]);
}

/** A repository with a linked worktree, which holds a coordination home unless told not to. */
async function repository({ coordinated = true } = {}) {
  const main = await temporaryDirectory();
  await git(main, "init", "--quiet");
  await git(main, "config", "user.email", "lervo-test@example.invalid");
  await git(main, "config", "user.name", "Lervo Test");
  await git(main, "commit", "--quiet", "--allow-empty", "-m", "fixture");
  const worktree = resolve(await temporaryDirectory(), "worktree");
  await git(main, "worktree", "add", "--quiet", "--detach", worktree, "HEAD");
  if (coordinated) await mkdir(resolve(main, ".git/lervo-coordination-v1"), { mode: 0o700 });
  const commonDirectory = resolve(main, ".git");
  return {
    main,
    worktree,
    linked: {
      topLevel: worktree,
      gitDirectory: resolve(main, ".git/worktrees/worktree"),
      commonDirectory,
    },
    plain: { topLevel: main, gitDirectory: commonDirectory, commonDirectory },
  };
}

const keptFile = (gitDirectory: string) => resolve(gitDirectory, "lervo-git-answer.json");

/** The coordinates as a process that asked nothing yet reads them. */
async function inNewProcess(root: string) {
  vi.resetModules();
  const { gitCoordinates } = await import("../src/coordination-git-coordinates.js");
  return gitCoordinates(root);
}

/** `inNewProcess` with a Git that refuses, which nothing but a kept answer gets past. */
async function withoutGit(root: string) {
  const path = process.env.PATH;
  const directory = await temporaryDirectory();
  await writeFile(resolve(directory, "git"), "#!/bin/sh\nexit 128\n", { mode: 0o755 });
  process.env.PATH = directory;
  try {
    return await inNewProcess(root);
  } finally {
    process.env.PATH = path;
  }
}

const asksGit = (root: string) =>
  expect(withoutGit(root)).rejects.toMatchObject({ code: "coordination_git_unanswered" });

describe.skipIf(process.platform === "win32")("Git's answer kept for the next process", () => {
  it("answers a new process for a worktree and its main checkout without Git", async () => {
    const { main, worktree, linked, plain } = await repository();
    await asksGit(worktree);
    await expect(inNewProcess(worktree)).resolves.toEqual(linked);
    await expect(inNewProcess(main)).resolves.toEqual(plain);
    await expect(withoutGit(worktree)).resolves.toEqual(linked);
    await expect(withoutGit(main)).resolves.toEqual(plain);
    // A commit changes nothing Git's answer depends on.
    await git(worktree, "commit", "--quiet", "--allow-empty", "-m", "next");
    await expect(withoutGit(worktree)).resolves.toEqual(linked);
    expect((await lstat(keptFile(linked.gitDirectory))).mode & 0o777).toBe(0o600);
  });

  it("asks Git again once the shared configuration changes, and keeps no other work tree", async () => {
    const { main, worktree, linked, plain } = await repository();
    await inNewProcess(worktree);
    await inNewProcess(main);
    const elsewhere = await temporaryDirectory();
    await git(main, "config", "core.worktree", elsewhere);
    await asksGit(worktree);
    await asksGit(main);
    await expect(inNewProcess(main)).resolves.toEqual({ ...plain, topLevel: elsewhere });
    await asksGit(main);
    await inNewProcess(worktree);
    await expect(withoutGit(worktree)).resolves.toMatchObject({
      gitDirectory: linked.gitDirectory,
    });
  });

  it("asks Git when the kept file is not this checkout's answer as Lervo wrote it", async () => {
    const { worktree, linked } = await repository();
    const file = keptFile(linked.gitDirectory);
    await inNewProcess(worktree);
    const kept = await readFile(file, "utf8");
    const value = JSON.parse(kept) as Record<string, unknown>;
    for (const changed of [
      "",
      "null",
      kept.slice(0, -4),
      JSON.stringify({ ...value, schemaVersion: 2 }),
      JSON.stringify({ ...value, inputs: "other" }),
      kept + " ".repeat(5_000),
    ]) {
      await writeFile(file, changed);
      await asksGit(worktree);
    }
    const target = resolve(await temporaryDirectory(), "answer.json");
    await writeFile(target, kept);
    await rm(file);
    await symlink(target, file);
    await asksGit(worktree);
    // Git's next answer replaces the link itself, not what it leads to.
    await expect(inNewProcess(worktree)).resolves.toEqual(linked);
    expect((await lstat(file)).isFile()).toBe(true);
    await expect(readFile(file, "utf8")).resolves.toBe(kept);
  });

  it("asks Git again once the file a linked configuration leads to changes", async () => {
    const { main, worktree, linked, plain } = await repository();
    const config = resolve(main, ".git/config");
    const target = resolve(await temporaryDirectory(), "config");
    const text = await readFile(config, "utf8");
    await writeFile(target, text);
    await rm(config);
    await symlink(target, config);
    await inNewProcess(main);
    await inNewProcess(worktree);
    await expect(withoutGit(main)).resolves.toEqual(plain);
    await expect(withoutGit(worktree)).resolves.toEqual(linked);

    const elsewhere = await temporaryDirectory();
    await writeFile(target, `${text}[core]\n\tworktree = ${elsewhere}\n`);
    await asksGit(worktree);
    await expect(inNewProcess(main)).resolves.toEqual({ ...plain, topLevel: elsewhere });
    await writeFile(target, `${text}[core]\n\tbare = true\n`);
    await expect(inNewProcess(main)).rejects.toMatchObject({ code: "coordination_git_unanswered" });
  });

  it("removes what a process that ended while it wrote an answer left, and nothing else", async () => {
    const { worktree, linked } = await repository();
    const ended = spawnSync(process.execPath, ["-e", ""]).pid;
    const staged = (pid: number) =>
      resolve(linked.gitDirectory, `.lervo-git-answer.json.${pid}.${randomUUID()}.tmp`);
    const [left, writing] = [staged(ended), staged(process.pid)];
    await writeFile(left, "");
    await writeFile(writing, "");
    await inNewProcess(worktree);
    await expect(lstat(left)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await lstat(writing)).isFile()).toBe(true);
    await expect(withoutGit(worktree)).resolves.toEqual(linked);
  });

  it("keeps nothing in a repository without a coordination home", async () => {
    const { main, worktree, linked, plain } = await repository({ coordinated: false });
    await expect(inNewProcess(worktree)).resolves.toEqual(linked);
    await expect(inNewProcess(main)).resolves.toEqual(plain);
    await expect(lstat(keptFile(linked.gitDirectory))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(lstat(keptFile(plain.gitDirectory))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps no answer that names another repository than the checkout's files", async () => {
    const { worktree, linked } = await repository();
    const other = await repository();
    const shim = await temporaryDirectory();
    const lines = [worktree, other.linked.gitDirectory, other.linked.commonDirectory];
    await writeFile(
      resolve(shim, "git"),
      `#!/bin/sh\nprintf '%s\\n' ${lines.map((line) => `'${line}'`).join(" ")}\n`,
      { mode: 0o755 },
    );
    const path = process.env.PATH;
    process.env.PATH = shim;
    try {
      await inNewProcess(worktree);
    } finally {
      process.env.PATH = path;
    }
    await expect(lstat(keptFile(linked.gitDirectory))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("answers from Git where the answer cannot be written", async () => {
    const { worktree, linked } = await repository();
    await chmod(linked.gitDirectory, 0o500);
    try {
      await expect(inNewProcess(worktree)).resolves.toEqual(linked);
    } finally {
      await chmod(linked.gitDirectory, 0o700);
    }
    await asksGit(worktree);
  });

  it("reads the kept file once in a process", async () => {
    const { worktree, linked } = await repository();
    await inNewProcess(worktree);
    vi.resetModules();
    const { gitCoordinates } = await import("../src/coordination-git-coordinates.js");
    await gitCoordinates(worktree);
    await rm(keptFile(linked.gitDirectory));
    await expect(gitCoordinates(worktree)).resolves.toEqual(linked);
    await expect(lstat(keptFile(linked.gitDirectory))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("goes with the worktree when Git removes it", async () => {
    const { main, worktree, linked } = await repository();
    await inNewProcess(worktree);
    await git(main, "worktree", "remove", worktree);
    await expect(lstat(linked.gitDirectory)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
