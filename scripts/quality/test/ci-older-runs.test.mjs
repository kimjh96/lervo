import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { resolve } from "node:path";

import { describe, it } from "vitest";

import { GitHubCallError } from "../lib/ci-github-rest.mjs";
import { cancelOlderRuns, olderRuns } from "../lib/ci-older-runs.mjs";

const repository = "owner/lervo";
const branch = "sena/a branch";
const pull = { id: 50, event: "pull_request", branch, pullRequest: 7 };
const dispatched = { id: 50, event: "workflow_dispatch", branch, pullRequest: 0 };
const run = (id, overrides = {}) => ({
  id,
  status: "in_progress",
  event: "pull_request",
  head_branch: branch,
  pull_requests: [{ number: 7 }],
  ...overrides,
});
const ids = (runs) => runs.map(({ id }) => id);

describe("the runs a new run replaces (ADR-1033)", () => {
  it("takes every unfinished older run of the pull request, whatever keeps it", () => {
    const runs = ["queued", "in_progress", "pending", "waiting"].map((status, at) =>
      run(at + 1, { status }),
    );
    assert.deepEqual(
      ids(olderRuns([...runs, run(5, { status: "completed" })], pull)),
      [1, 2, 3, 4],
    );
  });

  it("leaves itself and newer runs, as a rerun of an older run keeps its identifier", () => {
    assert.deepEqual(ids(olderRuns([run(49), run(50), run(51)], pull)), [49]);
  });

  it("leaves the runs of another pull request, and those that name none or several", () => {
    const others = [[{ number: 8 }], [], undefined, [{ number: 7 }, { number: 8 }]];
    const runs = others.map((pull_requests, at) => run(at + 1, { pull_requests }));
    assert.deepEqual(olderRuns(runs, pull), []);
  });

  it("matches a dispatched run by its branch and event alone", () => {
    const other = { event: "workflow_dispatch", pull_requests: [] };
    const runs = [run(1, other), run(2), run(3, { ...other, head_branch: "main" })];
    assert.deepEqual(ids(olderRuns(runs, dispatched)), [1]);
  });
});

/** GitHub with `runs` by workflow; `refuse` maps a call's end to the errors its next tries throw. */
function gitHub(runs, refuse = {}) {
  const calls = [];
  const api = async (path, { method = "GET" } = {}) => {
    calls.push(`${method} ${path}`);
    for (const [end, errors] of Object.entries(refuse))
      if (path.includes(end) && errors.length > 0) throw errors.shift();
    if (method === "POST") return {};
    return { workflow_runs: runs[/workflows\/([^/]+)\//u.exec(path)[1]] };
  };
  const cancel = () => cancelOlderRuns({ api, repository, current: pull, sleep: async () => {} });
  return { calls, cancel };
}
const both = {
  "code-quality.yml": [run(1), run(51)],
  "code-quality-base-change.yml": [run(2)],
};

describe("cancelling them", () => {
  it("reads both verifying workflows and cancels only the replaced runs", async () => {
    const github = gitHub(both);
    const { cancelled, failed } = await github.cancel();
    assert.deepEqual([cancelled.toSorted(), failed], [[1, 2], []]);
    const query = "runs?branch=sena%2Fa%20branch&event=pull_request&per_page=100";
    assert.deepEqual(github.calls.toSorted(), [
      `GET repos/${repository}/actions/workflows/code-quality-base-change.yml/${query}`,
      `GET repos/${repository}/actions/workflows/code-quality.yml/${query}`,
      `POST repos/${repository}/actions/runs/1/cancel`,
      `POST repos/${repository}/actions/runs/2/cancel`,
    ]);
  });

  it("tries an outage once more, and counts a run that ended meanwhile as done", async () => {
    const github = gitHub(both, {
      "runs/1/cancel": [new GitHubCallError("HTTP 502", 502)],
      "runs/2/cancel": [new GitHubCallError("HTTP 409", 409)],
    });
    assert.deepEqual(await github.cancel(), { cancelled: [1], failed: [] });
  });

  it("names each call that failed and still cancels the rest", async () => {
    const outage = () => new GitHubCallError("HTTP 502", 502);
    const github = gitHub(both, { "/code-quality.yml/": [outage(), outage()] });
    assert.deepEqual(await github.cancel(), { cancelled: [2], failed: ["HTTP 502"] });
  });
});

it("warns and passes when GitHub refuses, as the plan job runs it", async () => {
  const calls = [];
  const server = createServer((request, response) => {
    calls.push(`${request.method} ${request.url}`);
    const listed = request.method === "GET";
    response.writeHead(listed ? 200 : 403, { "content-type": "application/json" });
    response.end(JSON.stringify(listed ? { workflow_runs: [run(1)] } : {}));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  try {
    const child = spawn(process.execPath, [resolve(import.meta.dirname, "../ci-older-runs.mjs")], {
      env: {
        ...process.env,
        GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
        GH_TOKEN: "token",
        GITHUB_REPOSITORY: repository,
        GITHUB_RUN_ID: "50",
        GITHUB_EVENT_NAME: "pull_request",
        BRANCH: branch,
        PULL_REQUEST: "7",
      },
    });
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    const code = await new Promise((done) => child.on("close", done));
    assert.equal(code, 0);
    assert.equal(calls.filter((call) => call.startsWith("POST")).length, 2);
    assert.match(stdout, /^Older runs cancelled: none$/mu);
    assert.match(stdout, /^::warning::ci_older_runs_not_cancelled: .*HTTP 403/mu);
  } finally {
    server.close();
  }
});
