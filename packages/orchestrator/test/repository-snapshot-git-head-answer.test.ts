import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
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

/** A repository with one commit on `main`, in Git's `files` or `reftable` ref store. */
async function committed(refFormat: "files" | "reftable" = "files", root?: string) {
  const at = root ?? (await directory());
  git(at, "init", "--quiet", "-b", "main", `--ref-format=${refFormat}`);
  git(at, "commit", "--quiet", "--no-gpg-sign", "--allow-empty", "-m", "a");
  return at;
}

/** Every way a HEAD file is damaged: text Git cannot parse, a file nobody can read, or none. */
const HEAD_DAMAGE: Record<string, (head: string) => Promise<void>> = {
  "is not a ref": (head) => writeFile(head, "garbage\n"),
  "is empty": (head) => writeFile(head, ""),
  "names a ref outside refs": (head) => writeFile(head, "ref: ../outside\n"),
  "has a commit and more text": (head) => writeFile(head, `${"a".repeat(40)}zz\n`),
  "cannot be opened": (head) => chmod(head, 0),
  "is a directory": async (head) => {
    await rm(head);
    await mkdir(head);
  },
  "is gone": (head) => rm(head),
};

it.each(Object.keys(HEAD_DAMAGE))(
  "rejects a repository whose HEAD %s, also inside another repository",
  async (damage) => {
    const alone = await committed();
    // Git would walk up from this one and answer with the outer repository's commit.
    const nested = resolve(await committed(), "nested");
    await mkdir(nested);
    await committed("files", nested);
    for (const root of [alone, nested]) {
      await HEAD_DAMAGE[damage]!(resolve(root, ".git", "HEAD"));
      await expect(repositorySnapshotGitHead(root)).rejects.toMatchObject({
        code: "repository_snapshot_failed",
        message: expect.stringMatching(/^Git (?:reads no repository|could not read HEAD)/u),
      });
    }
  },
);

it("rejects a damaged repository reached through a symbolic link", async () => {
  const outer = await committed();
  const nested = resolve(outer, "nested");
  await mkdir(nested);
  await committed("files", nested);
  await rm(resolve(nested, ".git", "HEAD"));
  const link = resolve(await directory(), "link");
  await symlink(nested, link);
  await expect(repositorySnapshotGitHead(link)).rejects.toMatchObject({
    message: "Git reads no repository at a root that has a .git entry.",
  });
});

it("reads the outer repository's commit from a directory without its own .git", async () => {
  const root = await committed();
  await mkdir(resolve(root, "sub"));
  expect(await repositorySnapshotGitHead(resolve(root, "sub"))).toBe(
    git(root, "rev-parse", "HEAD"),
  );
});

it("reads every HEAD spelling Git reads", async () => {
  const root = await committed();
  const head = resolve(root, ".git", "HEAD");
  const commit = git(root, "rev-parse", "HEAD");
  for (const text of [commit.toUpperCase(), "ref:refs/heads/main", "ref:\trefs/heads/main"]) {
    await writeFile(head, `${text}\n`);
    expect(await repositorySnapshotGitHead(root)).toBe(commit);
  }
});

it("rejects an unreadable branch ref instead of answering its older packed commit", async () => {
  const root = await committed();
  git(root, "pack-refs", "--all");
  git(root, "commit", "--quiet", "--no-gpg-sign", "--allow-empty", "-m", "b");
  await chmod(resolve(root, ".git", "refs", "heads", "main"), 0);
  await expect(repositorySnapshotGitHead(root)).rejects.toMatchObject({
    message: "Git could not read HEAD or the ref it names.",
  });
});

it.each(["garbage\n", ""])("rejects a branch ref Git cannot read (%j)", async (content) => {
  const root = await committed();
  await writeFile(resolve(root, ".git", "refs", "heads", "main"), content);
  await expect(repositorySnapshotGitHead(root)).rejects.toMatchObject({
    message: "Git could not read HEAD or the ref it names.",
  });
});

it("rejects a damaged reftable store and reads no commit from an unborn one", async () => {
  const unborn = await directory();
  git(unborn, "init", "--quiet", "-b", "main", "--ref-format=reftable");
  expect(await repositorySnapshotGitHead(unborn)).toBeUndefined();
  const root = await committed("reftable");
  expect(await repositorySnapshotGitHead(root)).toBe(git(root, "rev-parse", "HEAD"));
  const tables = resolve(root, ".git", "reftable");
  for (const name of await readdir(tables))
    if (name.endsWith(".ref")) {
      await chmod(resolve(tables, name), 0o644);
      await writeFile(resolve(tables, name), "x");
    }
  await expect(repositorySnapshotGitHead(root)).rejects.toMatchObject({
    message: "Git could not read HEAD or the ref it names.",
  });
});

it("reads a plain directory as one without a commit when the shell's language is not English", async () => {
  // A translated Git writes this sentence in the shell's language unless LC_ALL is C.
  await gitFirstRuns('[ "$LC_ALL" = C ] || { echo "fatal: translated" >&2; exit 128; }');
  vi.stubEnv("LC_ALL", "ko_KR.UTF-8");
  expect(await repositorySnapshotGitHead(await directory())).toBeUndefined();
});

it("rejects when Git is stopped while it tells an unborn branch from a damaged one", async () => {
  const unborn = await directory();
  git(unborn, "init", "--quiet", "-b", "main");
  await gitFirstRuns('case "$*" in *symbolic-ref*) kill -KILL $$;; esac');
  await expect(repositorySnapshotGitHead(unborn)).rejects.toMatchObject({
    message: "git symbolic-ref --quiet HEAD gave no answer (SIGKILL).",
  });
});

it("cannot tell a branch whose ref file was lost from an unborn one", async () => {
  const root = await committed();
  await rm(resolve(root, ".git", "refs", "heads", "main"));
  expect(await repositorySnapshotGitHead(root)).toBeUndefined();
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
