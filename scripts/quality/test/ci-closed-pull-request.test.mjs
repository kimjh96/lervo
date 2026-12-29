import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { cancelWhenClosed } from "../lib/ci-closed-pull-request.mjs";
import { GitHubCallError } from "../lib/ci-github-rest.mjs";

const repository = "owner/lervo";
const pull = { id: 50, event: "pull_request", branch: "landing/7-a", pullRequest: 7 };

/** GitHub whose pull request 7 is in `state`; `refused` are the errors its next reads throw. */
function gitHub(state, refused = []) {
  const calls = [];
  const api = async (path, { method = "GET" } = {}) => {
    calls.push(`${method} ${path}`);
    if (method === "GET" && refused.length > 0) throw refused.shift();
    return method === "GET" ? { state } : {};
  };
  const end = (current = pull) =>
    cancelWhenClosed({ api, repository, current, sleep: async () => {} });
  return { calls, end };
}

describe("a run that begins after its pull request closed", () => {
  it("cancels itself", async () => {
    const github = gitHub("closed");
    assert.equal(await github.end(), true);
    assert.deepEqual(github.calls, [
      `GET repos/${repository}/pulls/7`,
      `POST repos/${repository}/actions/runs/50/cancel`,
    ]);
  });

  it("goes on while the pull request is open", async () => {
    const github = gitHub("open");
    assert.equal(await github.end(), false);
    assert.deepEqual(github.calls, [`GET repos/${repository}/pulls/7`]);
  });

  it("asks nothing for a run of no pull request", async () => {
    const github = gitHub("closed");
    assert.equal(await github.end({ ...pull, event: "workflow_dispatch", pullRequest: 0 }), false);
    assert.deepEqual(github.calls, []);
  });

  it("tries an outage once more, and tells its caller of the next", async () => {
    const outage = () => new GitHubCallError("HTTP 502", 502);
    assert.equal(await gitHub("closed", [outage()]).end(), true);
    await assert.rejects(gitHub("closed", [outage(), outage()]).end(), /HTTP 502/u);
  });
});
