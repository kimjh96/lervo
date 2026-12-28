import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { describe, it } from "vitest";
import { parse } from "yaml";

import { settle, sweep } from "../ci-main-moved.mjs";
import { BudgetSpentError, GitHubCallError } from "../lib/ci-github-rest.mjs";
import { MAIN_MOVED_HOLD_TITLE, REQUIRED_CHECK, holdText } from "../lib/ci-main-moved.mjs";
import { pullRequestTimelines } from "./fixtures/github-pull-request-timelines.mjs";

// #2494 on 2026-12-26: 816f618b8 passed at 09:09:01Z on an older main, attempt 2 of run 51920088816
// planned until 09:11:25Z, and f379cc67d landed at 09:17:26Z and held it at 09:27:11Z.
const repository = "kimjh96/lervo";
const repo = `repos/${repository}`;
const head = "816f618b8c2aa0c2fc9dea0241acdff3f040e5b5";
const newerMain = "f379cc67d".padEnd(40, "0");
const landedAt = "2026-12-26T09:17:26Z";
const runId = 51920088816;
const labels = ["ubuntu-latest"];
// The plan job as its workflow names it, so a renamed job fails these tests.
const workflow = resolve(import.meta.dirname, "../../../.github/workflows/code-quality.yml");
const planJob = parse(await readFile(workflow, "utf8")).jobs.plan.name;
const pass = {
  id: 1,
  name: REQUIRED_CHECK,
  status: "completed",
  conclusion: "success",
  started_at: "2026-12-26T09:08:42Z",
  output: { title: null },
};
const held = {
  id: 2,
  name: REQUIRED_CHECK,
  status: "in_progress",
  conclusion: null,
  started_at: "2026-12-26T09:27:11Z",
  external_id: newerMain,
  output: {
    title: MAIN_MOVED_HOLD_TITLE,
    summary: "main changed what every verification reads.",
    text: holdText(runId),
  },
};
const plan = {
  name: planJob,
  status: "completed",
  conclusion: "success",
  completed_at: "2026-12-26T09:11:25Z",
  labels,
};
const shard = { name: "Tests (shard 1/6)", status: "in_progress", conclusion: null, labels };

/** GitHub as one head's checks, run, and jobs; a write changes what the next read returns. */
function gitHub({
  checks = [pass, held],
  jobs = [plan, shard],
  run = {},
  landed = landedAt,
  statuses = { [REQUIRED_CHECK]: "PENDING" },
  ref = "sena/held",
} = {}) {
  const state = {
    checks: structuredClone(checks),
    jobs: structuredClone(jobs),
    run: {
      id: runId,
      run_attempt: 2,
      head_sha: head,
      event: "pull_request",
      status: "in_progress",
      path: ".github/workflows/code-quality.yml",
      created_at: "2026-12-26T08:18:00Z",
      run_started_at: "2026-12-26T09:10:18Z",
      pull_requests: [{ head: { sha: head } }],
      ...run,
    },
    heldJob: { status: "in_progress", conclusion: null },
    writes: [],
    refuse: {},
  };
  const answers = [
    [/^GET .*\/pulls\?state=open/u, () => [{ number: 2494, head: { sha: head, ref } }]],
    [/^GET .*\/check-runs\?/u, () => ({ check_runs: structuredClone(state.checks) })],
    [/^GET .*\/commits\/[a-f0-9]{40}$/u, () => ({ commit: { committer: { date: landed } } })],
    [
      /^GET .*\/actions\/runs\/\d+\/jobs/u,
      // The hold joins the run's jobs under the verification job's name, without labels.
      () => {
        const jobs = [...state.jobs, { ...state.heldJob, name: REQUIRED_CHECK, labels: [] }];
        return { total_count: jobs.length, jobs };
      },
    ],
    [/^GET .*\/actions\/runs\/\d+$/u, () => structuredClone(state.run)],
    [/^GET .*\/workflows\/.*\/runs/u, () => ({ workflow_runs: [] })],
    [/^GET .*\/compare\//u, () => ({ status: "behind" })],
    [
      /^PATCH .*\/check-runs\/\d+$/u,
      (body, path) =>
        Object.assign(
          state.checks.find(({ id }) => id === Number(path.split("/").at(-1))),
          body,
        ),
    ],
    [
      /^POST .*\/check-runs$/u,
      (body) =>
        state.checks.push({
          id: state.checks.length + 1,
          started_at: "2026-12-26T09:31:00Z",
          ...body,
        }),
    ],
    [/^POST .*\/(cancel|rerun|dispatches)$/u, () => null],
    [/^POST .*\/statuses\//u, () => ({})],
    // The head's status already refuses the merge, as its hold's opening left it (ADR-1000).
    [/^POST graphql$/u, pullRequestTimelines([{ number: 2494, headRefOid: head, statuses }])],
  ];
  const api = async (path, { method = "GET", body } = {}) => {
    const call = `${method} ${path}`;
    if (method !== "GET" && path !== "graphql") state.writes.push(call);
    for (const [end, error] of Object.entries(state.refuse)) if (call.endsWith(end)) throw error;
    const answer = answers.find(([pattern]) => pattern.test(call));
    if (!answer) throw new GitHubCallError(`no route: ${call}`, 404);
    return path === "graphql" ? answer[1]({ body }) : answer[1](body, path);
  };
  const logs = [];
  const shared = { api, repository, sleep: async () => {}, log: (line) => logs.push(line) };
  return {
    state,
    logs,
    sweep: async () => (await sweep(shared))[0].outcome,
    settle: (overrides = {}) =>
      settle({
        ...shared,
        headSha: head,
        testedBase: "a".repeat(40),
        verification: "cancelled",
        superseded: "",
        runId: String(runId),
        runAttempt: "2",
        runUrl: "https://github.com/kimjh96/lervo/actions/runs/1",
        ...overrides,
      }),
  };
}

const cancel = `POST ${repo}/actions/runs/${runId}/cancel`;
const rerun = `POST ${repo}/actions/runs/${runId}/rerun`;

describe("a run a newer main made stale gives way (ADR-0997)", () => {
  it("replays #2494: names the attempt in the hold, then cancels it", async () => {
    const github = gitHub();
    assert.equal(await github.sweep(), "gave_way");
    assert.deepEqual(github.state.writes, [`PATCH ${repo}/check-runs/2`, cancel]);
    const { output, status, conclusion } = github.state.checks[1];
    // The hold stays open, still names the run to rerun, and says why the run ended.
    assert.deepEqual([status, conclusion], ["in_progress", null]);
    assert.equal(output.text.split("\n")[0], holdText(runId));
    assert.match(output.summary, /^main changed what every verification reads\./u);
    assert.match(output.summary, new RegExp(`${runId}/2 tested this head on an older`, "u"));
  });

  it("opens the hold again from the cancelled run, and the next sweep reruns a landing", async () => {
    const github = gitHub({ ref: "landing/2494-x" });
    await github.sweep();
    assert.equal(await github.settle(), "gave_way");
    const reopened = github.state.checks.at(-1);
    assert.deepEqual(
      [reopened.status, reopened.external_id, reopened.output.text],
      ["in_progress", newerMain, holdText(runId)],
    );
    assert.match(github.state.writes.at(-1), /code-quality-main-moved\.yml\/dispatches$/u);
    github.state.run.status = "completed";
    assert.equal(await github.sweep(), "rerun");
    assert.equal(github.state.writes.at(-1), rerun);
  });

  it("leaves any other passed head that gave way to a landing (ADR-1047)", async () => {
    const github = gitHub();
    await github.sweep();
    await github.settle();
    github.state.run.status = "completed";
    const writes = github.state.writes.length;
    assert.equal(await github.sweep(), "awaits_landing");
    assert.equal(github.state.writes.length, writes);
    assert.equal(github.state.checks.at(-1).status, "in_progress");
  });

  it("refuses the merge of the head that gave way by its status too (ADR-1000)", async () => {
    const github = gitHub({ statuses: {} });
    assert.equal(await github.sweep(), "gave_way");
    assert.ok(github.state.writes.includes(`POST ${repo}/statuses/${head}`));
  });

  it("lets a run of a head that never passed end, so its author learns the result", async () => {
    for (const first of [[held], [{ ...pass, conclusion: "failure" }, held]]) {
      const github = gitHub({ checks: first });
      assert.equal(await github.sweep(), "running");
      assert.deepEqual(github.state.writes, []);
    }
  });

  it("lets a run end that failed a job, already ends, or reached its verification", async () => {
    const verification = { name: REQUIRED_CHECK, status: "in_progress", conclusion: null, labels };
    for (const job of [
      { ...shard, status: "completed", conclusion: "failure" },
      { ...shard, status: "completed", conclusion: "timed_out" },
      { ...shard, status: "completed", conclusion: "cancelled" },
      verification,
    ]) {
      const github = gitHub({ jobs: [plan, job] });
      assert.equal(await github.sweep(), "running");
      assert.deepEqual(github.state.writes, []);
    }
  });

  it("does not take an earlier hold's failure, listed among the jobs, for a failed job", async () => {
    const github = gitHub();
    github.state.heldJob = { status: "completed", conclusion: "failure" };
    assert.equal(await github.sweep(), "gave_way");
  });

  it("leaves a base change's run, whose own workflow publishes the required check", async () => {
    const github = gitHub({ run: { path: ".github/workflows/code-quality-base-change.yml" } });
    assert.equal(await github.sweep(), "running");
    assert.deepEqual(github.state.writes, []);
  });

  it("counts a plan as older only when it ended before the hold's main landed", async () => {
    const outcome = (jobs, landed = landedAt) => gitHub({ jobs, landed }).sweep();
    assert.equal(await outcome([plan, shard]), "gave_way");
    // A plan that ended later may have read the new main; one still running or skipped read none.
    assert.equal(await outcome([{ ...plan, completed_at: landedAt }, shard]), "running");
    assert.equal(
      await outcome([{ ...plan, conclusion: null, completed_at: null }, shard]),
      "running",
    );
    assert.equal(await outcome([{ ...plan, conclusion: "skipped" }, shard]), "running");
    assert.equal(await outcome([shard]), "running");
    assert.equal(await outcome([plan, shard], null), "running");
    // A main commit dated after its own hold has a wrong clock.
    assert.equal(await outcome([plan, shard], "2026-12-27T00:00:00Z"), "running");
  });

  it("goes on when the run ended before the cancel, and reports any other refusal", async () => {
    const ended = gitHub();
    ended.state.refuse = { "/cancel": new GitHubCallError("HTTP 409", 409) };
    assert.equal(await ended.sweep(), "running");
    // The named hold changes nothing for a run that ends with its own verdict.
    assert.equal(await ended.settle({ verification: "success" }), "rerun");
    const refused = gitHub();
    refused.state.refuse = { "/cancel": new GitHubCallError("HTTP 403", 403) };
    assert.equal(await refused.sweep(), "error");
    const spent = gitHub();
    spent.state.refuse = { "/cancel": new BudgetSpentError("spent") };
    await assert.rejects(spent.sweep(), BudgetSpentError);
  });

  it("cancels nothing when the hold cannot name the attempt", async () => {
    const github = gitHub();
    github.state.refuse = { "/check-runs/2": new GitHubCallError("HTTP 500", 500) };
    assert.equal(await github.sweep(), "error");
    assert.equal(github.state.writes.includes(cancel), false);
  });

  it("keeps a person's cancel of a later attempt apart from an earlier one that gave way", async () => {
    const github = gitHub();
    await github.sweep();
    assert.equal(await github.settle({ runAttempt: "3" }), "cancelled");
    assert.equal(
      github.state.checks.at(-1).output.text,
      holdText(String(runId), { cancelled: true }),
    );
  });

  it("gives way however often main moves, even after a person's cancel", async () => {
    const text = holdText(runId, { cancelled: true });
    const github = gitHub({ checks: [pass, { ...held, output: { ...held.output, text } }] });
    assert.equal(await github.sweep(), "gave_way");
    assert.equal(await github.settle(), "gave_way");
    assert.equal(github.state.checks.at(-1).output.text, holdText(runId));
  });

  it("keeps a failure the cancelled run had already found", async () => {
    const github = gitHub();
    await github.sweep();
    assert.equal(await github.settle({ verification: "failure" }), "rerun");
  });
});
