import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, it } from "vitest";

import { readLandedPush } from "../lib/ci-landed-push.mjs";
import { readMainPassedPush } from "../lib/ci-main-passed-push.mjs";
import { WHOLE_MAIN_ARTIFACT, WHOLE_MAIN_INTERVAL_MS } from "../lib/ci-main-whole-run.mjs";
import { ciTestShardJobName } from "../lib/ci-test-shard-jobs.mjs";
import { createCiVerificationPlan } from "../lib/ci-verification-plan.mjs";
import { runMainGuard } from "../lib/main-guard-run.mjs";
import { contains, gitPort, readMainRed, writeMainRed } from "../lib/main-red-marker.mjs";

/**
 * ADR-1187, decision 4: the plan of a push to a red `main` and the guard that reads its pass, run
 * one after the other. A push of documentation alone would run no test by its own change.
 */

const REPOSITORY = "o/r";
const NOW = Date.parse("2027-01-01T12:00:00Z");
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A clone whose every commit is a push to the `main` of its bare remote. */
function mainline() {
  const root = mkdtempSync(join(tmpdir(), "lervo-ci-red-main-"));
  roots.push(root);
  const work = join(root, "work");
  const run = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const git = (...args) => run("-C", work, ...args);
  run("init", "--quiet", "--bare", "--initial-branch", "main", "hub");
  run("init", "--quiet", "--initial-branch", "main", "work");
  git("remote", "add", "origin", join(root, "hub"));
  git("config", "user.name", "CI Fixture");
  git("config", "user.email", "ci@lervo.invalid");
  const push = (path, text) => {
    mkdirSync(join(work, dirname(path)), { recursive: true });
    writeFileSync(join(work, path), text);
    git("add", "-A");
    git("commit", "--quiet", "-m", "Merge pull request #7 from o/b");
    git("push", "--quiet", "origin", "main");
    return git("rev-parse", "HEAD");
  };
  return { root, work, push, port: gitPort(work) };
}

const markRed = ({ port }, commit) =>
  writeMainRed(
    port,
    {
      schemaVersion: 1,
      redCommit: commit,
      lastRedCommit: commit,
      run: 3,
      attempt: 2,
      failedJobs: [ciTestShardJobName(1)],
      failedFiles: ["packages/a/test/a.test.ts"],
      selectFull: false,
      pullRequest: 7,
      revertPullRequest: null,
      cause: "selection_miss",
      at: new Date(NOW).toISOString(),
    },
    null,
  );

/** The plan of the push of `commit`, the newest of `main`, after the pushes that `passed`. */
async function planOf(scene, { commit, before, passed, wholeAge, attempt = 1 }) {
  const source = { id: 5, head_branch: "main", head_repository_id: 1, repository_id: 1 };
  const api = async (path) => {
    if (path.includes(WHOLE_MAIN_ARTIFACT))
      return { artifacts: [{ name: WHOLE_MAIN_ARTIFACT, workflow_run: source }] };
    assert.match(path, /\/actions\/runs\/5$/u);
    return {
      path: ".github/workflows/code-quality.yml",
      conclusion: "success",
      created_at: new Date(NOW - wholeAge).toISOString(),
    };
  };
  const mainPassedPush = await readMainPassedPush({
    repository: REPOSITORY,
    revision: commit,
    isAncestor: (left, right) => contains(scene.port, left, right) === true,
    api: async () => ({
      workflow_runs: passed.toReversed().map((sha) => ({
        event: "push",
        head_branch: "main",
        head_repository: { full_name: REPOSITORY },
        status: "completed",
        conclusion: "success",
        head_sha: sha,
      })),
    }),
  });
  const landedPush = await readLandedPush({
    api,
    repository: REPOSITORY,
    tree: "a".repeat(40),
    red: readMainRed(scene.port).status,
    attempt,
    now: NOW,
  });
  return createCiVerificationPlan({
    repositoryRoot: scene.work,
    event: { eventName: "push", ref: "refs/heads/main", before, after: commit },
    mainPassedPush,
    landedPush,
  });
}

/** What the guard does once the run of `commit` passed with the jobs its `coverage` asks for. */
function guard({ root, work, port }, { commit, coverage, attempt = 1 }) {
  const shards = coverage === "full" ? [1, 2, 3, 4, 5, 6] : [];
  const names = ["ESLint and Prettier", ...shards.map((shard) => ciTestShardJobName(shard))];
  const jobs = names.map((name) => ({ name, conclusion: "success", steps: [] }));
  return runMainGuard({
    git: port,
    gh: (args) => JSON.stringify(args.join(" ").includes("/jobs") ? { jobs } : {}),
    repositoryRoot: work,
    now: new Date(NOW),
    ledgerDirectory: root,
    environment: {
      GITHUB_REPOSITORY: REPOSITORY,
      RUN_ID: "9",
      RUN_ATTEMPT: String(attempt),
      HEAD_SHA: commit,
      CONCLUSION: "success",
    },
  }).action;
}

/** The push runs every test, and only the pass of all of them clears the mark. */
async function clearsOnlyByEveryTest(scene, push, reason) {
  const plan = await planOf(scene, push);
  assert.deepEqual(
    [plan.mainRunReason, plan.coverage, plan.testSelection],
    [reason, "full", "full"],
  );
  assert.equal(guard(scene, { ...push, coverage: "documentation_only" }), "none");
  assert.equal(readMainRed(scene.port).status, "read");
  assert.equal(guard(scene, { ...push, coverage: plan.coverage }), "clear");
  assert.equal(readMainRed(scene.port).status, "none");
}

describe("a push of documentation while main is red", () => {
  /** A break its landing did not select, then a push of documentation that was due and failed. */
  function dueAndRed() {
    const scene = mainline();
    const sound = scene.push("packages/a/a.ts", "1");
    const landed = scene.push("packages/a/a.ts", "broken");
    const red = scene.push("docs/a.md", "1");
    markRed(scene, red);
    return { scene, red, landed, passed: [sound, landed], wholeAge: WHOLE_MAIN_INTERVAL_MS + 1 };
  }

  it("runs every test when the red run itself runs again as a whole", async () => {
    const { scene, red, landed, passed, wholeAge } = dueAndRed();
    const again = { commit: red, before: landed, passed, wholeAge, attempt: 3 };
    await clearsOnlyByEveryTest(scene, again, "rerun");
  });

  it("runs every test on the next push after the mark", async () => {
    const { scene, red, passed, wholeAge } = dueAndRed();
    const commit = scene.push("docs/b.md", "1");
    await clearsOnlyByEveryTest(scene, { commit, before: red, passed, wholeAge }, "main_red");
  });

  it("runs every test when a landed push passed above the red commit before the mark", async () => {
    const scene = mainline();
    const sound = scene.push("packages/a/a.ts", "1");
    const red = scene.push("packages/a/a.ts", "broken");
    const landed = scene.push("packages/b/b.ts", "1");
    markRed(scene, red);
    const commit = scene.push("docs/b.md", "1");
    const push = { commit, before: landed, passed: [sound, landed], wholeAge: 1 };
    await clearsOnlyByEveryTest(scene, push, "main_red");
  });
});
