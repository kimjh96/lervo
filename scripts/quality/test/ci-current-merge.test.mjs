import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, it } from "vitest";

import { mergeExactly } from "../ci-current-merge.mjs";

const script = resolve(import.meta.dirname, "../ci-current-merge.mjs");
const roots = [];
const servers = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/**
 * A local GitHub API that answers the pull request read with `baseRef`, or with `status` when
 * given. `paths` records what the plan asked for.
 */
async function pullRequestApi({ baseRef = "main", status = 200 } = {}) {
  const paths = [];
  const server = createServer((request, response) => {
    paths.push(request.url);
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(status === 200 ? { number: 1, base: { ref: baseRef } } : {}));
  });
  servers.push(server);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const env = {
    GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
    GITHUB_REPOSITORY: "kimjh96/lervo",
    PULL_REQUEST: "1",
    GH_TOKEN: "test-token",
  };
  return { env, paths };
}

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

/** Runs the script as the workflow does; asynchronously, so a local API in this process answers. */
async function run(cwd, mode, env) {
  const outputFile = join(cwd, "..", `${mode}-${Math.random()}.out`);
  const { GITHUB_BASE_REF: _inherited, ...inherited } = process.env;
  const child = spawn(process.execPath, [script, mode], {
    cwd,
    env: { ...inherited, ...env, GITHUB_OUTPUT: outputFile },
  });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  child.stdout.resume();
  const status = await new Promise((done) => child.on("close", done));
  const result = { status, stderr };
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
    const api = await pullRequestApi();
    const plan = await run(planDir, "plan", { HEAD_SHA: repo.head, ...api.env });
    assert.equal(plan.status, 0, plan.stderr);
    assert.deepEqual(api.paths, ["/repos/kimjh96/lervo/pulls/1"]);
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
    const api = await pullRequestApi();
    const plan = await run(planDir, "plan", { HEAD_SHA: repo.head, ...api.env });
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
    const api = await pullRequestApi();
    const plan = await run(checkout(repo, "plan"), "plan", { HEAD_SHA: repo.head, ...api.env });
    assert.notEqual(plan.status, 0);
    assert.match(plan.stderr, /ci_current_merge_conflict/u);
    assert.deepEqual(plan.output, {});
  });

  it("tests the base the pull request has now, not the deleted branch its event recorded", async () => {
    // Run 50160102641, rerun after GitHub moved #1765 from its merged parent's branch to `main`,
    // fetched the event's base and failed: that branch was gone (pli_57ba1bc5).
    const repo = await forge();
    const api = await pullRequestApi({ baseRef: "main" });
    const plan = await run(checkout(repo, "plan"), "plan", {
      HEAD_SHA: repo.head,
      GITHUB_BASE_REF: "juno/work-ledger-upgrade-fold",
      ...api.env,
    });
    assert.equal(plan.status, 0, plan.stderr);
    assert.equal(plan.output.testedBase, repo.tip);
    assert.match(
      plan.stderr,
      /The event recorded base juno\/work-ledger-upgrade-fold; the pull request's base is now main\./u,
    );
  });

  it("fails visibly, testing nothing, when the pull request's base cannot be read", async () => {
    const repo = await forge();
    const api = await pullRequestApi({ status: 404 });
    const plan = await run(checkout(repo, "plan"), "plan", { HEAD_SHA: repo.head, ...api.env });
    assert.notEqual(plan.status, 0);
    assert.match(plan.stderr, /^ci_current_merge_base_unread: #1: github_call_failed: HTTP 404/mu);
    assert.deepEqual(plan.output, {});
  });

  it("compares a stacked head with main as it is once its parent merged", async () => {
    // #2722 on 2026-12-28: its event still named main from before #2692 merged, so ADE review
    // counted #2692's 30 interface files as its own (pli_1b295d41).
    const repo = await forge();
    const work = join(repo.root, "work");
    git(work, "checkout", "--quiet", "-b", "stacked", repo.head);
    const head = await commit(work, "own.txt", "own\n", "stacked");
    git(work, "push", "--quiet", "origin", "stacked");
    git(work, "checkout", "--quiet", "main");
    git(work, "merge", "--quiet", "--no-ff", "--no-edit", repo.head);
    git(work, "push", "--quiet", "origin", "main");
    // GitHub's merge commit of a rerun stays the one from before the parent merged.
    const dir = checkout(repo, "check");
    const api = await pullRequestApi();
    const found = await run(dir, "base", api.env);
    assert.equal(found.status, 0, found.stderr);
    assert.deepEqual(found.output, { base: git(work, "rev-parse", "main") });
    const files = (base) => git(dir, "diff", "--name-only", `${base}...${head}`).split("\n");
    const subjects = (base) => git(dir, "log", "--format=%s", `${base}..${head}`).split("\n");
    assert.deepEqual(files(repo.old), ["feature.txt", "own.txt"]);
    assert.deepEqual(files(found.output.base), ["own.txt"]);
    assert.deepEqual(subjects(repo.old), ["stacked", "feature"]);
    assert.deepEqual(subjects(found.output.base), ["stacked"]);
    // The checkout stays on the commit the workflow checked out.
    assert.equal(git(dir, "rev-parse", "HEAD"), repo.stale);
  });

  it("names no base when the pull request's base cannot be read", async () => {
    const repo = await forge();
    const api = await pullRequestApi({ status: 404 });
    const found = await run(checkout(repo, "check"), "base", api.env);
    assert.equal(found.status, 1);
    assert.match(found.stderr, /^ci_current_merge_base_unread: #1: /mu);
    assert.deepEqual(found.output, {});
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
