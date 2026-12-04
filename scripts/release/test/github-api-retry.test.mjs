import assert from "node:assert/strict";

import { describe, it } from "vitest";

import {
  createGitHubApi,
  GITHUB_API_RETRY_DELAYS_MS,
  GITHUB_API_SERVER_RETRY_DELAYS_MS,
} from "../lib/github-api-retry.mjs";

function failure(stderr) {
  return Object.assign(new Error("Command failed: gh api repos/o/r/git/ref/heads/main"), {
    stderr,
  });
}

const limited =
  "gh: API rate limit exceeded for installation. If you reach out to GitHub Support ... (HTTP 403)\n";

function harness(outcomes) {
  const calls = [];
  const waits = [];
  const lines = [];
  const api = createGitHubApi({
    run: (path) => {
      calls.push(path);
      const next = outcomes.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    sleep: (milliseconds) => waits.push(milliseconds),
    log: (line) => lines.push(line),
  });
  return { api, calls, waits, lines };
}

describe("the release GitHub API reader", () => {
  it("waits out an exhausted Actions token and then returns the answer", () => {
    const { api, calls, waits, lines } = harness([
      failure(limited),
      failure("gh: You have exceeded a secondary rate limit (HTTP 403)\n"),
      '{"object":{"sha":"abc"}}',
    ]);
    assert.deepEqual(api("repos/o/r/git/ref/heads/main"), { object: { sha: "abc" } });
    assert.equal(calls.length, 3);
    assert.deepEqual(waits, GITHUB_API_RETRY_DELAYS_MS.slice(0, 2));
    assert.equal(lines.length, 2);
    assert.match(lines[0], /^github_api_rate_limited: retrying in 60s/u);
  });

  it("retries a GitHub server error after a short wait and then returns the answer", () => {
    const { api, calls, waits, lines } = harness([
      failure("gh: Server Error (HTTP 502)\n"),
      failure("gh: Service Unavailable (HTTP 503)\n"),
      '{"total_count":15}',
    ]);
    assert.deepEqual(api("repos/o/r/actions/runs/1/jobs?filter=latest&per_page=100"), {
      total_count: 15,
    });
    assert.equal(calls.length, 3);
    assert.deepEqual(waits, GITHUB_API_SERVER_RETRY_DELAYS_MS.slice(0, 2));
    assert.match(lines[0], /^github_api_server_error: retrying in 10s/u);
  });

  it("counts server errors apart from rate limits", () => {
    const { api, waits } = harness([
      failure(limited),
      failure("gh: Server Error (HTTP 502)\n"),
      failure(limited),
      '{"ok":true}',
    ]);
    assert.deepEqual(api("repos/o/r/git/ref/heads/main"), { ok: true });
    assert.deepEqual(waits, [
      GITHUB_API_RETRY_DELAYS_MS[0],
      GITHUB_API_SERVER_RETRY_DELAYS_MS[0],
      GITHUB_API_RETRY_DELAYS_MS[1],
    ]);
  });

  it("gives up on a server error that persists after the last short wait", () => {
    const outcomes = Array.from({ length: GITHUB_API_SERVER_RETRY_DELAYS_MS.length + 1 }, () =>
      failure("gh: Server Error (HTTP 502)\n"),
    );
    const { api, calls, waits } = harness(outcomes);
    assert.throws(() => api("repos/o/r/git/ref/heads/main"), /Command failed/u);
    assert.equal(calls.length, GITHUB_API_SERVER_RETRY_DELAYS_MS.length + 1);
    assert.deepEqual(waits, [...GITHUB_API_SERVER_RETRY_DELAYS_MS]);
  });

  it("fails at once on any other error", () => {
    const { api, waits } = harness([failure("gh: Not Found (HTTP 404)\n")]);
    assert.throws(() => api("repos/o/r/git/ref/heads/main"), /Command failed/u);
    assert.deepEqual(waits, []);
  });

  it("gives up with the original error after the last wait", () => {
    const outcomes = Array.from({ length: GITHUB_API_RETRY_DELAYS_MS.length + 1 }, () =>
      failure(limited),
    );
    const { api, calls, waits } = harness(outcomes);
    assert.throws(() => api("repos/o/r/git/ref/heads/main"), /Command failed/u);
    assert.equal(calls.length, GITHUB_API_RETRY_DELAYS_MS.length + 1);
    assert.deepEqual(waits, [...GITHUB_API_RETRY_DELAYS_MS]);
    assert.equal(
      GITHUB_API_RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0),
      15 * 60_000,
    );
  });
});
