// The pre-push check's refusals, run as Git runs it against a scratch repository. Each one ends
// before any command runs, so the scratch repository needs no installed dependencies.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, it } from "vitest";

const script = resolve(import.meta.dirname, "../pre-push-check.mjs");
const roots = [];
afterEach(async () => Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true }))));

const identity = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
};
const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...identity },
  }).trim();

/** A clone of a remote with one commit on `main`, on a branch with one more commit. */
async function scratch({ installed }) {
  const root = await mkdtemp(join(tmpdir(), "pre-push-check-"));
  roots.push(root);
  const remote = join(root, "remote.git");
  const clone = join(root, "clone");
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", remote);
  git(root, "init", "--quiet", "--initial-branch=main", clone);
  git(clone, "remote", "add", "origin", remote);
  await writeFile(join(clone, ".gitignore"), "node_modules/\n");
  git(clone, "add", ".gitignore");
  git(clone, "commit", "--quiet", "-m", "chore: seed");
  git(clone, "push", "--quiet", "origin", "main");
  git(clone, "switch", "--quiet", "-c", "work");
  await writeFile(join(clone, "a.txt"), "a\n");
  git(clone, "add", "a.txt");
  git(clone, "commit", "--quiet", "-m", "feat: add a");
  if (installed) {
    await mkdir(join(clone, "node_modules/.bin"), { recursive: true });
    await writeFile(join(clone, "node_modules/.bin/eslint"), "");
  }
  return { clone, head: git(clone, "rev-parse", "HEAD"), seed: git(clone, "rev-parse", "main") };
}

function prePush(cwd, lines) {
  const result = spawnSync(process.execPath, [script, "origin", "origin"], {
    cwd,
    input: lines.map((line) => `${line}\n`).join(""),
    encoding: "utf8",
  });
  return { status: result.status, stderr: result.stderr };
}

async function ledger(cwd) {
  const path = resolve(cwd, git(cwd, "rev-parse", "--git-path", "lervo/pre-push-checks.jsonl"));
  return (await readFile(path, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

const ZERO = "0".repeat(40);

describe("the pre-push check run by hand", () => {
  it("finishes without arguments even when standard input is an open pipe that never closes", async () => {
    // Agent tools start commands with such a pipe; reading it would wait forever (pli_0548f645).
    const { clone } = await scratch({ installed: false });
    const child = spawn(process.execPath, [script], {
      cwd: clone,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => (stderr += chunk));
    const status = await new Promise((settle, fail) => {
      const timer = setTimeout(() => {
        child.kill();
        fail(new Error("the check waited on standard input"));
      }, 20_000);
      child.on("close", (code) => {
        clearTimeout(timer);
        settle(code);
      });
    });
    // Without installed dependencies it refuses, which proves it ran to the end.
    assert.equal(status, 1, stderr);
    assert.match(stderr, /Dependencies are not installed/u);
    child.stdin.destroy();
  });
});

describe("the pre-push check as Git runs it", () => {
  it("lets a tag push through and says it carries nothing to check", async () => {
    const { clone, head } = await scratch({ installed: false });
    const result = prePush(clone, [`refs/tags/v1 ${head} refs/tags/v1 ${ZERO}`]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /refs\/tags\/v1 is not a branch/u);
  });

  it("refuses a branch push when dependencies are not installed, and records why", async () => {
    const { clone, head } = await scratch({ installed: false });
    const result = prePush(clone, [`refs/heads/work ${head} refs/heads/work ${ZERO}`]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /run `pnpm install`/u);
    const [entry] = await ledger(clone);
    assert.equal(entry.outcome, "refused");
    assert.equal(entry.code, "dependencies_missing");
  });

  it("refuses when the worktree differs from the pushed commit", async () => {
    const { clone, head } = await scratch({ installed: true });
    await writeFile(join(clone, "a.txt"), "changed\n");
    await writeFile(join(clone, "loose.txt"), "x\n");
    const result = prePush(clone, [`refs/heads/work ${head} refs/heads/work ${ZERO}`]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /worktree differs from the pushed commit/u);
    assert.match(result.stderr, / M a\.txt/u);
    assert.match(result.stderr, /\?\? loose\.txt/u);
    const [entry] = await ledger(clone);
    assert.deepEqual([entry.code, entry.count, entry.baseFetched], ["worktree_differs", 2, true]);
    assert.doesNotMatch(JSON.stringify(entry), /loose\.txt/u);
  });

  it("refuses a pushed branch that is not the checked-out commit", async () => {
    const { clone, seed } = await scratch({ installed: true });
    git(clone, "branch", "other", seed);
    const result = prePush(clone, [`refs/heads/other ${seed} refs/heads/other ${ZERO}`]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /refs\/heads\/other is not the checked-out commit/u);
  });
});
