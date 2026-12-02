import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, it } from "vitest";

import { mergeExactly } from "../ci-current-merge.mjs";

const script = resolve(import.meta.dirname, "../ci-current-merge.mjs");
const roots = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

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

async function commit(cwd, file, content, message) {
  await writeFile(join(cwd, file), content);
  git(cwd, "add", file);
  git(cwd, "commit", "--quiet", "-m", message);
  return git(cwd, "rev-parse", "HEAD");
}

/**
 * An origin with `main` and a pull request branch, and the merge GitHub made when `main` was
 * still at `old`, published as `refs/pull/1/merge`; `main` then moved on to `tip`.
 */
async function forge({ conflict = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), "lervo-current-merge-"));
  roots.push(root);
  const origin = join(root, "origin.git");
  const work = join(root, "work");
  git(root, "init", "--quiet", "--bare", "-b", "main", origin);
  git(root, "clone", "--quiet", origin, work);
  const old = await commit(work, "base.txt", "one\n", "base");
  git(work, "push", "--quiet", "origin", "HEAD:main");
  git(work, "checkout", "--quiet", "-b", "feature");
  const head = await commit(work, "feature.txt", "feature\n", "feature");
  git(work, "push", "--quiet", "origin", "feature");
  git(work, "checkout", "--quiet", "--detach", old);
  git(work, "merge", "--quiet", "--no-ff", "--no-edit", head);
  const stale = git(work, "rev-parse", "HEAD");
  git(work, "push", "--quiet", "origin", "HEAD:refs/pull/1/merge");
  git(work, "checkout", "--quiet", "main");
  const tip = await commit(
    work,
    conflict ? "feature.txt" : "fix.txt",
    conflict ? "other\n" : "fix\n",
    "main moves on",
  );
  git(work, "push", "--quiet", "origin", "main");
  return { root, origin, old, head, stale, tip };
}

/** A runner's checkout of GitHub's merge commit, full or shallow. */
function checkout({ root, origin, stale }, name, depth) {
  const dir = join(root, name);
  git(root, "init", "--quiet", dir);
  git(dir, "remote", "add", "origin", origin);
  git(
    dir,
    "fetch",
    "--quiet",
    "--no-tags",
    ...(depth ? [`--depth=${depth}`] : []),
    "origin",
    "+refs/heads/*:refs/remotes/origin/*",
    `+${stale}:refs/remotes/pull/1/merge`,
  );
  git(dir, "checkout", "--quiet", "--detach", "refs/remotes/pull/1/merge");
  return dir;
}

async function run(cwd, mode, env) {
  const outputFile = join(cwd, "..", `${mode}-${Math.random()}.out`);
  const result = spawnSync(process.execPath, [script, mode], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env, GITHUB_OUTPUT: outputFile },
  });
  const output = Object.fromEntries(
    (await readFile(outputFile, "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("=")),
  );
  return { status: result.status, stderr: result.stderr, output };
}

describe("the merge a pull request run verifies", () => {
  it("merges the head into the base as it is now when GitHub's merge commit predates it", async () => {
    const repo = await forge();
    const planDir = checkout(repo, "plan");
    const plan = await run(planDir, "plan", { HEAD_SHA: repo.head, BASE_REF: "main" });
    assert.equal(plan.status, 0, plan.stderr);
    assert.equal(plan.output.testedBase, repo.tip);
    assert.notEqual(plan.output.revision, repo.stale);
    // The base first and the head second, as GitHub orders a merge commit's parents.
    assert.deepEqual(git(planDir, "rev-list", "--parents", "-n", "1", "HEAD").split(" ").slice(1), [
      repo.tip,
      repo.head,
    ]);
    assert.match(plan.stderr, /predates main/u);

    // Every later job, even a shallow checkout, rebuilds exactly the plan's commit.
    const jobDir = checkout(repo, "job", 1);
    const job = await run(jobDir, "align", {
      HEAD_SHA: repo.head,
      TESTED_BASE: plan.output.testedBase,
      REVISION: plan.output.revision,
    });
    assert.equal(job.status, 0, job.stderr);
    assert.equal(git(jobDir, "rev-parse", "HEAD"), plan.output.revision);
  });

  it("keeps GitHub's merge commit when it is already on the base tip", async () => {
    const repo = await forge();
    const work = join(repo.root, "work");
    git(work, "checkout", "--quiet", "--detach", repo.tip);
    git(work, "merge", "--quiet", "--no-ff", "--no-edit", repo.head);
    const current = git(work, "rev-parse", "HEAD");
    git(work, "push", "--quiet", "--force", "origin", "HEAD:refs/pull/1/merge");
    const planDir = checkout({ ...repo, stale: current }, "plan");
    const plan = await run(planDir, "plan", { HEAD_SHA: repo.head, BASE_REF: "main" });
    assert.equal(plan.status, 0, plan.stderr);
    assert.equal(plan.output.revision, current);
    assert.equal(plan.output.testedBase, repo.tip);
    // A job already on that commit changes nothing.
    const job = await run(checkout({ ...repo, stale: current }, "job", 1), "align", {
      HEAD_SHA: repo.head,
      TESTED_BASE: repo.tip,
      REVISION: current,
    });
    assert.equal(job.status, 0, job.stderr);
  });

  it("fails visibly when the head no longer merges cleanly into the base", async () => {
    const repo = await forge({ conflict: true });
    const plan = await run(checkout(repo, "plan"), "plan", {
      HEAD_SHA: repo.head,
      BASE_REF: "main",
    });
    assert.notEqual(plan.status, 0);
    assert.match(plan.stderr, /ci_current_merge_conflict/u);
    assert.deepEqual(plan.output, {});
  });

  it("keeps a merge's own error when there is no merge to abort", () => {
    const base = "b".repeat(40);
    const head = "c".repeat(40);
    const calls = [];
    const run = (args) => {
      calls.push(args.includes("--abort") ? "abort" : args.includes("merge") ? "merge" : args[0]);
      if (args[0] === "show") return "1700000000";
      if (args.includes("--abort")) throw new Error("fatal: There is no merge to abort");
      if (args.includes("merge")) throw new Error(`merge: ${head} - not something we can merge`);
      return "";
    };
    assert.throws(
      () => mergeExactly(head, base, run),
      (error) =>
        /^ci_current_merge_failed: /u.test(error.message) &&
        error.message.includes("not something we can merge") &&
        !error.message.includes("no merge to abort"),
    );
    assert.deepEqual(calls, ["show", "checkout", "merge", "abort"]);
  });

  it("fails a job whose rebuild is not the plan's commit", async () => {
    const repo = await forge();
    const job = await run(checkout(repo, "job", 1), "align", {
      HEAD_SHA: repo.head,
      TESTED_BASE: repo.tip,
      REVISION: "0".repeat(40),
    });
    assert.notEqual(job.status, 0);
    assert.match(job.stderr, /ci_current_merge_mismatch/u);
  });
});
