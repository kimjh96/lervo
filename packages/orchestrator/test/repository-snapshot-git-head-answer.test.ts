import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import { createCachedRepositorySnapshotCapture } from "../src/repository-snapshot-cache.js";
import { repositorySnapshotGitHead } from "../src/repository-snapshot-git.js";

// What the HEAD read says when Git itself must answer, with real child processes.
const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function directory(): Promise<string> {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-head-answer-"));
  roots.push(root);
  return root;
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd })
    .toString()
    .trim();

/** A repository with one commit whose HEAD only Git may read, as with a reftable store. */
async function repositoryGitMustRead(): Promise<{ root: string; head: string }> {
  const root = await directory();
  git(root, "init", "--quiet", "-b", "main");
  await writeFile(resolve(root, "a.txt"), "a\n");
  git(root, "add", "a.txt");
  git(root, "commit", "--quiet", "--no-gpg-sign", "-m", "a");
  const head = git(root, "rev-parse", "HEAD");
  await mkdir(resolve(root, ".git", "reftable"));
  await writeFile(resolve(root, ".git", "reftable", "tables.list"), "");
  return { root, head };
}

/** Puts a `git` first on PATH that runs `script`, then the real Git; returns the file it may mark. */
async function gitFirstRuns(script: string): Promise<string> {
  const real = execFileSync("/bin/sh", ["-c", "command -v git"]).toString().trim();
  const bin = await directory();
  const marked = resolve(bin, "marked");
  await writeFile(resolve(bin, "git"), `#!/bin/sh\n${script}\nexec "${real}" "$@"\n`);
  await chmod(resolve(bin, "git"), 0o755);
  vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH ?? ""}`);
  vi.stubEnv("MARKED", marked);
  return marked;
}

const onHead = (script: string) => `case "$*" in *"--verify HEAD") ${script};; esac`;
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

it("reads no commit from an unborn branch and from a plain directory", async () => {
  const unborn = await directory();
  git(unborn, "init", "--quiet", "-b", "main");
  expect(await repositorySnapshotGitHead(unborn)).toBeUndefined();
  expect(await repositorySnapshotGitHead(await directory())).toBeUndefined();
});

it("keeps the HEAD Git gave while this process was blocked past the limit", async () => {
  const { root, head } = await repositoryGitMustRead();
  const marked = await gitFirstRuns(
    onHead(`: > "$MARKED.started"; sleep 0.2; echo ${head}; : > "$MARKED"; exit 0`),
  );
  const limitAt = performance.now() + 3_000;
  const answer = repositorySnapshotGitHead(root, limitAt);
  await vi.waitFor(() => expect(existsSync(`${marked}.started`)).toBe(true), {
    timeout: 2_500,
    interval: 5,
  });
  // Git answers and ends inside this block, which passes the limit. Blocking after an immediate
  // makes the loop run the due limit before it reads Git's output, the order that lost answers.
  await new Promise((settle) => setImmediate(settle));
  while (performance.now() < limitAt + 200) sleep(10);
  expect(existsSync(marked)).toBe(true);
  expect(await answer).toBe(head);
});

it("says a stopped HEAD read ran out of time, never that there is no commit", async () => {
  const { root } = await repositoryGitMustRead();
  await gitFirstRuns(onHead("exec sleep 30"));
  await expect(repositorySnapshotGitHead(root, performance.now() + 200)).rejects.toMatchObject({
    code: "repository_snapshot_deadline_exceeded",
    message: expect.stringContaining("git rev-parse --verify HEAD was stopped"),
  });
});

it("rejects a HEAD read that was ended by a signal or answered no commit", async () => {
  const { root } = await repositoryGitMustRead();
  await gitFirstRuns(onHead("kill -KILL $$"));
  await expect(repositorySnapshotGitHead(root)).rejects.toMatchObject({
    code: "repository_snapshot_failed",
    message: "git rev-parse --verify HEAD gave no answer (SIGKILL).",
  });
  vi.unstubAllEnvs();
  await gitFirstRuns(onHead("exit 0"));
  await expect(repositorySnapshotGitHead(root)).rejects.toMatchObject({
    code: "repository_snapshot_failed",
    message: "git rev-parse --verify HEAD exited with 0 but named no commit (0 bytes).",
  });
});

it("fails the capture without a HEAD, after Git's listing ended", async () => {
  const { root, head } = await repositoryGitMustRead();
  const capture = createCachedRepositorySnapshotCapture();
  const first = await capture(root);
  expect(first.commits).toEqual({ "a.txt": head });
  const marked = await gitFirstRuns(
    `${onHead("kill -KILL $$")}\ncase "$*" in *ls-files*) sleep 1; : > "$MARKED";; esac`,
  );
  // With earlier ignored paths, the capture does not wait for the listing before HEAD.
  await expect(capture(root)).rejects.toMatchObject({ code: "repository_snapshot_failed" });
  expect(existsSync(marked)).toBe(true);
});
