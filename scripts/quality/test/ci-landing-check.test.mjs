import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { checksLanding, isLandingCheck, startLandingCheck } from "../lib/ci-landing-check.mjs";

/** ADR-1193: the dispatched run that judges a landing. */

const landing = { branch: "landing/1-a", head: "tip", main: "m1" };

/** An API that lists the dispatched run from its `listedAt`th read on. */
function dispatches({ listedAt }) {
  const starts = [];
  let reads = 0;
  const api = async (path, { method = "GET", body } = {}) => {
    if (method === "POST") {
      starts.push({ path, body });
      return null;
    }
    assert.match(path, /\bhead_sha=tip\b/u);
    assert.match(path, /\bevent=workflow_dispatch\b/u);
    const run = { id: 5, event: "workflow_dispatch", head_branch: landing.branch, head_sha: "tip" };
    return { workflow_runs: (reads += 1) >= listedAt ? [run] : [] };
  };
  const start = () =>
    startLandingCheck({ api, repository: "o/r", ...landing, sleep: async () => {} });
  return { starts, start, reads: () => reads };
}

describe("a landing's check", () => {
  it("is a dispatch on a landing's branch and nothing else", () => {
    const at = (event, ref) => checksLanding({ event, ref });
    assert.equal(at("workflow_dispatch", "refs/heads/landing/1-a"), true);
    assert.equal(at("workflow_dispatch", "refs/heads/main"), false);
    assert.equal(at("workflow_dispatch", "refs/tags/landing/1-a"), false);
    assert.equal(at("pull_request", "refs/pull/1/merge"), false);
    assert.equal(isLandingCheck({ event: "workflow_dispatch", head_branch: "landing/1-a" }), true);
    assert.equal(isLandingCheck({ event: "push", head_branch: "landing/1-a" }), false);
    assert.equal(isLandingCheck({ event: "workflow_dispatch", head_branch: "main" }), false);
  });

  it("starts once, names the main it was joined on, and ends when GitHub lists it", async () => {
    const { starts, start, reads } = dispatches({ listedAt: 3 });
    await start();
    assert.deepEqual(starts, [
      {
        path: "repos/o/r/actions/workflows/code-quality.yml/dispatches",
        body: { ref: landing.branch, inputs: { base_sha: landing.main } },
      },
    ]);
    assert.equal(reads(), 3);
  });

  it("says so when GitHub never lists the run it took", async () => {
    const { starts, start } = dispatches({ listedAt: Infinity });
    await assert.rejects(start(), /dispatched_run_unlisted: /u);
    assert.equal(starts.length, 1);
  });
});
