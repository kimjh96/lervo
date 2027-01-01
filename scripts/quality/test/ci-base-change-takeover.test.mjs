import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { describe, it } from "vitest";

import {
  awaitBaseChangeHold,
  baseChangeHoldJob,
  baseChangeHoldState,
  cancelledBeforeVerdict,
  ownRunFailed,
} from "../lib/ci-base-change-takeover.mjs";

const head = "a".repeat(40);
// #1451 on 2026-12-08: the pull request run started at 08:47, the base changed at 09:19, and the
// base-change run's hold opened the required check at 09:22:59, after the cancelled run's
// verification had already failed at 09:22:52.
const own = { runId: 48022907927, createdAt: "2026-12-08T08:47:10Z", pullRequest: 1451 };
const hold = (status, conclusion = null) => [{ name: baseChangeHoldJob, status, conclusion }];
const baseChange = (
  jobs,
  created_at = "2026-12-08T09:19:30Z",
  id = 48028235329,
  pullRequests = [own.pullRequest],
) => ({
  id,
  created_at,
  pull_requests: pullRequests.map((number) => ({ number })),
  jobs,
});
// This run's own jobs while its verification job runs: three shards ran, three were cancelled.
const ownJobs = (shard = "cancelled") => ({
  total_count: 3,
  jobs: [
    { name: "Plan verification", conclusion: "success" },
    { name: "Tests (shard 1/6)", conclusion: shard },
    { name: "CI verification (lervo-ci-v1)", conclusion: null },
  ],
});

describe("a pull request run that a base change cancelled", () => {
  it("is a candidate only when a cancellation, not its plan or lint, ended it", () => {
    const ran = { plan: { result: "success" }, quality: { result: "success" } };
    assert.equal(cancelledBeforeVerdict({ ...ran, test: { result: "cancelled" } }), true);
    // Lint was cancelled mid-run: it failed on nothing it checked.
    assert.equal(
      cancelledBeforeVerdict({
        ...ran,
        quality: { result: "cancelled" },
        test: { result: "skipped" },
      }),
      true,
    );
    // Nothing was cancelled: a failure is a verdict.
    assert.equal(cancelledBeforeVerdict({ ...ran, test: { result: "failure" } }), false);
    // A shard failed before the cancel reached the distribution checks: the failure is a verdict.
    assert.equal(
      cancelledBeforeVerdict({
        ...ran,
        test: { result: "failure" },
        distribution: { result: "cancelled" },
      }),
      false,
    );
    // Lint failed before the cancel, so the run fails on what it checked.
    for (const quality of ["failure", "skipped"])
      assert.equal(
        cancelledBeforeVerdict({
          ...ran,
          quality: { result: quality },
          test: { result: "cancelled" },
        }),
        false,
        quality,
      );
    assert.equal(
      cancelledBeforeVerdict({
        ...ran,
        plan: { result: "failure" },
        test: { result: "cancelled" },
      }),
      false,
    );
  });

  it("reads a failed shard from the run's own jobs, and a partial list as failed", () => {
    assert.equal(ownRunFailed(ownJobs()), false);
    // `needs` reports the matrix as one result, which may read cancelled beside a failed shard.
    assert.equal(ownRunFailed(ownJobs("failure")), true);
    assert.equal(ownRunFailed({ ...ownJobs(), total_count: 120 }), true);
    // A job that only reports can fail before its first step, and has no part in the verdict.
    const reporting = { name: "Choose tests by their proofs", conclusion: "failure" };
    const { jobs } = ownJobs();
    assert.equal(ownRunFailed({ jobs: [...jobs, reporting] }), false);
    assert.equal(ownRunFailed({ jobs: [...ownJobs("failure").jobs, reporting] }), true);
  });

  it("gives way only once a newer base-change run holds the required check on its head", () => {
    assert.equal(
      baseChangeHoldState({ ...own, runs: [baseChange(hold("completed", "success"))] }),
      "held",
    );
    // Queued with no jobs listed yet, or the hold still waiting for a runner.
    for (const jobs of [[], undefined, hold("queued"), hold("in_progress")])
      assert.equal(baseChangeHoldState({ ...own, runs: [baseChange(jobs)] }), "waiting");
    // A hold that failed or was cancelled holds nothing, and a title edit skips it.
    for (const conclusion of ["failure", "cancelled", "skipped"])
      assert.equal(
        baseChangeHoldState({ ...own, runs: [baseChange(hold("completed", conclusion))] }),
        "none",
        conclusion,
      );
    assert.equal(baseChangeHoldState({ ...own, runs: [] }), "none");
    // A base change before this run started was not what cancelled it; this run is never its own
    // base-change run either, as a called run shares its caller's run id.
    assert.equal(
      baseChangeHoldState({
        ...own,
        runs: [baseChange(hold("completed", "success"), "2026-12-08T08:40:00Z")],
      }),
      "none",
    );
    assert.equal(
      baseChangeHoldState({
        ...own,
        runs: [baseChange(hold("completed", "success"), own.createdAt, own.runId)],
      }),
      "none",
    );
    // Another pull request on the same head has its own base; its hold is not this run's.
    for (const pullRequests of [[1452], []])
      assert.equal(
        baseChangeHoldState({
          ...own,
          runs: [baseChange(hold("completed", "success"), undefined, undefined, pullRequests)],
        }),
        "none",
        String(pullRequests),
      );
    assert.equal(
      baseChangeHoldState({
        ...own,
        runs: [baseChange(hold("completed", "success"), undefined, undefined, [1452, 1451])],
      }),
      "held",
    );
    // One held run is enough beside a skipped title edit.
    assert.equal(
      baseChangeHoldState({
        ...own,
        runs: [
          baseChange(hold("completed", "skipped"), "2026-12-08T09:20:00Z", 1),
          baseChange(hold("completed", "success")),
        ],
      }),
      "held",
    );
  });

  it("polls until the hold lands, and stops at the deadline or for an invalid head", async () => {
    const paths = [];
    const answers = [hold("queued"), hold("in_progress"), hold("completed", "success")];
    let shard = "cancelled";
    const request = async (path) => {
      paths.push(path);
      if (path.includes(`/runs/${own.runId}/jobs`)) return ownJobs(shard);
      if (path.endsWith(`/runs/${own.runId}`)) return { created_at: own.createdAt };
      if (path.includes("/workflows/")) return { workflow_runs: [baseChange(undefined)] };
      return { jobs: answers.shift() ?? hold("completed", "success") };
    };
    let clock = 0;
    const timing = { now: () => clock, sleep: async (ms) => void (clock += ms) };
    const held = await awaitBaseChangeHold({
      request,
      repository: "owner/lervo",
      runId: own.runId,
      headSha: head,
      pullRequest: own.pullRequest,
      timeoutMs: 600_000,
      pollMs: 20_000,
      ...timing,
    });
    assert.equal(held, "held");
    assert.equal(clock, 40_000);
    assert.equal(paths[0], `repos/owner/lervo/actions/runs/${own.runId}/jobs?per_page=100`);
    assert.equal(paths[1], `repos/owner/lervo/actions/runs/${own.runId}`);
    assert.equal(
      paths[2],
      `repos/owner/lervo/actions/workflows/code-quality-base-change.yml/runs?event=pull_request&head_sha=${head}&per_page=20`,
    );

    clock = 0;
    answers.splice(0, answers.length, ...Array(50).fill(hold("queued")));
    const late = await awaitBaseChangeHold({
      request,
      repository: "owner/lervo",
      runId: own.runId,
      headSha: head,
      pullRequest: own.pullRequest,
      timeoutMs: 60_000,
      pollMs: 20_000,
      ...timing,
    });
    assert.equal(late, "none");
    assert.equal(clock, 60_000);

    // A shard of this run failed: no hold is read, so no base change can turn it into a pass.
    paths.length = 0;
    shard = "failure";
    const failed = await awaitBaseChangeHold({
      request,
      repository: "owner/lervo",
      runId: own.runId,
      headSha: head,
      pullRequest: own.pullRequest,
      timeoutMs: 60_000,
      pollMs: 20_000,
      ...timing,
    });
    assert.equal(failed, "none");
    assert.deepEqual(paths, [`repos/owner/lervo/actions/runs/${own.runId}/jobs?per_page=100`]);

    paths.length = 0;
    for (const [headSha, pullRequest] of [
      ["main", own.pullRequest],
      [head, ""],
      [head, undefined],
    ]) {
      const invalid = await awaitBaseChangeHold({
        request,
        repository: "owner/lervo",
        runId: own.runId,
        headSha,
        pullRequest,
        timeoutMs: 60_000,
        pollMs: 20_000,
        ...timing,
      });
      assert.equal(invalid, "none");
    }
    assert.deepEqual(paths, []);
  });
});

/** Runs a command to its exit, killing it after 20 seconds so a stalled read fails the test. */
function run(command, args, options) {
  return new Promise((done, failed) => {
    const child = spawn(command, args, { ...options, timeout: 20_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", failed);
    child.on("close", (status) => done({ status, stdout, stderr }));
  });
}

describe("ci-result for a cancelled pull request run", () => {
  // The verification job's disposition step, against a local API that answers as GitHub did.
  async function dispose({
    holdJobs,
    event = "pull_request",
    test = "cancelled",
    distribution = "skipped",
    shard = "cancelled",
    holdFor = [own.pullRequest],
    refuse = false,
  }) {
    const root = await mkdtemp(resolve(tmpdir(), "lervo-ci-takeover-"));
    const seen = [];
    const server = createServer((request, response) => {
      seen.push({ url: request.url, authorization: request.headers.authorization });
      if (refuse) {
        response.statusCode = 502;
        response.end();
        return;
      }
      const body = request.url.includes(`/runs/${own.runId}/jobs`)
        ? ownJobs(shard)
        : request.url.endsWith(`/runs/${own.runId}`)
          ? { created_at: own.createdAt }
          : request.url.includes("/workflows/")
            ? {
                workflow_runs: holdJobs
                  ? [baseChange(undefined, undefined, undefined, holdFor)]
                  : [],
              }
            : { jobs: holdJobs };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify(body));
    });
    await new Promise((listening) => server.listen(0, "127.0.0.1", listening));
    try {
      const output = resolve(root, "output");
      await writeFile(output, "");
      await writeFile(resolve(root, "summary"), "");
      const jobs = {
        plan: {
          result: "success",
          outputs: { coverage: "full", distribution: String(distribution !== "skipped") },
        },
        quality: { result: "success" },
        "release-artifacts": { result: "success" },
        test: { result: test },
        distribution: { result: distribution },
      };
      // The fake API answers from this process, so the child runs asynchronously: a synchronous
      // spawn would block the server it reads.
      const result = await run("node", [resolve(import.meta.dirname, "../ci-result.mjs")], {
        env: {
          ...process.env,
          CI_JOBS: JSON.stringify(jobs),
          GITHUB_OUTPUT: output,
          GITHUB_STEP_SUMMARY: resolve(root, "summary"),
          GITHUB_EVENT_NAME: event,
          GITHUB_REPOSITORY: "owner/lervo",
          GITHUB_RUN_ID: String(own.runId),
          GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
          GH_TOKEN: "token-for-test",
          HEAD_SHA: head,
          PULL_REQUEST: String(own.pullRequest),
        },
      });
      return {
        status: result.status,
        receipt: JSON.parse(result.stdout),
        stderr: result.stderr,
        output: await readFile(output, "utf8"),
        seen,
      };
    } finally {
      server.close();
      await rm(root, { recursive: true, force: true });
    }
  }

  it("records no verdict once the base change holds the required check", async () => {
    const result = await dispose({ holdJobs: hold("completed", "success") });
    assert.equal(result.status, 0);
    assert.equal(result.receipt.status, "superseded");
    assert.equal(result.receipt.supersededBy, "base_change");
    assert.equal(result.output, "status=superseded\nsuperseded-by=base_change\ncancelled=false\n");
    assert.ok(result.seen.every(({ authorization }) => authorization === "Bearer token-for-test"));
  });

  it("still fails when nothing holds the check, and reads nothing for a verdict or a push", async () => {
    // Cancelled before any job failed, as run 48164090332 attempt 3 was: it fails but names the
    // cancel, so the settle step keeps the holds open (ADR-0786, pli_1517b970).
    const unheld = await dispose({ holdJobs: null });
    assert.equal(unheld.status, 1);
    assert.equal(unheld.output, "status=failed\nsuperseded-by=\ncancelled=true\n");
    const failedHold = await dispose({ holdJobs: hold("completed", "failure") });
    assert.equal(failedHold.status, 1);
    // An unreadable hold is no hold: the run fails and still writes its receipt and outputs.
    const refused = await dispose({ holdJobs: hold("completed", "success"), refuse: true });
    assert.equal(refused.status, 1);
    assert.equal(refused.receipt.status, "failed");
    assert.equal(refused.output, "status=failed\nsuperseded-by=\ncancelled=false\n");
    assert.match(refused.stderr, /::warning::.*ci_base_change_read_failed: HTTP 502/u);
    // A test failure is a verdict: no API read can turn it into a pass.
    const failed = await dispose({ holdJobs: hold("completed", "success"), test: "failure" });
    assert.equal(failed.status, 1);
    assert.deepEqual(failed.seen, []);
    // A shard failed, then the base change cancelled the distribution checks (Orin, #1517).
    const shardFailed = await dispose({
      holdJobs: hold("completed", "success"),
      test: "failure",
      distribution: "cancelled",
    });
    assert.equal(shardFailed.status, 1);
    assert.equal(shardFailed.output, "status=failed\nsuperseded-by=\ncancelled=false\n");
    assert.deepEqual(shardFailed.seen, []);
    // `needs` read the matrix as cancelled, but one of its shards failed: a verdict, so the settle
    // step fails the holds rather than keep them open (Orin, #1604).
    const matrixFailed = await dispose({
      holdJobs: hold("completed", "success"),
      shard: "failure",
    });
    assert.equal(matrixFailed.status, 1);
    assert.equal(matrixFailed.output, "status=failed\nsuperseded-by=\ncancelled=false\n");
    assert.deepEqual(
      matrixFailed.seen.map(({ url }) => url),
      [`/repos/owner/lervo/actions/runs/${own.runId}/jobs?per_page=100`],
    );
    // Another pull request on the same head held the check for its own base.
    const otherPull = await dispose({ holdJobs: hold("completed", "success"), holdFor: [1452] });
    assert.equal(otherPull.status, 1);
    assert.equal(otherPull.receipt.status, "failed");
    const push = await dispose({ holdJobs: hold("completed", "success"), event: "push" });
    assert.equal(push.status, 1);
    assert.equal(push.output, "status=failed\nsuperseded-by=\ncancelled=false\n");
    assert.deepEqual(push.seen, []);
  });
});
