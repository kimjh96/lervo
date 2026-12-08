import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { describe, it } from "vitest";
import { parse } from "yaml";

import { UNFINISHED_RUN_STATUSES, cancelClosedRuns } from "../ci-closed-pull-request.mjs";
import { BudgetSpentError, GitHubCallError } from "../lib/ci-github-rest.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../../..");
const repository = "kimjh96/lervo";
const branch = "lervo/noel-gh-operand-writes";
const quiet = () => {};

// #1564 closed at 22:57:44Z on 2026-12-08 with run 48168761686 still queued on its branch.
const closed1564 = { number: 1564, head: { ref: branch, repo: { full_name: repository } } };

function fakeApi({ others = [], runs = {}, cancel = () => null }) {
  const calls = [];
  const api = async (path, { method = "GET" } = {}) => {
    calls.push({ method, path });
    if (method === "POST") return cancel(path);
    if (path.startsWith(`repos/${repository}/pulls?state=open&head=`)) return others;
    const status = path.match(/&status=([a-z_]+)/u)?.[1];
    if (path.startsWith(`repos/${repository}/actions/runs?event=pull_request&branch=`))
      return { workflow_runs: runs[status] ?? [] };
    throw new GitHubCallError(`no route: ${method} ${path}`, 404);
  };
  return { api, calls };
}

const run = (id, full_name = repository) => ({ id, head_repository: { full_name } });
const cancelled = (calls) =>
  calls.filter(({ method }) => method === "POST").map(({ path }) => path.split("/").at(-2));

describe("stopping the runs of a closed pull request", () => {
  it("cancels every unfinished run of the branch once, never its own", async () => {
    const { api, calls } = fakeApi({
      runs: {
        queued: [run(48168761686), run(48168761700)],
        // A run that started between two reads is listed twice.
        in_progress: [run(48168761700), run(9001)],
        waiting: [run(48168761800)],
      },
    });
    const ids = await cancelClosedRuns({
      api,
      repository,
      pullRequest: closed1564,
      ownRunId: "9001",
      log: quiet,
    });
    assert.deepEqual(ids, [48168761686, 48168761700, 48168761800]);
    assert.deepEqual(cancelled(calls), ["48168761686", "48168761700", "48168761800"]);
    for (const status of UNFINISHED_RUN_STATUSES)
      assert.ok(
        calls.some(({ path }) => path.includes(`event=pull_request&`) && path.includes(status)),
        status,
      );
    assert.ok(calls.some(({ path }) => path.includes(encodeURIComponent(branch))));
  });

  it("keeps the runs of a branch another open pull request uses", async () => {
    const { api, calls } = fakeApi({
      others: [{ number: 1600 }],
      runs: { queued: [run(48168761686)] },
    });
    const ids = await cancelClosedRuns({ api, repository, pullRequest: closed1564, log: quiet });
    assert.deepEqual(ids, []);
    assert.equal(calls.length, 1);
    assert.match(calls[0].path, /head=kimjh96%3Alervo%2Fnoel-gh-operand-writes$/u);
  });

  it("leaves a same-named branch of another repository alone", async () => {
    const { api } = fakeApi({ runs: { queued: [run(1, "someone/lervo"), run(2)] } });
    assert.deepEqual(
      await cancelClosedRuns({ api, repository, pullRequest: closed1564, log: quiet }),
      [2],
    );
  });

  it("warns on a run that ended before its cancel, and stops at the release reserve", async () => {
    const warnings = [];
    const refused = fakeApi({
      runs: { queued: [run(1), run(2)] },
      cancel: (path) => {
        if (path.includes("/1/")) throw new GitHubCallError("HTTP 409", 409);
        return null;
      },
    });
    assert.deepEqual(
      await cancelClosedRuns({
        api: refused.api,
        repository,
        pullRequest: closed1564,
        log: (line) => warnings.push(line),
      }),
      [2],
    );
    assert.ok(warnings.some((line) => line.startsWith("::warning::Run 1 ")));
    const spent = fakeApi({
      runs: { queued: [run(1)] },
      cancel: () => {
        throw new BudgetSpentError("spent");
      },
    });
    await assert.rejects(
      cancelClosedRuns({ api: spent.api, repository, pullRequest: closed1564, log: quiet }),
      BudgetSpentError,
    );
  });

  it("refuses an event without the pull request's branch", async () => {
    await assert.rejects(
      cancelClosedRuns({ api: fakeApi({}).api, repository, pullRequest: {}, log: quiet }),
      /ci_closed_pull_request_head_unknown/u,
    );
  });

  it("runs main's script for every closed pull request and checks out no pull request code", async () => {
    const workflow = parse(
      await readFile(resolve(repositoryRoot, ".github/workflows/pull-request-closed.yml"), "utf8"),
    );
    assert.deepEqual(workflow.on, { pull_request_target: { types: ["closed"] } });
    const job = workflow.jobs.cancel;
    assert.deepEqual(job.permissions, {
      contents: "read",
      actions: "write",
      "pull-requests": "read",
    });
    const checkout = job.steps.find((step) => String(step.uses).startsWith("actions/checkout@"));
    assert.deepEqual(checkout.with, { "persist-credentials": false });
    const script = job.steps.at(-1);
    assert.equal(script.run, "node scripts/quality/ci-closed-pull-request.mjs");
    assert.deepEqual(Object.keys(script.env), ["GH_TOKEN"]);
  });
});
