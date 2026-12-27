import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { GitHubCallError, STATUS_DESCRIPTION_LIMIT } from "../lib/ci-github-rest.mjs";
import { REQUIRED_CHECK } from "../lib/ci-main-moved.mjs";
import { landingGitHub } from "../lib/landing-github.mjs";
import { LANDING_CONTEXT, queueOf, requestDescription } from "../lib/landing-queue.mjs";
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
  const asked = { state: "PENDING", description: requestDescription({ review, limit: 3 }) };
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

  it("keeps the heads that ask, with what a landing needs of each", async () => {
    const { requests, landings } = await queueFrom([
      node(1, { statuses: { [LANDING_CONTEXT]: asked } }),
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
        mergeState: "BLOCKED",
        status: asked,
        review,
        limit: 3,
      },
    ]);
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
  it("tells joined, contained and conflicting heads apart", async () => {
    const joinOn = (answer) =>
      adapter({ "POST merges": answer }).github.join("landing/1-a", sha(1), "Merge");
    assert.deepEqual(await joinOn({ sha: sha(2) }), { outcome: "joined" });
    // GitHub answers 204 without a body when the branch holds the head already.
    assert.deepEqual(await joinOn(null), { outcome: "contained" });
    assert.deepEqual(await joinOn(409), { outcome: "conflicts" });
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
    const { github, calls } = merging({ merged: true });
    assert.equal(await github.merge(9, sha(1)), true);
    assert.deepEqual(calls[0].body, { sha: sha(1), merge_method: "merge" });
    for (const status of [405, 409])
      assert.equal(await merging(status).github.merge(9, sha(1)), false);
    await assert.rejects(merging(500).github.merge(9, sha(1)), /HTTP 500/u);
  });

  it("closes the pull request and its branch, also when the branch is gone", async () => {
    const { github, calls } = adapter({
      "PATCH pulls/9": {},
      "DELETE git/refs/heads/landing/1-a": 422,
    });
    await github.close(9, "landing/1-a");
    assert.deepEqual(
      calls.map(({ call }) => call),
      ["PATCH pulls/9", "DELETE git/refs/heads/landing/1-a"],
    );
    assert.deepEqual(calls[0].body, { state: "closed" });
  });

  it("keeps a status within the length GitHub takes", async () => {
    const { github, calls } = adapter({ [`POST statuses/${sha(1)}`]: {} });
    await github.writeStatus(sha(1), "failure", "x".repeat(300));
    assert.equal(calls[0].body.description.length, STATUS_DESCRIPTION_LIMIT);
    assert.equal(calls[0].body.context, LANDING_CONTEXT);
  });

  it("reads the newest run and the landing status of a head", async () => {
    const { github } = adapter({
      [`GET actions/workflows/code-quality.yml/runs?event=pull_request&head_sha=${sha(1)}&per_page=20`]:
        { workflow_runs: [{ id: 5 }, { id: 7 }, { id: 6 }] },
      [`GET commits/${sha(1)}/status?per_page=100`]: {
        statuses: [{ context: "other" }, { context: LANDING_CONTEXT, state: "pending" }],
      },
      [`GET commits/${sha(2)}/status?per_page=100`]: { statuses: [] },
    });
    assert.equal((await github.newestRun(sha(1))).id, 7);
    assert.equal((await github.landingStatus(sha(1))).state, "pending");
    assert.equal(await github.landingStatus(sha(2)), null);
  });

  it("says of a cancelled run whether a job other than the required check failed", async () => {
    const newestOf = (jobs) =>
      adapter({
        [`GET actions/workflows/code-quality.yml/runs?event=pull_request&head_sha=${sha(1)}&per_page=20`]:
          { workflow_runs: [{ id: 7, conclusion: CANCELLED_RUN }] },
        "GET actions/runs/7/jobs?per_page=100&page=1": jobs,
      }).github.newestRun(sha(1));
    const verification = { name: REQUIRED_CHECK, conclusion: "failure" };
    const shard = (conclusion) => ({ name: "Tests (shard 1/6)", conclusion });
    const stopped = await newestOf({ jobs: [shard("cancelled"), verification] });
    assert.deepEqual(stopped, { id: 7, conclusion: CANCELLED_RUN, jobFailed: false });
    assert.equal((await newestOf({ jobs: [shard("failure"), verification] })).jobFailed, true);
    // Unread jobs blame no head: the step fails and the next one reads them again.
    await assert.rejects(newestOf(502), GitHubCallError);
  });
});
