import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { GitHubCallError, STATUS_DESCRIPTION_LIMIT } from "../lib/ci-github-rest.mjs";
import { REQUIRED_CHECK } from "../lib/ci-main-moved.mjs";
import { landingGitHub } from "../lib/landing-github.mjs";
import {
  LANDING_CONTEXT,
  URGENT_CONTEXT,
  queueOf,
  requestDescription,
  urgentDescription,
} from "../lib/landing-queue.mjs";
import { CANCELLED_RUN } from "../lib/landing-verdict.mjs";
import { pullRequestTimelines } from "./fixtures/github-pull-request-timelines.mjs";

const repository = "kimjh96/lervo";
const review = `pli_${"b".repeat(24)}`;
const sha = (digit) => String(digit).repeat(40);

/** The adapter over `answers`, by `METHOD path`; a status number is a refusal. */
function adapter(answers) {
  const calls = [];
  const api = async (path, { method = "GET", body } = {}) => {
    calls.push({ call: `${method} ${path.replace(`repos/${repository}/`, "")}`, body });
    const answer = answers[calls.at(-1).call];
    if (answer === undefined) throw new Error(`no answer: ${calls.at(-1).call}`);
    if (typeof answer === "number") throw new GitHubCallError(`HTTP ${answer}`, answer);
    return typeof answer === "function" ? answer({ body }) : answer;
  };
  return { github: landingGitHub({ api, repository }), calls };
}

describe("reading the queue", () => {
  const asked = {
    state: "PENDING",
    description: requestDescription({ review, limit: 3 }),
    targetUrl: null,
    createdAt: "2026-12-29T01:27:38Z",
  };
  const urgency = { state: "SUCCESS", description: urgentDescription(review) };
  const node = (number, extra = {}) => ({
    number,
    title: `fix: ${number}`,
    isDraft: false,
    isCrossRepository: false,
    headRefName: `noel/${number}`,
    headRefOid: sha(number % 10),
    mergeStateStatus: "BLOCKED",
    ...extra,
  });
  const queueFrom = async (nodes) =>
    queueOf(
      await adapter({ "POST graphql": pullRequestTimelines(nodes) }).github.openPullRequests(),
    );

  it("tells a head whose Code quality goes on from one whose checks ended", async () => {
    const suite = (status, file) => ({
      status,
      workflowRun: file && { workflow: { resourcePath: `/o/r/actions/workflows/${file}` } },
    });
    const statuses = { [LANDING_CONTEXT]: asked };
    const { requests } = await queueFrom([
      node(1, { statuses, checkSuites: [suite("IN_PROGRESS", "code-quality.yml")] }),
      node(2, {
        statuses,
        // Apps that check nothing here leave a suite queued for ever.
        checkSuites: [
          suite("QUEUED", null),
          suite("QUEUED", "ade-review.yml"),
          suite("COMPLETED", "code-quality.yml"),
        ],
      }),
    ]);
    assert.deepEqual(
      requests.map(({ checking }) => checking),
      [true, false],
    );
  });

  it("keeps the heads that ask, with what a landing needs of each", async () => {
    const { requests, landings } = await queueFrom([
      node(1, {
        statuses: { [LANDING_CONTEXT]: asked, [URGENT_CONTEXT]: urgency },
        messageHeadline: "chore(cli): prepare release",
        author: { name: "lervo-release[bot]" },
      }),
      node(2),
      node(3, { statuses: { other: "PENDING" } }),
      node(4, { statuses: { [LANDING_CONTEXT]: { ...asked, state: "FAILURE" } } }),
      node(5, { statuses: { [LANDING_CONTEXT]: asked }, isDraft: true }),
      node(6, { statuses: { [LANDING_CONTEXT]: asked }, baseRefName: "other" }),
    ]);
    assert.deepEqual(landings, []);
    assert.deepEqual(requests, [
      {
        number: 1,
        title: "fix: 1",
        head: sha(1),
        branch: "noel/1",
        draft: false,
        fork: false,
        tip: { author: "lervo-release[bot]", subject: "chore(cli): prepare release" },
        mergeState: "BLOCKED",
        status: asked,
        urgency,
        checking: false,
        review,
        limit: 3,
        askedAt: asked.createdAt,
        urgent: true,
      },
    ]);
  });

  it("reads the newest commit of one head as it reads those of the queue", async () => {
    const message = "chore(ade): prepare release\n\nCo-Authored-By: x";
    const commit = { author: { name: "lervo-release[bot]" }, message };
    const { github } = adapter({ [`GET commits/${sha(1)}`]: { commit } });
    assert.deepEqual(await github.tip(sha(1)), {
      author: "lervo-release[bot]",
      subject: "chore(ade): prepare release",
    });
  });

  it("lists the open landings oldest first, and takes none from a fork", async () => {
    const { landings } = await queueFrom([
      node(9, { headRefName: "landing/2-b" }),
      node(8, { headRefName: "landing/1-a", mergeStateStatus: "CLEAN" }),
      node(7, { headRefName: "landing/0-x", isCrossRepository: true }),
    ]);
    assert.deepEqual(
      landings.map(({ number, mergeState }) => [number, mergeState]),
      [
        [8, "CLEAN"],
        [9, "BLOCKED"],
      ],
    );
  });

  it("fails with its own code when the list could not be read", async () => {
    const { github } = adapter({ "POST graphql": { errors: [{ message: "timeout" }] } });
    await assert.rejects(github.openPullRequests(), /landing_queue_unread: timeout/u);
  });
});

describe("building and merging a landing", () => {
  // `landing-git-merge.test.mjs` covers a head GitHub calls a conflict.
  it("tells joined and contained heads apart", async () => {
    const joinOn = (answer) =>
      adapter({ "POST merges": answer }).github.join("landing/1-a", sha(1), "Merge");
    assert.deepEqual(await joinOn({ sha: sha(2) }), { outcome: "joined" });
    // GitHub answers 204 without a body when the branch holds the head already.
    assert.deepEqual(await joinOn(null), { outcome: "contained" });
  });

  it("tells a merge that the login may not write a workflow file for from any other refusal", async () => {
    // The merges API answers 409, as for a conflict; the calls of Git's own merge answer 403.
    for (const status of [409, 403]) {
      const merges = () => {
        throw new GitHubCallError(`HTTP ${status}`, status, { workflowText: true });
      };
      const { github, calls } = adapter({ "POST merges": merges });
      assert.deepEqual(await github.join("landing/1-a", sha(1), "Merge"), {
        outcome: "workflow_text",
      });
      assert.equal(calls.length, 1);
    }
  });

  it("calls a head refused only while GitHub still answers for the branch", async () => {
    const branch = "GET git/ref/heads/landing/1-a";
    const joinOn = (answers) => adapter(answers).github.join("landing/1-a", sha(1), "Merge");
    for (const status of [403, 404, 422])
      assert.deepEqual(await joinOn({ "POST merges": status, [branch]: {} }), {
        outcome: "refused",
        status,
      });
    // The branch is gone, the login is refused everywhere, or GitHub is down: not the head's doing.
    await assert.rejects(joinOn({ "POST merges": 404, [branch]: 404 }), /HTTP 404 *$/u);
    await assert.rejects(joinOn({ "POST merges": 403, [branch]: 403 }), /HTTP 403/u);
    for (const status of [0, 429, 502])
      await assert.rejects(joinOn({ "POST merges": status }), new RegExp(`HTTP ${status}`, "u"));
    const limited = () => {
      throw new GitHubCallError("HTTP 403", 403, { rateLimited: true });
    };
    await assert.rejects(joinOn({ "POST merges": limited, [branch]: {} }), /HTTP 403/u);
    let calls = 0;
    const once = () => {
      calls += 1;
      if (calls === 1) throw new GitHubCallError("HTTP 404", 404);
      return { sha: sha(2) };
    };
    assert.deepEqual(await joinOn({ "POST merges": once, [branch]: {} }), { outcome: "joined" });
  });

  it("starts a run again, and tells a refusal from a failed call", async () => {
    const rerun = (answer) => adapter({ "POST actions/runs/5/rerun": answer }).github.rerun(5);
    assert.equal(await rerun({}), true);
    assert.equal(await rerun(403), false);
    await assert.rejects(rerun(502), /HTTP 502/u);
  });

  it("merges exactly the verified head, and reports a refusal", async () => {
    const merging = (answer) => adapter({ "PUT pulls/9/merge": answer });
    const { github, calls } = merging({ merged: true, sha: sha(2) });
    assert.deepEqual(await github.merge(9, sha(1)), { refused: null, commit: sha(2) });
    assert.deepEqual(calls[0].body, { sha: sha(1), merge_method: "merge" });
    for (const status of [403, 405, 409]) {
      const { refused } = await merging(status).github.merge(9, sha(1));
      assert.equal(refused.status, status);
      assert.match(refused.cause, new RegExp(`HTTP ${status}`, "u"));
    }
    await assert.rejects(merging(500).github.merge(9, sha(1)), /HTTP 500/u);
  });

  const runsOf = (digit) =>
    `GET actions/workflows/code-quality.yml/runs?event=pull_request&head_sha=${sha(digit)}&per_page=20`;
  const checksOf = (digit) => runsOf(digit).replace("pull_request", "workflow_dispatch");
  /** A run of the landing's check, as GitHub lists it. */
  const check = (id, status) => ({
    ...{ id, status },
    ...{ event: "workflow_dispatch", head_branch: "landing/1-a" },
  });

  it("closes the pull request, its branch, and its checks, also when some are gone", async () => {
    const { github, calls } = adapter({
      "PATCH pulls/9": {},
      "DELETE git/refs/heads/landing/1-a": 422,
      [checksOf(1)]: {
        workflow_runs: [check(7, "in_progress"), check(6, "queued"), check(5, "completed")],
      },
      "POST actions/runs/7/cancel": 409,
      "POST actions/runs/6/cancel": {},
    });
    await github.close({ number: 9, branch: "landing/1-a", head: sha(1) });
    assert.deepEqual(
      calls.map(({ call }) => call),
      [
        "PATCH pulls/9",
        "DELETE git/refs/heads/landing/1-a",
        checksOf(1),
        "POST actions/runs/7/cancel",
        "POST actions/runs/6/cancel",
      ],
    );
    assert.deepEqual(calls[0].body, { state: "closed" });
  });

  it("fails when a run could not be cancelled for another reason than that it ended", async () => {
    const { github } = adapter({
      "PATCH pulls/9": {},
      "DELETE git/refs/heads/landing/1-a": {},
      [checksOf(1)]: { workflow_runs: [check(7, "in_progress")] },
      "POST actions/runs/7/cancel": 403,
    });
    const closing = github.close({ number: 9, branch: "landing/1-a", head: sha(1) });
    await assert.rejects(
      closing,
      (error) => error instanceof GitHubCallError && error.status === 403,
    );
  });

  it("starts the check of a landing once GitHub lists it, and reads only that check", async () => {
    let listed = 0;
    const { github, calls } = adapter({
      "POST pulls": { number: 9, head: { sha: sha(1) } },
      "POST actions/workflows/code-quality.yml/dispatches": null,
      [checksOf(1)]: () => ({
        workflow_runs: (listed += 1) < 3 ? [] : [check(7, "completed")],
      }),
    });
    const branch = "landing/1-a";
    const head = await github.open({ branch, title: "t", body: "b" });
    let pauses = 0;
    const sleep = async () => (pauses += 1);
    await github.startCheck({ branch, head, main: sha(2), sleep });
    assert.equal(pauses, 2);
    const started = calls.filter(({ call }) => call.endsWith("/dispatches"));
    assert.deepEqual(
      started.map(({ body }) => body),
      [{ ref: branch, inputs: { base_sha: sha(2) } }],
    );
    // GitHub also lists a pull request run that it never starts, which the Actions token opened.
    assert.equal((await github.newestCheck(head)).id, 7);
  });

  it("says so when GitHub takes the start of a check and never lists it", async () => {
    const { github } = adapter({
      "POST actions/workflows/code-quality.yml/dispatches": null,
      [checksOf(1)]: { workflow_runs: [] },
    });
    const landing = { branch: "landing/1-a", head: sha(1), main: sha(2) };
    await assert.rejects(
      github.startCheck({ ...landing, sleep: async () => {} }),
      (error) =>
        error instanceof GitHubCallError && error.message.startsWith("dispatched_run_unlisted: "),
    );
  });

  it("starts the landing step on main, and reads its newest runs", async () => {
    const { github, calls } = adapter({
      "POST actions/workflows/landing.yml/dispatches": null,
      "GET actions/workflows/landing.yml/runs?branch=main&per_page=10": { workflow_runs: [1] },
    });
    await github.startStep();
    assert.deepEqual(calls[0].body, { ref: "main" });
    assert.deepEqual(await github.stepRuns(), [1]);
  });

  it("reads the newest checks of main, a push's and a dispatched one", async () => {
    const runs = [
      { id: 9, event: "schedule", head_branch: "main" },
      { id: 8, event: "workflow_dispatch", head_branch: "main" },
      { id: 7, event: "push", head_branch: "main" },
    ];
    const main = { head_branch: "main", repository_id: 1, head_repository_id: 1 };
    const name = "lervo-ci-main-whole";
    const { github } = adapter({
      "GET actions/workflows/code-quality.yml/runs?branch=main&per_page=100": {
        workflow_runs: runs,
      },
      [`GET actions/artifacts?name=${name}&per_page=100`]: {
        artifacts: [{ name, workflow_run: { ...main, id: 7 } }],
      },
    });
    // Only run 7 passed the whole suite, so only its pass clears `main` (ADR-1187).
    assert.deepEqual(await github.mainRuns(), [
      { ...runs[1], whole: false },
      { ...runs[2], whole: true },
    ]);
  });

  it("creates a branch once, and hides no other refusal", async () => {
    const branch = "GET git/ref/heads/landing/1-a";
    const creating = (answers) => adapter(answers).github.createBranch("landing/1-a", sha(1));
    assert.equal(await creating({ "POST git/refs": {} }), true);
    assert.equal(await creating({ "POST git/refs": 422, [branch]: {} }), false);
    await assert.rejects(creating({ "POST git/refs": 422, [branch]: 404 }), GitHubCallError);
    await assert.rejects(creating({ "POST git/refs": 403 }), /HTTP 403/u);
  });

  it("keeps a status within the length GitHub takes", async () => {
    const { github, calls } = adapter({ [`POST statuses/${sha(1)}`]: {} });
    await github.writeStatus(sha(1), "failure", "x".repeat(300));
    assert.equal(calls[0].body.description.length, STATUS_DESCRIPTION_LIMIT);
    assert.equal(calls[0].body.context, LANDING_CONTEXT);
    assert.ok(!("target_url" in calls[0].body));
    await github.writeStatus(sha(1), "pending", "x", github.pullRequestUrl(7));
    assert.equal(calls[1].body.target_url, `https://github.com/${repository}/pull/7`);
  });

  it("reads the statuses of a head newest first, and the next page only when it is asked for", async () => {
    const page = (number) => `GET commits/${sha(1)}/statuses?per_page=100&page=${number}`;
    const landing = (state, url) => ({ context: LANDING_CONTEXT, state, target_url: url });
    const { github, calls } = adapter({
      [page(1)]: [landing("pending", "run/1"), ...Array(99).fill({ context: "other" })],
      [page(2)]: [landing("error", null)],
    });
    const statuses = github.landingStatuses(sha(1));
    const { value } = await statuses.next();
    assert.deepEqual([value.state, value.targetUrl, calls.length], ["pending", "run/1", 1]);
    const rest = await Array.fromAsync(statuses);
    assert.deepEqual([rest.map(({ state }) => state), calls.length], [["error"], 2]);
  });

  it("reads the newest run and the landing status of a head", async () => {
    const { github } = adapter({
      [`GET actions/workflows/code-quality.yml/runs?event=pull_request&head_sha=${sha(1)}&per_page=20`]:
        { workflow_runs: [5, 7, 6].map((id) => ({ id, status: "completed" })) },
      [`GET commits/${sha(1)}/status?per_page=100`]: {
        statuses: [{ context: "other" }, { context: LANDING_CONTEXT, state: "pending" }],
      },
      [`GET commits/${sha(2)}/status?per_page=100`]: { statuses: [] },
    });
    assert.equal((await github.newestRun(sha(1))).id, 7);
    assert.equal((await github.landingStatus(sha(1))).state, "pending");
    assert.equal(await github.landingStatus(sha(2)), null);
  });

  /** What the adapter says of a run in `state` whose second attempt has `jobs`. */
  const newestOf = (state, jobs, annotations = {}) => {
    const { github, calls } = adapter({
      [runsOf(1)]: { workflow_runs: [{ id: 7, run_attempt: 2, ...state }] },
      "GET actions/runs/7/attempts/2/jobs?per_page=100&page=1": jobs,
      ...annotations,
    });
    return github.newestRun(sha(1)).then((run) => ({ ...run, calls: calls.length }));
  };
  const goingOn = { status: "in_progress", conclusion: null };
  const stoppedRun = { status: "completed", conclusion: CANCELLED_RUN };
  const job = (name, conclusion, extra) => ({ name, conclusion, steps: [{}], ...extra });

  it("says whether a job the required check needs failed, before the run ends too", async () => {
    const verification = job(REQUIRED_CHECK, "failure");
    for (const state of [goingOn, stoppedRun]) {
      const optional = [verification, job("Test reuse shadow", "failure"), job("ADE checks", null)];
      assert.equal((await newestOf(state, { jobs: optional })).jobFailed, false);
      for (const tests of ["Tests (shard 1/6)", "Tests without a proof (shard 1/2)"]) {
        const failed = [verification, job(tests, "failure")];
        assert.equal((await newestOf(state, { jobs: failed })).jobFailed, true);
      }
      // Unread jobs blame no head: the step fails and the next one reads them again.
      await assert.rejects(newestOf(state, 502), GitHubCallError);
    }
    assert.equal((await newestOf({ status: "completed", conclusion: "failure" }, 502)).calls, 1);
  });

  it("tells a job its time limit ended from one that was cancelled", async () => {
    const cancelled = { message: "The operation was canceled." };
    const limit = "The job has exceeded the maximum execution time of 15m0s";
    const jobs = {
      jobs: [
        job("ADE conversation", "cancelled", { id: 1 }),
        job("Tests (shard 1/6)", "cancelled", { id: 2, steps: [] }),
      ],
    };
    const read = "GET check-runs/1/annotations";
    const cut = await newestOf(goingOn, jobs, { [read]: [cancelled, { message: limit }] });
    assert.deepEqual([cut.jobFailed, cut.timedOutJob], [false, "ADE conversation"]);
    assert.equal((await newestOf(stoppedRun, jobs, { [read]: [cancelled] })).timedOutJob, null);
  });
});

describe("what a run left out (ADR-1215)", () => {
  const leftOut = (...names) =>
    adapter({
      "GET actions/runs/7/attempts/2/jobs?per_page=100&page=1": {
        jobs: names.map((name) => ({ name })),
      },
    }).github.leftProvenOut({ id: 7, run_attempt: 2 });
  it("is told by the names of the shards of its newest attempt", async () => {
    assert.equal(await leftOut("Plan verification", "Tests without a proof (shard 1/2)"), true);
    assert.equal(await leftOut("Plan verification", "Tests (shard 1/6)"), false);
  });
});
