import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, it } from "vitest";
import { parse } from "yaml";

import { hold, settle, wait } from "../ci-main-moved.mjs";
import { BudgetSpentError, GitHubCallError, githubApi } from "../lib/ci-github-rest.mjs";
import {
  COMPARE_FILE_LIMIT,
  MAIN_MOVED_HOLD_TITLE,
  REQUIRED_CHECK,
  SETTLE_STEP,
  affectedPullRequests,
  changedPaths,
  mainMovedHolds,
  newestPullRequestRun,
  runPredatesSettle,
  settleDecision,
  sharedInput,
  verificationJob,
  verificationMayHaveSettled,
  waitDecision,
} from "../lib/ci-main-moved.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../../..");
const repository = "kimjh96/lervo";
const adr0742 =
  "docs/decisions/execution/applications/0742-move-the-ade-design-system-into-design-tokens-and-ui-packages.md";
// #1391 changed only ADR-0742; its head 4b5c1db74 passed on a main from 2026-12-07.
const head1391 = "4b5c1db7470157d6315eef188b5041b13c794734";
const otherHead = "b".repeat(40);
const runUrl = "https://github.com/kimjh96/lervo/actions/runs/1";
const since = "2026-12-08T12:00:00Z";

/**
 * A GitHub API double: `routes` maps `METHOD path-prefix` to a body or a function of the body.
 * Every call is recorded, so tests can check what was written and in which order.
 */
function fakeApi(routes) {
  const calls = [];
  const api = async (path, { method = "GET", body } = {}) => {
    calls.push({ method, path, body });
    const key = Object.keys(routes)
      .filter((route) => `${method} ${path}`.startsWith(route))
      .sort((left, right) => right.length - left.length)[0];
    if (key === undefined) throw new GitHubCallError(`no route: ${method} ${path}`, 404);
    const answer = routes[key];
    return typeof answer === "function" ? answer({ path, body }) : answer;
  };
  return { api, calls };
}

function prRun(overrides = {}) {
  return {
    id: 501,
    head_sha: head1391,
    event: "pull_request",
    status: "completed",
    conclusion: "success",
    created_at: "2026-12-08T13:00:00Z",
    path: ".github/workflows/code-quality.yml",
    ...overrides,
  };
}

/** A workflow job carries its `runs-on` labels; a check run the Actions token creates has none. */
const labels = ["ubuntu-latest"];

const settledJobs = {
  jobs: [{ name: REQUIRED_CHECK, status: "completed", labels, steps: [{ name: SETTLE_STEP }] }],
};

/**
 * The 16 jobs run 48189257786 listed on 2026-12-09 while it was held: the hold check run
 * 147921354532 in progress under the verification job's name, with no labels or steps, and no
 * verification job yet, because the test shards it needs had not ended.
 */
const heldRunJobs = [
  ["Plan verification", "completed"],
  ["Reuse native runtime artifacts", "completed"],
  ["ESLint and Prettier", "completed"],
  ["Release manifest and SBOM", "completed"],
  ["Native runtime artifacts", "completed", ["macos-15"]],
  ["Withdraw a native build that did not reproduce", "completed"],
  [REQUIRED_CHECK, "in_progress", []],
  ["Tests (shard 3/6)", "in_progress"],
  ["Tests (shard 6/6)", "in_progress"],
  ["Tests (shard 1/6)", "queued"],
  ["Tests (shard 5/6)", "in_progress"],
  ["Tests (shard 2/6)", "queued"],
  ["Tests (shard 4/6)", "queued"],
  ["Skip the tests of a superseded main push", "completed"],
  ["Cancel a superseded main push run", "completed"],
  ["Distribution smoke checks", "completed"],
].map(([name, status, runsOn = labels]) => ({ name, status, labels: runsOn, steps: [] }));

function holdRoutes({
  before,
  after,
  compare,
  open,
  files = {},
  run = prRun(),
  jobs = settledJobs,
}) {
  const routes = {
    [`GET repos/${repository}/compare/${before}...${after}`]: compare,
    [`GET repos/${repository}/pulls?state=open&base=main`]: open,
    [`GET repos/${repository}/actions/workflows/code-quality-main-moved.yml`]: {
      created_at: since,
    },
    [`GET repos/${repository}/actions/workflows/code-quality.yml/runs`]: ({ path }) => ({
      workflow_runs: [{ ...run, head_sha: path.match(/head_sha=([a-f0-9]{40})/u)[1] }],
    }),
    [`GET repos/${repository}/actions/runs/${run.id}/jobs`]: jobs,
    [`GET repos/${repository}/actions/runs/${run.id}`]: run,
    [`POST repos/${repository}/check-runs`]: { id: 9001 },
    [`POST repos/${repository}/actions/runs/${run.id}/rerun`]: null,
    [`POST repos/${repository}/actions/workflows/code-quality-main-moved.yml/dispatches`]: null,
  };
  for (const [number, paths] of Object.entries(files))
    routes[`GET repos/${repository}/pulls/${number}/files`] = paths.map((filename) => ({
      filename,
    }));
  return routes;
}

const quiet = () => {};

describe("what a push to main changed", () => {
  it("treats root files other than Markdown, CI checks and workflows as shared inputs", () => {
    for (const path of [
      "package.json",
      "pnpm-lock.yaml",
      "eslint.config.js",
      "tsconfig.json",
      "scripts/quality/check-docs.mjs",
      ".github/workflows/code-quality.yml",
    ])
      assert.equal(sharedInput(path), true, path);
    for (const path of ["README.md", "AGENTS.md", adr0742, "scripts/release/x.mjs", ".github/x.md"])
      assert.equal(sharedInput(path), false, path);
  });

  it("reads changed paths only from a complete forward comparison", () => {
    assert.deepEqual(
      changedPaths({
        status: "ahead",
        files: [{ filename: "a.md" }, { filename: "b/new.ts", previous_filename: "b/old.ts" }],
      }),
      ["a.md", "b/new.ts", "b/old.ts"],
    );
    assert.equal(changedPaths({ status: "diverged", files: [] }), null);
    assert.equal(changedPaths({ status: "ahead" }), null);
    const full = Array.from({ length: COMPARE_FILE_LIMIT }, (_, index) => ({
      filename: `docs/${index}.md`,
    }));
    assert.equal(changedPaths({ status: "ahead", files: full }), null);
    assert.equal(changedPaths({ status: "ahead", files: full.slice(1) }).length, 299);
  });

  it("selects pull requests that share a path, or all of them for a shared or unknown change", () => {
    const pullRequests = [
      { number: 1, head: head1391, files: [adr0742] },
      { number: 2, head: otherHead, files: ["apps/ade/src/x.ts"] },
      { number: 3, head: otherHead, files: null },
    ];
    assert.deepEqual(affectedPullRequests({ changed: [adr0742, "docs/y.md"], pullRequests }), [
      { ...pullRequests[0], reason: "same_path", overlap: [adr0742] },
      { ...pullRequests[2], reason: "files_unknown" },
    ]);
    assert.deepEqual(
      affectedPullRequests({ changed: ["package.json"], pullRequests }).map((pr) => pr.reason),
      ["shared_input", "shared_input", "shared_input"],
    );
    assert.deepEqual(
      affectedPullRequests({ changed: null, pullRequests }).map((pr) => pr.reason),
      ["changes_unknown", "changes_unknown", "changes_unknown"],
    );
    assert.deepEqual(
      affectedPullRequests({ changed: ["docs/y.md"], pullRequests: [pullRequests[0]] }),
      [],
    );
  });
});

describe("which run verifies a held head", () => {
  it("takes the newest pull request run of that head, never one GitHub holds for approval", () => {
    const runs = [
      prRun({ id: 1, created_at: "2026-12-08T10:00:00Z" }),
      prRun({ id: 2, created_at: "2026-12-08T11:00:00Z" }),
      prRun({ id: 3, created_at: "2026-12-08T12:00:00Z", head_sha: otherHead }),
      prRun({ id: 4, created_at: "2026-12-08T12:00:00Z", event: "push" }),
    ];
    assert.equal(newestPullRequestRun(runs, head1391).id, 2);
    assert.equal(newestPullRequestRun([prRun({ conclusion: "action_required" })], head1391), null);
    assert.equal(newestPullRequestRun([], head1391), null);
  });

  it("knows whether the verification job may already have read the holds", () => {
    assert.equal(verificationMayHaveSettled({ status: "queued" }, []), false);
    const job = (status) => [{ name: REQUIRED_CHECK, status, labels }];
    for (const status of ["queued", "waiting", "requested", "pending"])
      assert.equal(
        verificationMayHaveSettled({ status: "in_progress" }, job(status)),
        false,
        status,
      );
    assert.equal(verificationMayHaveSettled({ status: "in_progress" }, job("in_progress")), true);
    assert.equal(verificationMayHaveSettled({ status: "in_progress" }, []), true);
  });

  it("does not take a hold check run listed among the jobs for the verification job", () => {
    const running = { status: "in_progress" };
    assert.equal(verificationMayHaveSettled(running, heldRunJobs, heldRunJobs.length), false);
    const completedHold = { name: REQUIRED_CHECK, status: "completed", labels: [], steps: [] };
    const queued = { name: REQUIRED_CHECK, status: "queued", labels };
    assert.equal(verificationJob([completedHold, queued]), queued);
    assert.equal(verificationMayHaveSettled(running, [completedHold, queued], 2), false);
    assert.equal(verificationJob([completedHold]), undefined);
  });

  it("counts a missing verification job as started only when the job list may be cut off", () => {
    const running = { status: "in_progress" };
    const others = heldRunJobs.filter(({ name }) => name !== REQUIRED_CHECK);
    assert.equal(verificationMayHaveSettled(running, others, others.length), false);
    assert.equal(verificationMayHaveSettled(running, others, others.length + 1), true);
    assert.equal(verificationMayHaveSettled(running, others), true);
  });

  it("finds the verification job a base-change run calls under the caller's name", () => {
    const called = {
      name: `Verify on the new base / ${REQUIRED_CHECK}`,
      status: "in_progress",
      labels,
    };
    assert.equal(verificationJob([{ name: "Verify on the new base", labels }, called]), called);
    assert.equal(verificationMayHaveSettled({ status: "in_progress" }, [called], 1), true);
    assert.equal(verificationJob([{ name: `x${REQUIRED_CHECK}`, labels }]), undefined);
  });

  it("does not hold a head whose run started from a definition without the settle step", () => {
    const run = prRun({ created_at: "2026-12-08T11:00:00Z" });
    const withSteps = (names) => [
      { name: REQUIRED_CHECK, labels: [], steps: [] },
      { name: REQUIRED_CHECK, labels, steps: names.map((name) => ({ name })) },
    ];
    assert.equal(
      runPredatesSettle({ run, jobs: withSteps(["Set up Node"]), settleSince: since }),
      true,
    );
    assert.equal(
      runPredatesSettle({ run, jobs: withSteps([SETTLE_STEP]), settleSince: since }),
      false,
    );
    assert.equal(runPredatesSettle({ run, jobs: [], settleSince: since }), true);
    assert.equal(
      runPredatesSettle({
        run: prRun({ created_at: "2026-12-08T13:00:00Z" }),
        jobs: [],
        settleSince: since,
      }),
      false,
    );
    assert.equal(runPredatesSettle({ run, jobs: [], settleSince: null }), false);
  });
});

describe("what a verification does with the holds", () => {
  const held = [
    { id: 1, status: "in_progress", external_id: "c".repeat(40) },
    { id: 2, status: "completed", conclusion: "failure", external_id: "d".repeat(40) },
  ];
  const all = (value) => new Map(held.map(({ id }) => [id, value]));

  it("settles every hold the tested base covers with its own verdict", () => {
    assert.deepEqual(settleDecision({ holds: [], covered: new Map(), verification: "success" }), {
      action: "none",
    });
    assert.deepEqual(settleDecision({ holds: held, covered: all(true), verification: "success" }), {
      action: "settle",
      conclusion: "success",
      holds: held,
    });
    // Only the hold whose state differs is written again.
    assert.deepEqual(settleDecision({ holds: held, covered: all(true), verification: "failure" }), {
      action: "settle",
      conclusion: "failure",
      holds: [held[0]],
    });
    assert.equal(
      settleDecision({ holds: held, covered: all(true), verification: "cancelled" }).conclusion,
      "failure",
    );
  });

  it("asks for a rerun when the tested base lacks a hold's main, and leaves unreadable ones open", () => {
    const mixed = new Map([
      [1, true],
      [2, false],
    ]);
    // Each names the newest hold it leaves open, which the job opens again above its own check run.
    assert.deepEqual(settleDecision({ holds: held, covered: mixed, verification: "success" }), {
      action: "rerun",
      reopen: held[1],
    });
    assert.deepEqual(
      settleDecision({ holds: held, covered: new Map([[1, true]]), verification: "success" }),
      { action: "unknown", reopen: held[1] },
    );
    assert.equal(
      settleDecision({ holds: held, covered: all(false), verification: "success" }).reopen,
      held[1],
    );
  });

  it("fails every hold when a failed run tested the head on no main", () => {
    const unread = all(null);
    // Only the open hold is written again; the one already failed keeps its state.
    assert.deepEqual(
      settleDecision({ holds: held, covered: unread, verification: "failure", untested: true }),
      { action: "untested", conclusion: "failure", holds: [held[0]] },
    );
    // A cancelled or passing run without a base gave no verdict on any main, so the holds stay open.
    for (const verification of ["cancelled", "success"])
      assert.equal(
        settleDecision({ holds: held, covered: unread, verification, untested: true }).action,
        "unknown",
        verification,
      );
    // A run that had a base but could not read a hold's main still leaves it open.
    assert.equal(
      settleDecision({ holds: held, covered: unread, verification: "failure" }).action,
      "unknown",
    );
    assert.equal(
      settleDecision({
        holds: held,
        covered: unread,
        verification: "failure",
        untested: true,
        superseded: "base_change",
      }).action,
      "superseded",
    );
  });

  it("settles nothing from a run that gave way without a verdict", () => {
    assert.deepEqual(
      settleDecision({
        holds: held,
        covered: all(true),
        verification: "success",
        superseded: "base_change",
      }),
      { action: "superseded" },
    );
  });

  it("reruns a finished run only while a hold stays open", () => {
    assert.equal(waitDecision(held), "rerun");
    assert.equal(waitDecision([held[1]]), "settled");
    assert.equal(waitDecision([]), "settled");
  });

  it("tells its holds apart from the base change's", () => {
    const runs = [
      { id: 1, name: REQUIRED_CHECK, output: { title: MAIN_MOVED_HOLD_TITLE } },
      { id: 2, name: REQUIRED_CHECK, output: { title: "Verification on the new base" } },
      { id: 3, name: REQUIRED_CHECK, output: { title: null } },
    ];
    assert.deepEqual(
      mainMovedHolds(runs).map(({ id }) => id),
      [1],
    );
  });
});

describe("#1391 replayed on the main that took e6831f286", () => {
  // #1409 merged e6831f286 into main as aa6efca09 at 06:26Z on 2026-12-08, adding 126 bytes to
  // ADR-0742. #1391 had passed on a main from 2026-12-07 at 16,372 bytes, merged unchanged at
  // 10:58Z, and its merge 62e52a1ad left ADR-0742 at 16,498 bytes, over the 16,384-byte limit; main
  // run 48045163414 failed. `git merge-tree aa6efca09 4b5c1db74` gives the same 16,498 bytes.
  const fixture = resolve(import.meta.dirname, "fixtures/main-moved-1409-push.json");

  it("holds #1391's head, reruns its run, and its failure keeps the merge refused", async () => {
    const { push, changed } = JSON.parse(await readFile(fixture, "utf8"));
    assert.ok(changed.includes(adr0742));
    const { api, calls } = fakeApi(
      holdRoutes({
        before: push.before,
        after: push.after,
        compare: { status: "ahead", files: changed.map((filename) => ({ filename })) },
        open: [{ number: 1391, head: { sha: head1391 } }],
      }),
    );
    const outcomes = await hold({
      api,
      repository,
      before: push.before,
      after: push.after,
      runUrl,
      log: quiet,
    });
    // The push also changed eslint.config.js, pnpm-lock.yaml and CI checks, so every pull request
    // is held, and no pull request file list is read.
    assert.deepEqual(outcomes, [{ number: 1391, reason: "shared_input", outcome: "rerun" }]);
    assert.equal(
      calls.some(({ path }) => path.includes("/files")),
      false,
    );
    const created = calls.find(
      ({ method, path }) => method === "POST" && path.endsWith("/check-runs"),
    );
    assert.deepEqual(
      { ...created.body, output: { title: created.body.output.title } },
      {
        name: REQUIRED_CHECK,
        head_sha: head1391,
        status: "in_progress",
        external_id: push.after,
        details_url: runUrl,
        output: { title: MAIN_MOVED_HOLD_TITLE },
      },
    );
    // The rerun is asked for first and the hold opened last, so no call can fail between a hold
    // and what settles it.
    const order = calls.map(({ method, path }) => `${method} ${path}`);
    assert.equal(order.at(-1), `POST repos/${repository}/check-runs`);
    assert.ok(order.indexOf(`POST repos/${repository}/actions/runs/501/rerun`) < order.length - 1);

    // The rerun plans on main at or after aa6efca09; docs:check fails on 16,498 bytes, and the
    // verification job completes the hold as a failure, so the required check stays red.
    const settled = fakeApi({
      [`GET repos/${repository}/commits/${head1391}/check-runs`]: {
        check_runs: [
          {
            id: 9001,
            name: REQUIRED_CHECK,
            status: "in_progress",
            external_id: push.after,
            output: { title: MAIN_MOVED_HOLD_TITLE },
          },
        ],
      },
      [`PATCH repos/${repository}/check-runs/9001`]: {},
    });
    const action = await settle({
      api: settled.api,
      repository,
      headSha: head1391,
      testedBase: push.after,
      verification: "failure",
      superseded: "",
      runId: 501,
      runUrl,
      log: quiet,
    });
    assert.equal(action, "settle");
    const patch = settled.calls.find(({ method }) => method === "PATCH");
    assert.equal(patch.body.status, "completed");
    assert.equal(patch.body.conclusion, "failure");
  });

  it("holds #1391 for the shared ADR alone, and leaves a pull request elsewhere unheld", async () => {
    const before = "e".repeat(40);
    const after = "f".repeat(40);
    const { api, calls } = fakeApi(
      holdRoutes({
        before,
        after,
        compare: { status: "ahead", files: [{ filename: adr0742 }] },
        open: [
          { number: 1391, head: { sha: head1391 } },
          { number: 1500, head: { sha: otherHead } },
        ],
        files: { 1391: [adr0742], 1500: ["apps/ade/src/x.ts"] },
      }),
    );
    const outcomes = await hold({ api, repository, before, after, runUrl, log: quiet });
    assert.deepEqual(outcomes, [{ number: 1391, reason: "same_path", outcome: "rerun" }]);
    const created = calls.filter(
      ({ method, path }) => method === "POST" && path.endsWith("/check-runs"),
    );
    assert.equal(created.length, 1);
    assert.match(created[0].body.output.summary, /0742-move-the-ade-design-system/u);
  });
});

describe("holding on a push", () => {
  const before = "e".repeat(40);
  const after = "f".repeat(40);
  const base = {
    before,
    after,
    compare: { status: "ahead", files: [{ filename: "package.json" }] },
    open: [{ number: 7, head: { sha: head1391 } }],
  };

  async function holdWith(overrides) {
    const { api, calls } = fakeApi({
      ...holdRoutes({ ...base, ...overrides }),
      ...overrides.routes,
    });
    const outcomes = await hold({ api, repository, before, after, runUrl, log: quiet });
    return {
      outcomes,
      calls,
      posted: (suffix) =>
        calls.filter(({ method, path }) => method === "POST" && path.endsWith(suffix)),
    };
  }

  it("leaves a running run whose verification has not started to settle the hold itself", async () => {
    const run = prRun({ status: "in_progress" });
    const { outcomes, posted } = await holdWith({
      run,
      jobs: { jobs: [{ name: REQUIRED_CHECK, status: "queued", labels, steps: [] }] },
    });
    assert.equal(outcomes[0].outcome, "pending");
    assert.equal(posted("/check-runs").length, 1);
    assert.equal(posted("/dispatches").length, 0);
    assert.equal(posted("/rerun").length, 0);
  });

  it("leaves a run to settle the hold while its job list shows only an earlier hold", async () => {
    // Every hold of a running run used to start a wait that held a runner until the run ended:
    // the hold's own check run looked like a started verification job.
    const run = prRun({ status: "in_progress" });
    const { outcomes, posted } = await holdWith({
      run,
      jobs: { total_count: heldRunJobs.length, jobs: heldRunJobs },
    });
    assert.equal(outcomes[0].outcome, "pending");
    assert.equal(posted("/dispatches").length, 0);
    const cutOff = await holdWith({
      run,
      jobs: { total_count: heldRunJobs.length + 1, jobs: heldRunJobs },
    });
    assert.equal(cutOff.outcomes[0].outcome, "wait");
  });

  it("asks the wait to rerun a run whose verification already started", async () => {
    const run = prRun({ status: "in_progress" });
    const { outcomes, posted } = await holdWith({
      run,
      jobs: {
        jobs: [
          { name: REQUIRED_CHECK, status: "in_progress", labels, steps: [{ name: SETTLE_STEP }] },
        ],
      },
    });
    assert.equal(outcomes[0].outcome, "wait");
    assert.deepEqual(posted("/dispatches")[0].body, { ref: "main", inputs: { run_id: "501" } });
  });

  it("waits instead when GitHub refuses the rerun", async () => {
    const { outcomes, posted } = await holdWith({
      routes: {
        [`POST repos/${repository}/actions/runs/501/rerun`]: () => {
          throw new GitHubCallError("HTTP 403", 403);
        },
      },
    });
    assert.equal(outcomes[0].outcome, "wait");
    assert.equal(posted("/dispatches").length, 1);
  });

  it("opens the hold only after the rerun or wait is asked for", async () => {
    // A budget that ends between the two must not leave a hold nothing settles (Orin, #1528).
    const held = await holdWith({});
    const order = held.calls
      .filter(({ method }) => method === "POST")
      .map(({ path }) => path.split("/").at(-1));
    assert.deepEqual(order, ["rerun", "check-runs"]);
  });

  it("opens no hold when the budget ends before the rerun is asked for", async () => {
    const { api, calls } = fakeApi({
      ...holdRoutes({ ...base }),
      [`POST repos/${repository}/actions/runs/501/rerun`]: () => {
        throw new BudgetSpentError("spent");
      },
    });
    await assert.rejects(
      hold({ api, repository, before, after, runUrl, log: quiet }),
      BudgetSpentError,
    );
    assert.equal(
      calls.some(({ method, path }) => method === "POST" && path.endsWith("/check-runs")),
      false,
    );
  });

  it("holds nothing on a head without a run or with a run that cannot settle", async () => {
    const none = await holdWith({
      routes: {
        [`GET repos/${repository}/actions/workflows/code-quality.yml/runs`]: { workflow_runs: [] },
      },
    });
    assert.equal(none.outcomes[0].outcome, "unheld");
    assert.equal(none.posted("/check-runs").length, 0);
    const old = await holdWith({
      jobs: {
        jobs: [
          { name: REQUIRED_CHECK, status: "completed", labels, steps: [{ name: "Set up Node" }] },
        ],
      },
    });
    assert.equal(old.outcomes[0].outcome, "predates");
    assert.equal(old.posted("/check-runs").length, 0);
  });

  it("neither reruns nor holds a head its pull request left after it was listed (Orin, #1577)", async () => {
    // The list showed #7 at head1391; a push then moved #7 to otherHead before its runs were read.
    // A rerun of head1391's run would join #7's Code quality group and cancel otherHead's run.
    const moved = await holdWith({
      run: prRun({ pull_requests: [{ number: 7, head: { sha: otherHead } }] }),
    });
    assert.equal(moved.outcomes[0].outcome, "superseded");
    assert.equal(
      moved.calls.some(({ method }) => method !== "GET"),
      false,
    );
    const current = await holdWith({
      run: prRun({ pull_requests: [{ number: 7, head: { sha: head1391 } }] }),
    });
    assert.equal(current.outcomes[0].outcome, "rerun");
    assert.equal(current.posted("/check-runs").length, 1);
  });

  it("holds every pull request when the push's changes cannot be read", async () => {
    const { outcomes } = await holdWith({
      routes: {
        [`GET repos/${repository}/compare/${before}...${after}`]: () => {
          throw new GitHubCallError("HTTP 404", 404);
        },
      },
    });
    assert.equal(outcomes[0].reason, "changes_unknown");
  });

  it("holds a pull request whose files cannot be read, and stops at the release reserve", async () => {
    const shared = { status: "ahead", files: [{ filename: "docs/z.md" }] };
    const unreadable = await holdWith({
      compare: shared,
      routes: {
        [`GET repos/${repository}/pulls/7/files`]: () => {
          throw new GitHubCallError("HTTP 500", 500);
        },
      },
    });
    assert.equal(unreadable.outcomes[0].reason, "files_unknown");
    await assert.rejects(
      holdWith({
        compare: shared,
        routes: {
          [`GET repos/${repository}/pulls/7/files`]: () => {
            throw new BudgetSpentError("spent");
          },
        },
      }),
      BudgetSpentError,
    );
  });

  it("refuses an invalid main commit", async () => {
    await assert.rejects(
      hold({ api: fakeApi({}).api, repository, before, after: "main", runUrl, log: quiet }),
      /ci_main_moved_after_invalid/u,
    );
  });
});

describe("settling in the verification job", () => {
  const mainSha = "c".repeat(40);
  const testedBase = "d".repeat(40);
  const holdRun = {
    id: 31,
    name: REQUIRED_CHECK,
    status: "in_progress",
    external_id: mainSha,
    output: { title: MAIN_MOVED_HOLD_TITLE },
  };

  async function settleWith(routes, overrides = {}) {
    const { api, calls } = fakeApi({
      [`GET repos/${repository}/commits/${head1391}/check-runs`]: { check_runs: [holdRun] },
      [`PATCH repos/${repository}/check-runs/31`]: {},
      [`POST repos/${repository}/check-runs`]: { id: 33 },
      [`POST repos/${repository}/actions/workflows/code-quality-main-moved.yml/dispatches`]: null,
      ...routes,
    });
    const logs = [];
    const action = await settle({
      api,
      repository,
      headSha: head1391,
      testedBase,
      verification: "success",
      superseded: "",
      runId: 77,
      runUrl,
      sleep: async () => {},
      log: (line) => logs.push(line),
      ...overrides,
    });
    return { action, calls, logs };
  }

  it("settles a hold the tested base contains", async () => {
    for (const status of ["ahead", "identical"]) {
      const { action, calls } = await settleWith({
        [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: { status },
      });
      assert.equal(action, "settle", status);
      assert.equal(calls.find(({ method }) => method === "PATCH").body.conclusion, "success");
    }
  });

  it("asks for this run again when the tested base predates the hold", async () => {
    const { action, calls } = await settleWith({
      [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: { status: "behind" },
    });
    assert.equal(action, "rerun");
    assert.equal(
      calls.some(({ method }) => method === "PATCH"),
      false,
    );
    // The hold opens again before the wait is asked for, newer than this job's own check run.
    const [reopened, dispatched] = calls.filter(({ method }) => method === "POST");
    assert.equal(reopened.path, `repos/${repository}/check-runs`);
    assert.deepEqual(
      [reopened.body.status, reopened.body.external_id, reopened.body.output.title],
      ["in_progress", mainSha, MAIN_MOVED_HOLD_TITLE],
    );
    assert.deepEqual(dispatched.body.inputs, { run_id: "77" });
  });

  it("keeps the merge refused when its job was queued after a hold its base lacks", async () => {
    // Live run 48052782213: plan done 11:45:12Z, verification job not yet listed at 11:52:04Z, so
    // a hold opened then is older than the job's own check run (Orin, pli_0b5e34dd). GitHub admits
    // a merge on the newest check run of the name (ADR-0783).
    const checkRuns = [holdRun, { id: 32, name: REQUIRED_CHECK, status: "in_progress" }];
    await settleWith({
      [`GET repos/${repository}/commits/${head1391}/check-runs`]: { check_runs: checkRuns },
      [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: { status: "behind" },
      [`POST repos/${repository}/check-runs`]: ({ body }) => {
        checkRuns.push({ id: 33, name: body.name, status: body.status });
        return { id: 33 };
      },
    });
    Object.assign(checkRuns[1], { status: "completed", conclusion: "success" }); // the job ends
    assert.deepEqual(checkRuns.at(-1), { id: 33, name: REQUIRED_CHECK, status: "in_progress" });
  });

  // Orin R1 and R2 (pli_8fa8c151): one HTTP 502 on either call left the job's own passing check
  // run the newest of the name, which admits the merge.
  it("keeps the merge refused when opening the hold again fails", async () => {
    for (const failures of [1, 3]) {
      const checkRuns = [holdRun, { id: 32, name: REQUIRED_CHECK, status: "in_progress" }];
      let posts = 0;
      const { action, logs } = await settleWith({
        [`GET repos/${repository}/commits/${head1391}/check-runs`]: { check_runs: checkRuns },
        [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: { status: "behind" },
        [`POST repos/${repository}/check-runs`]: ({ body }) => {
          posts += 1;
          if (posts <= failures) throw new GitHubCallError("HTTP 502", 502);
          checkRuns.push({ id: 33, name: body.name, status: body.status });
          return { id: 33 };
        },
      });
      if (failures === 1) {
        // A retry opens it, newer than the job's own check run.
        assert.equal(action, "rerun");
        assert.equal(checkRuns.at(-1).id, 33);
      } else {
        // Every try failed: the step fails, so the job's own check run fails too.
        assert.equal(action, "failed");
        assert.equal(posts, 3);
        assert.equal(checkRuns.at(-1).id, 32);
        assert.match(logs.at(-1), /^::error::/u);
      }
    }
  });

  it("keeps the merge refused when reading the holds fails", async () => {
    for (const failures of [1, 3]) {
      let reads = 0;
      const { action, calls } = await settleWith({
        [`GET repos/${repository}/commits/${head1391}/check-runs`]: () => {
          reads += 1;
          if (reads <= failures) throw new GitHubCallError("HTTP 502", 502);
          return { check_runs: [holdRun] };
        },
        [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: { status: "behind" },
        [`POST repos/${repository}/check-runs`]: { id: 33 },
      });
      assert.equal(action, failures === 1 ? "rerun" : "failed");
      assert.equal(
        calls.some(({ method }) => method === "POST"),
        failures === 1,
      );
    }
  });

  // Orin F2 and F3 (pli_8fa8c151): ADR-0786 decision 4 tries again on the network or HTTP 5xx,
  // waiting 2 s and then 4 s.
  it("tries a network failure or any HTTP 5xx again, after 2 s and then 4 s", async () => {
    for (const status of [0, 500, 502]) {
      let reads = 0;
      const { action } = await settleWith({
        [`GET repos/${repository}/commits/${head1391}/check-runs`]: () => {
          reads += 1;
          if (reads === 1) throw new GitHubCallError(`status ${status}`, status);
          return { check_runs: [holdRun] };
        },
        [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: { status: "behind" },
      });
      assert.equal(action, "rerun", `status ${status}`);
    }
    const waits = [];
    const { action } = await settleWith(
      {
        [`GET repos/${repository}/commits/${head1391}/check-runs`]: () => {
          throw new GitHubCallError("HTTP 503", 503);
        },
      },
      { sleep: async (ms) => waits.push(ms) },
    );
    assert.equal(action, "failed");
    assert.deepEqual(waits, [2_000, 4_000]);
  });

  // Orin F4 (pli_8fa8c151): a reopened hold that no wait reruns would stay open while the job passes.
  it("fails the step when asking the wait to rerun keeps failing", async () => {
    for (const failures of [1, 3]) {
      let dispatches = 0;
      const { action, logs } = await settleWith({
        [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: { status: "behind" },
        [`POST repos/${repository}/actions/workflows/code-quality-main-moved.yml/dispatches`]:
          () => {
            dispatches += 1;
            if (dispatches <= failures) throw new GitHubCallError("HTTP 502", 502);
            return null;
          },
      });
      assert.equal(action, failures === 1 ? "rerun" : "failed");
      assert.equal(dispatches, failures === 1 ? 2 : 3);
      if (failures === 3) assert.match(logs.at(-1), /^::error::/u);
    }
  });

  it("fails the step and never throws when it cannot read or write", async () => {
    const unreadable = await settleWith({
      [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: () => {
        throw new GitHubCallError("HTTP 502", 502);
      },
    });
    assert.equal(unreadable.action, "unknown");
    assert.equal(
      unreadable.calls.some(({ method }) => method === "PATCH"),
      false,
    );
    // An unreadable base opens the hold again too, and asks for no rerun that could loop.
    assert.deepEqual(
      unreadable.calls.filter(({ method }) => method === "POST").map(({ path }) => path),
      [`repos/${repository}/check-runs`],
    );
    const refused = await settleWith({
      [`GET repos/${repository}/commits/${head1391}/check-runs`]: () => {
        throw new GitHubCallError("HTTP 403", 403);
      },
    });
    assert.equal(refused.action, "failed");
    // A refusal is not tried again.
    assert.equal(refused.calls.length, 1);
    assert.match(refused.logs.at(-1), /^::error::/u);
    const invalid = await settleWith({}, { headSha: "" });
    assert.equal(invalid.action, "failed");
  });

  // #1553 31dcc616b on 899f78f65: run 48105603891 attempt 3 failed its plan with
  // ci_current_merge_conflict, and the hold reopened as "Whether `main` at  contains" and stayed open.
  it("fails the holds of a run whose plan chose no base", async () => {
    const { action, calls, logs } = await settleWith(
      {},
      { testedBase: "", verification: "failure" },
    );
    assert.equal(action, "untested");
    assert.deepEqual(
      calls.map(({ method, path }) => `${method} ${path.split("?")[0]}`),
      [
        `GET repos/${repository}/commits/${head1391}/check-runs`,
        `PATCH repos/${repository}/check-runs/31`,
      ],
    );
    const { body } = calls.at(-1);
    assert.equal(body.conclusion, "failure");
    assert.equal(body.details_url, runUrl);
    assert.match(body.output.summary, new RegExp(`for \`main\` at ${mainSha} fails`, "u"));
    assert.match(body.output.summary, /does not merge cleanly into `main`/u);
    assert.match(logs.at(-1), /^Failed 1 of 1 holds/u);
    // A cancelled one reopens the hold and names that it tested no main, not an empty base.
    const cancelled = await settleWith({}, { testedBase: "", verification: "cancelled" });
    assert.equal(cancelled.action, "unknown");
    const summary = cancelled.calls.find(({ method }) => method === "POST").body.output.summary;
    assert.match(summary, /^This run \(cancelled\) tested this head on no `main`/u);
    assert.doesNotMatch(summary, /at {2}/u);
  });

  it("settles nothing for a run that gave way to a base change", async () => {
    const { action, calls } = await settleWith(
      { [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: { status: "ahead" } },
      { superseded: "base_change" },
    );
    assert.equal(action, "superseded");
    assert.equal(
      calls.some(({ method }) => method !== "GET"),
      false,
    );
  });
});

describe("waiting for a run to end", () => {
  function waitWith(states, holds, path = ".github/workflows/code-quality.yml", routes = {}) {
    let index = 0;
    const { api, calls } = fakeApi({
      [`GET repos/${repository}/actions/runs/501`]: () =>
        prRun({ path, status: states[Math.min(index++, states.length - 1)] }),
      [`GET repos/${repository}/commits/${head1391}/check-runs`]: { check_runs: holds },
      [`POST repos/${repository}/actions/runs/501/rerun`]: null,
      ...routes,
    });
    let clock = 0;
    return {
      calls,
      run: (timeoutMs = 60_000) =>
        wait({
          api,
          repository,
          runId: "501",
          timeoutMs,
          pollMs: 30_000,
          sleep: async (ms) => {
            clock += ms;
          },
          now: () => clock,
          log: quiet,
        }),
    };
  }
  const open = [
    {
      id: 1,
      name: REQUIRED_CHECK,
      status: "in_progress",
      output: { title: MAIN_MOVED_HOLD_TITLE },
    },
  ];

  it("reruns the run once it ends with a hold open", async () => {
    const waiting = waitWith(["queued", "in_progress", "completed"], open);
    assert.equal(await waiting.run(), "rerun");
    assert.equal(waiting.calls.filter(({ method }) => method === "POST").length, 1);
  });

  it("leaves a settled run alone, and accepts a base-change run", async () => {
    const settled = waitWith(["completed"], [{ ...open[0], status: "completed" }]);
    assert.equal(await settled.run(), "settled");
    assert.equal(
      settled.calls.some(({ method }) => method === "POST"),
      false,
    );
    const baseChange = waitWith(
      ["completed"],
      open,
      ".github/workflows/code-quality-base-change.yml",
    );
    assert.equal(await baseChange.run(), "rerun");
  });

  it("does not rerun a run whose pull request a push moved to another head (#1564)", async () => {
    // 2026-12-08: a push moved #1564 from caedbc89a to 7b83c1dd3 at 19:47:27Z. The wait for
    // caedbc89a's run 48143295890 reran it at 19:49:15Z with its hold still open, and the rerun
    // took #1564's Code quality group and cancelled 7b83c1dd3's run 48145932604 at 19:49:18Z.
    const old = "caedbc89a73a1577d39acda8f72190056a278815";
    const current = "7b83c1dd3886dc2cf9e3fa6ec0bf367452cf4367";
    const pullRequest = (sha) => [{ number: 1564, head: { sha } }];
    const runOf = (head, pullRequests) => ({
      [`GET repos/${repository}/actions/runs/501`]: prRun({
        head_sha: head,
        pull_requests: pullRequests,
      }),
      [`GET repos/${repository}/commits/${head}/check-runs`]: { check_runs: open },
    });
    const moved = waitWith(["completed"], open, undefined, runOf(old, pullRequest(current)));
    assert.equal(await moved.run(), "superseded");
    assert.equal(
      moved.calls.some(({ method }) => method !== "GET"),
      false,
    );
    // A run can list more than one pull request, such as one from a fork with the same branch
    // name; it is current while any of them is at its head.
    const another = [{ number: 1499, head: { sha: otherHead } }, ...pullRequest(current)];
    for (const pullRequests of [pullRequest(current), another, []]) {
      const kept = waitWith(["completed"], open, undefined, runOf(current, pullRequests));
      assert.equal(await kept.run(), "rerun");
    }
  });

  it("fails the holds of a run GitHub will not run again, so they wait for a push", async () => {
    // A run older than GitHub's rerun window is refused; an open hold would block forever (Orin).
    const refused = waitWith(["completed"], open, undefined, {
      [`POST repos/${repository}/actions/runs/501/rerun`]: () => {
        throw new GitHubCallError("HTTP 403", 403);
      },
      [`PATCH repos/${repository}/check-runs/1`]: {},
    });
    assert.equal(await refused.run(), "refused");
    const [patched] = refused.calls.filter(({ method }) => method === "PATCH");
    assert.deepEqual(
      [patched.body.status, patched.body.conclusion, patched.body.output.title],
      ["completed", "failure", MAIN_MOVED_HOLD_TITLE],
    );
    assert.match(patched.body.output.summary, /Push to this pull request/u);
  });

  it("keeps waiting when the rerun is refused because the run already runs again", async () => {
    let refusals = 1;
    const elsewhere = waitWith(["completed", "in_progress", "completed"], open, undefined, {
      [`POST repos/${repository}/actions/runs/501/rerun`]: () => {
        if (refusals-- > 0) throw new GitHubCallError("HTTP 403", 403);
        return null;
      },
    });
    assert.equal(await elsewhere.run(), "rerun");
    assert.equal(
      elsewhere.calls.some(({ method }) => method === "PATCH"),
      false,
    );
  });

  it("stops at the release reserve instead of failing the holds", async () => {
    const spent = waitWith(["completed"], open, undefined, {
      [`POST repos/${repository}/actions/runs/501/rerun`]: () => {
        throw new BudgetSpentError("spent");
      },
    });
    await assert.rejects(spent.run(), BudgetSpentError);
    assert.equal(
      spent.calls.some(({ method }) => method === "PATCH"),
      false,
    );
  });

  it("fails on a run it may not rerun, an invalid id, or a run that never ends", async () => {
    await assert.rejects(
      waitWith(["completed"], open, ".github/workflows/release.yml").run(),
      /ci_main_moved_run_unexpected/u,
    );
    await assert.rejects(
      waitWith(["in_progress"], open).run(60_000),
      /ci_main_moved_wait_timeout/u,
    );
    await assert.rejects(
      wait({ api: fakeApi({}).api, repository, runId: "0", log: quiet }),
      /ci_main_moved_run_invalid/u,
    );
  });
});

describe("GitHub calls", () => {
  it("sends the method and body, reports a refusal, and stops at its limit", async () => {
    const seen = [];
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        seen.push({
          method: request.method,
          url: request.url,
          body,
          auth: request.headers.authorization,
        });
        if (request.url.startsWith("/refused")) response.writeHead(403).end("{}");
        else if (request.method === "POST") response.writeHead(204).end();
        else response.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
      });
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    try {
      const api = githubApi({
        token: "t",
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        limit: 3,
      });
      assert.deepEqual(await api("read"), { ok: true });
      assert.equal(await api("write", { method: "POST", body: { a: 1 } }), null);
      await assert.rejects(
        api("refused"),
        (error) => error instanceof GitHubCallError && error.status === 403,
      );
      await assert.rejects(api("more"), BudgetSpentError);
      assert.deepEqual(
        seen.map(({ method, url, body, auth }) => [method, url, body, auth]),
        [
          ["GET", "/read", "", "Bearer t"],
          ["POST", "/write", '{"a":1}', "Bearer t"],
          ["GET", "/refused", "", "Bearer t"],
        ],
      );
    } finally {
      await new Promise((done) => server.close(done));
    }
  });

  it("makes the dispatched wait stop at the release reserve", async () => {
    // A wait polls for up to an hour; at the reserve it spends nothing but the budget read (Orin).
    const seen = [];
    const server = createServer((request, response) => {
      seen.push(request.url);
      response.setHeader("content-type", "application/json");
      if (request.url.endsWith("/rate_limit"))
        response.end(JSON.stringify({ resources: { core: { remaining: 250, limit: 1000 } } }));
      else response.end(JSON.stringify(prRun({ status: "in_progress" })));
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    let child;
    try {
      const script = resolve(import.meta.dirname, "../ci-main-moved.mjs");
      child = spawn(process.execPath, [script, "wait"], {
        env: {
          ...process.env,
          GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
          GITHUB_REPOSITORY: repository,
          GH_TOKEN: "t",
          RUN_ID: "501",
        },
        stdio: "ignore",
      });
      // A wait that ignores the reserve polls on; it must have ended long before 10 seconds.
      const code = await new Promise((done) => {
        child.on("exit", done);
        setTimeout(() => done("running"), 10_000).unref();
      });
      assert.equal(code, 1, `wait made ${seen.length} calls: ${seen.join(", ")}`);
      assert.deepEqual(seen, ["/rate_limit"]);
    } finally {
      child?.kill();
      await new Promise((done) => server.close(done));
    }
  });

  // Orin F1 (pli_8fa8c151): only the process exit code fails the job's own check run, so the
  // settle step is run as the workflow runs it, not only through settle().
  // A base-change run publishes the job's verdict output as the required check, so the step also
  // reports a hold it left open: a pass published over it would be newest and admit the merge.
  it("fails the settle step's process only when the holds cannot be settled", async () => {
    async function settleProcess(
      holdsStatus,
      { holds = [], compare = "ahead", testedBase = "d".repeat(40), verification = "success" } = {},
    ) {
      const seen = [];
      const server = createServer((request, response) => {
        const route = `${request.method} ${request.url.split("?")[0]}`;
        seen.push(route);
        const reply = (status, body) =>
          response.writeHead(status, { "content-type": "application/json" }).end(body);
        if (request.url.includes("/check-runs?"))
          reply(holdsStatus, JSON.stringify({ check_runs: holds }));
        else if (route.startsWith("GET ") && route.includes("/compare/"))
          reply(200, JSON.stringify({ status: compare }));
        else if (route.startsWith("POST ") && route.endsWith("/check-runs")) reply(201, "{}");
        else if (route.startsWith("PATCH ") && route.includes("/check-runs/")) reply(200, "{}");
        else if (route.endsWith("/dispatches")) response.writeHead(204).end();
        else reply(404, "{}");
      });
      await new Promise((done) => server.listen(0, "127.0.0.1", done));
      const directory = await mkdtemp(join(tmpdir(), "settle-output-"));
      const outputFile = join(directory, "output");
      let child;
      try {
        child = spawn(
          process.execPath,
          [resolve(import.meta.dirname, "../ci-main-moved.mjs"), "settle"],
          {
            env: {
              ...process.env,
              GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
              GITHUB_REPOSITORY: repository,
              GITHUB_RUN_ID: "77",
              GH_TOKEN: "t",
              HEAD_SHA: head1391,
              TESTED_BASE: testedBase,
              VERIFICATION: verification,
              SUPERSEDED: "",
              RUN_URL: runUrl,
              GITHUB_OUTPUT: outputFile,
            },
            stdio: ["ignore", "pipe", "ignore"],
          },
        );
        let stdout = "";
        child.stdout.on("data", (chunk) => (stdout += chunk));
        const code = await new Promise((done) => {
          child.on("close", done);
          setTimeout(() => done("running"), 10_000).unref();
        });
        const output = await readFile(outputFile, "utf8").catch(() => "");
        return { code, seen, stdout, output };
      } finally {
        child?.kill();
        await new Promise((done) => server.close(done));
        await rm(directory, { recursive: true, force: true });
      }
    }
    const holdsPath = `GET /repos/${repository}/commits/${head1391}/check-runs`;
    const openHoldPath = `POST /repos/${repository}/check-runs`;
    const hold = (externalId) => ({
      id: 31,
      name: REQUIRED_CHECK,
      status: "in_progress",
      external_id: externalId,
      output: { title: MAIN_MOVED_HOLD_TITLE },
    });
    const mainSha = "c".repeat(40);
    const comparePath = `GET /repos/${repository}/compare/${mainSha}...${"d".repeat(40)}`;
    // A refusal is not tried again, so the step fails at once and names why.
    const refused = await settleProcess(403);
    assert.equal(refused.code, 1);
    assert.deepEqual(refused.seen, [holdsPath]);
    assert.match(refused.stdout, /^::error::Holds on [0-9a-f]{40} were not settled/mu);
    // A head with no hold passes, and settle spends no call on the budget.
    const unheld = await settleProcess(200);
    assert.equal(unheld.code, 0, unheld.stdout);
    assert.deepEqual(unheld.seen, [holdsPath]);
    assert.equal(unheld.output, "");
    // A hold the tested base covers is settled and leaves nothing open.
    const settled = await settleProcess(200, { holds: [hold(mainSha)] });
    assert.equal(settled.code, 0, settled.stdout);
    assert.deepEqual(settled.seen, [
      holdsPath,
      comparePath,
      `PATCH /repos/${repository}/check-runs/31`,
    ]);
    assert.equal(settled.output, "");
    // A hold for a main the base lacks is opened again and the run asked to rerun: it stays open.
    const behind = await settleProcess(200, { holds: [hold(mainSha)], compare: "behind" });
    assert.equal(behind.code, 0, behind.stdout);
    assert.deepEqual(behind.seen, [
      holdsPath,
      comparePath,
      openHoldPath,
      `POST /repos/${repository}/actions/workflows/code-quality-main-moved.yml/dispatches`,
    ]);
    assert.equal(behind.output, "hold-open=true\n");
    // A hold whose main commit is unreadable is opened again too, and nothing reruns it.
    const unknown = await settleProcess(200, { holds: [hold("not-a-commit")] });
    assert.equal(unknown.code, 0, unknown.stdout);
    assert.deepEqual(unknown.seen, [holdsPath, openHoldPath]);
    assert.equal(unknown.output, "hold-open=true\n");
    // A failed run whose plan chose no base (#1553: ci_current_merge_conflict) fails its hold and
    // leaves nothing open; the job's own check run fails with the run.
    const conflict = await settleProcess(200, {
      holds: [hold(mainSha)],
      testedBase: "",
      verification: "failure",
    });
    assert.equal(conflict.code, 0, conflict.stdout);
    assert.deepEqual(conflict.seen, [holdsPath, `PATCH /repos/${repository}/check-runs/31`]);
    assert.equal(conflict.output, "");
    // A cancelled run without a base gave no verdict: the hold opens again for a later run.
    const cancelled = await settleProcess(200, {
      holds: [hold(mainSha)],
      testedBase: "",
      verification: "cancelled",
    });
    assert.equal(cancelled.code, 0, cancelled.stdout);
    assert.deepEqual(cancelled.seen, [holdsPath, openHoldPath]);
    assert.equal(cancelled.output, "hold-open=true\n");
  });
});

describe("workflow wiring", () => {
  const read = async (name) =>
    parse(await readFile(resolve(repositoryRoot, ".github/workflows", name), "utf8"));

  it("holds on every push to main and waits only when dispatched with a run", async () => {
    const workflow = await read("code-quality-main-moved.yml");
    assert.deepEqual(workflow.on.push, { branches: ["main"] });
    assert.equal(workflow.on.workflow_dispatch.inputs.run_id.required, true);
    // Each push holds what its own change touches, so no push cancels another.
    assert.equal(workflow.concurrency, undefined);
    assert.deepEqual(workflow.permissions, { contents: "read" });
    const { hold: holdJob, wait: waitJob } = workflow.jobs;
    assert.equal(holdJob.if, "github.event_name == 'push'");
    assert.deepEqual(holdJob.permissions, {
      contents: "read",
      actions: "write",
      checks: "write",
      "pull-requests": "read",
    });
    const holdStep = holdJob.steps.at(-1);
    assert.equal(holdStep.run, "node scripts/quality/ci-main-moved.mjs hold");
    assert.deepEqual(holdStep.env, {
      GH_TOKEN: "${{ github.token }}",
      BEFORE: "${{ github.event.before }}",
      AFTER: "${{ github.sha }}",
    });
    assert.equal(waitJob.if, "github.event_name == 'workflow_dispatch'");
    assert.deepEqual(waitJob.concurrency, {
      group: "main-moved-wait-${{ inputs.run_id }}",
      "cancel-in-progress": false,
    });
    assert.equal(waitJob.steps.at(-1).run, "node scripts/quality/ci-main-moved.mjs wait");
    assert.equal(waitJob.steps.at(-1).env.RUN_ID, "${{ inputs.run_id }}");
    // The wait may last an hour, inside the job's timeout.
    assert.ok(waitJob["timeout-minutes"] > 60);
    for (const job of [holdJob, waitJob])
      assert.equal(job.steps[0].with["persist-credentials"], false);
  });

  it("settles in the verification job after its verdict, with what the plan tested", async () => {
    const { verification } = (await read("code-quality.yml")).jobs;
    assert.deepEqual(verification.permissions, {
      contents: "read",
      actions: "write",
      checks: "write",
    });
    const step = verification.steps.find(({ name }) => name === SETTLE_STEP);
    assert.equal(step.if, "always() && github.event_name == 'pull_request'");
    assert.equal(step.run, "node scripts/quality/ci-main-moved.mjs settle");
    assert.equal(step["continue-on-error"], undefined);
    assert.deepEqual(
      [step.env.HEAD_SHA, step.env.TESTED_BASE, step.env.VERIFICATION, step.env.SUPERSEDED],
      [
        "${{ github.event.pull_request.head.sha }}",
        "${{ needs.plan.outputs.testedBase }}",
        "${{ steps.outcome.outputs.result }}",
        "${{ steps.disposition.outputs.superseded-by }}",
      ],
    );
    const index = (test) => verification.steps.findIndex(test);
    assert.ok(index(({ id }) => id === "outcome") < index(({ name }) => name === SETTLE_STEP));
    // The base-change caller publishes this output as the required check: a settle step that
    // failed or left a hold open must not reach it as a pass.
    assert.equal(step.id, "settle");
    assert.equal(
      verification.outputs.result,
      "${{ (steps.settle.outcome == 'failure' && 'failure') || (steps.settle.outputs.hold-open == 'true' && 'held') || steps.outcome.outputs.result }}",
    );
  });
});
