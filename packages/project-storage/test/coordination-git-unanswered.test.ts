import { execFile } from "node:child_process";
import {
  appendFile,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { relative, resolve } from "node:path";
import { promisify } from "node:util";

import { applyInitPlan, createInitPlan } from "@lervo/project";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  gitCoordinates,
  inspectRepositoryCoordinationHome,
  resolveRepositoryCoordinationHome,
  withGitAnswersWithin,
} from "../src/index.js";

const execute = promisify(execFile);
/** Time enough for a Git that answers on a busy machine, and short for one that never does. */
const LIMIT_MS = 2_000;
const homeWithin = (root: string) =>
  withGitAnswersWithin(LIMIT_MS, () => resolveRepositoryCoordinationHome(root));
const UNANSWERED = { code: "coordination_git_unanswered" };
const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function temporaryDirectory(): Promise<string> {
  const root = await realpath(await mkdtemp(resolve(tmpdir(), "lervo-git-unanswered-")));
  roots.push(root);
  return root;
}

async function git(root: string, ...arguments_: string[]): Promise<void> {
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
  );
  await execute(
    "git",
    ["-C", root, "-c", "user.name=t", "-c", "user.email=t@e.invalid"].concat(arguments_),
    {
      env: environment,
    },
  );
}

async function project(repository: boolean): Promise<string> {
  const root = await temporaryDirectory();
  if (repository) await git(root, "init", "-q", "-b", "main");
  await writeFile(resolve(root, "README.md"), "# Project\n");
  await applyInitPlan(await createInitPlan({ root }));
  return root;
}

/** Puts `script` in Git's place on PATH, or nothing at all, so that Git cannot start. */
async function gitThat(script: string | null): Promise<void> {
  const directory = await temporaryDirectory();
  if (script !== null) {
    await writeFile(resolve(directory, "git"), `#!/bin/sh\n${script}\n`);
    await chmod(resolve(directory, "git"), 0o755);
  }
  vi.stubEnv("PATH", directory);
}

/** Where a checkout outside Git keeps its home, below its root. */
async function standalonePlace(): Promise<string> {
  const root = await project(false);
  const home = await resolveRepositoryCoordinationHome(root);
  expect(home.storageKind).toBe("standalone_checkout");
  return relative(root, home.root);
}

// pli_f7f23ff3: an unanswered Git read as "outside Git", which opened a second, empty home.
describe.skipIf(process.platform === "win32")("a Git that gives no answer", () => {
  it.each([
    ["could not start", null],
    ["ended before it answered", "kill -9 $$"],
    ["could not open the repository's files", "exit 128"],
  ])("that %s makes no second coordination home", async (_, script) => {
    const root = await project(true);
    const place = await standalonePlace();
    await gitThat(script);
    await expect(resolveRepositoryCoordinationHome(root)).rejects.toMatchObject(UNANSWERED);
    await expect(inspectRepositoryCoordinationHome(root)).rejects.toMatchObject(UNANSWERED);
    await expect(lstat(resolve(root, place))).rejects.toMatchObject({ code: "ENOENT" });
    vi.unstubAllEnvs();
    const home = await resolveRepositoryCoordinationHome(root);
    expect(home.storageKind).toBe("git_common_directory");
  });

  it("that ran out of time says so, also below the repository's top", async () => {
    const root = await project(true);
    const inside = resolve(root, "docs/inside");
    await mkdir(inside, { recursive: true });
    await gitThat("sleep 5");
    for (const place of [root, inside])
      await expect(
        gitCoordinates(place, { discovery: "path", timeoutMs: 50 }),
      ).rejects.toMatchObject(UNANSWERED);
  });

  it("says that the files could not be read either, with both causes", async () => {
    const root = await project(true);
    await chmod(resolve(root, ".git"), 0o000);
    try {
      await gitThat(null);
      const failure: unknown = await gitCoordinates(root).catch((error: unknown) => error);
      expect(failure).toMatchObject(UNANSWERED);
      expect((failure as Error).message).toContain("could not be read");
      const { errors } = (failure as Error).cause as AggregateError;
      expect(errors.map((error: NodeJS.ErrnoException) => error.code)).toEqual([
        "ENOENT",
        "EACCES",
      ]);
    } finally {
      await chmod(resolve(root, ".git"), 0o700);
    }
  });

  it("is not needed where the files show no repository", async () => {
    const root = await project(false);
    // Neither an empty .git directory nor a worktree whose Git directory was removed is one.
    for (const prepare of [
      async () => {},
      () => mkdir(resolve(root, ".git")),
      async () => {
        await rm(resolve(root, ".git"), { recursive: true });
        await writeFile(resolve(root, ".git"), `gitdir: ${root}/gone/worktrees/one\n`);
      },
    ]) {
      await prepare();
      await gitThat(null);
      expect((await resolveRepositoryCoordinationHome(root)).storageKind).toBe(
        "standalone_checkout",
      );
      vi.unstubAllEnvs();
      expect(await gitCoordinates(root, { discovery: "path" })).toBeNull();
    }
  });

  it("is unknown where a variable names the repository", async () => {
    const root = await project(false);
    vi.stubEnv("GIT_DIR", resolve(await project(true), ".git"));
    vi.stubEnv("PATH", await temporaryDirectory());
    await expect(gitCoordinates(root)).rejects.toMatchObject(UNANSWERED);
  });
});

/** The Git of this machine, which a stand-in runs after a wait of its own. */
async function machineGit(): Promise<string> {
  const { stdout } = await execute("/bin/sh", ["-c", "command -v git"]);
  return stdout.trim();
}

// pli_be9fb62d: every command refused where Git took longer than a hook may wait for it.
describe.skipIf(process.platform === "win32")("a Git that is slow", () => {
  it("is waited for by a command, also right after a hook gave up on it", async () => {
    const root = await project(true);
    await gitThat(`/bin/sleep 3\nexec ${await machineGit()} "$@"`);
    await expect(
      withGitAnswersWithin(500, () => resolveRepositoryCoordinationHome(root)),
    ).rejects.toMatchObject(UNANSWERED);
    expect((await resolveRepositoryCoordinationHome(root)).storageKind).toBe(
      "git_common_directory",
    );
  });

  it("is not stopped while it sets core.bare back, which would leave its lock file", async () => {
    const root = await project(true);
    await git(root, "add", "-A");
    await git(root, "config", "core.bare", "true");
    const lock = resolve(root, ".git/config.lock");
    // Holds the lock past the limit, as a Git that waits for a busy disk does.
    await gitThat(
      `case "$*" in *"core.bare false") : > ${lock}; /bin/sleep 4; /bin/rm ${lock};; esac\nexec ${await machineGit()} "$@"`,
    );
    const coordinates = await gitCoordinates(root, { discovery: "path", timeoutMs: 3_000 });
    expect(coordinates?.topLevel).toBe(root);
    await expect(lstat(lock)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

/** A committed project's linked worktree, what Git says of it, and its unread configuration. */
async function linkedWorktree() {
  const main = await project(true);
  await git(main, "add", "-f", ".lervo/project.yaml");
  await git(main, "commit", "-q", "-m", "base");
  const worktree = resolve(await temporaryDirectory(), "worktree");
  await git(main, "worktree", "add", "-q", "--detach", worktree);
  const answered = await gitCoordinates(worktree, { discovery: "path" });
  // Remembered coordinates would answer without Git; a changed configuration forgets them.
  await appendFile(resolve(main, ".git/config"), "\n");
  return { main, worktree, answered, gitDirectory: resolve(main, ".git/worktrees/worktree") };
}

// pli_642b0e75: a linked worktree read as "outside Git" opened an event store of its own.
describe.skipIf(process.platform === "win32")("a linked worktree of a Git that is silent", () => {
  it.each([
    ["could not start", null],
    ["was stopped", "kill -9 $$"],
    ["ran out of time", "exec /bin/sleep 60"],
  ])("is where its files say when Git %s, until Git answers", async (_, script) => {
    const { worktree, answered } = await linkedWorktree();
    let clock = 0;
    const ask = () =>
      gitCoordinates(worktree, { discovery: "path", timeoutMs: LIMIT_MS, now: () => clock });
    await gitThat(script);
    expect(await ask()).toEqual(answered);
    // Not remembered: a Git that answers again, and refuses, is heard.
    await gitThat("exit 128");
    clock = 5_000;
    await expect(ask()).rejects.toMatchObject(UNANSWERED);
  });

  // pli_85311f68: a hook in a linked worktree waited 167 s for a Git that hung at each of 17 calls.
  it("is waited for once in a repository, and not without end", async () => {
    const { main, worktree } = await linkedWorktree();
    const calls = resolve(await temporaryDirectory(), "calls");
    await gitThat(`echo "$*" >> ${calls}\nexec /bin/sleep 60`);
    for (let call = 0; call < 2; call += 1)
      expect((await homeWithin(worktree)).root).toBe(resolve(main, ".git/lervo-coordination-v1"));
    // Its files do not settle a main checkout, so where its home is stays unknown.
    const failure = homeWithin(main);
    await expect(failure).rejects.toMatchObject(UNANSWERED);
    await expect(failure).rejects.toThrow(resolve(main, ".git"));
    expect((await readFile(calls, "utf8")).trim().split("\n")).toHaveLength(1);
  });

  it("is not asked about core.bare, which only a Git that answered can settle", async () => {
    const root = await project(true);
    const calls = resolve(await temporaryDirectory(), "calls");
    await git(root, "add", "-A");
    await gitThat(`echo "$*" >> ${calls}\nexec /bin/sleep 60`);
    await expect(
      gitCoordinates(root, { discovery: "path", timeoutMs: LIMIT_MS }),
    ).rejects.toMatchObject(UNANSWERED);
    expect((await readFile(calls, "utf8")).trim().split("\n")).toHaveLength(1);
  });

  it("is unknown when Git refused, and the failure names the file that shows a repository", async () => {
    const { worktree } = await linkedWorktree();
    await gitThat("exit 128");
    const failure = gitCoordinates(worktree, { discovery: "path" });
    await expect(failure).rejects.toMatchObject(UNANSWERED);
    await expect(failure).rejects.toThrow(resolve(worktree, ".git"));
  });

  it("is unknown when the worktree keeps a configuration only Git reads", async () => {
    const { worktree, gitDirectory } = await linkedWorktree();
    await writeFile(resolve(gitDirectory, "config.worktree"), "");
    await gitThat(null);
    await expect(gitCoordinates(worktree, { discovery: "path" })).rejects.toMatchObject(UNANSWERED);
  });
});
