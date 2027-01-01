import assert from "node:assert/strict";
import { createServer } from "node:http";

import { afterEach, describe, it } from "vitest";

import { GitHubCallError, githubApi } from "../lib/ci-github-rest.mjs";

let server;
afterEach(() => new Promise((done) => server.close(done)));

/** The error a call ends with when GitHub answers `status` with `message`. */
async function failure(status, message) {
  server = createServer((request, response) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify({ message }));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return githubApi({ token: "t", baseUrl })("merges", { method: "POST" }).catch((error) => error);
}

describe("a GitHub call that failed", () => {
  it("ends after the time its caller gives it when nothing answers", async () => {
    server = createServer(() => {});
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const error = await githubApi({ token: "t", baseUrl, timeoutMs: 50 })("runs").catch(
      (failed) => failed,
    );
    assert.ok(error instanceof GitHubCallError);
    assert.equal(error.status, 0);
    server.closeAllConnections();
  });

  it.each([
    [403, "You have exceeded a secondary rate limit.", true],
    [403, "API rate limit exceeded for user ID 1.", true],
    [429, "Too many requests", true],
    [403, "Resource not accessible by personal access token", false],
    [404, "Not Found", false],
    [502, "rate limit", false],
  ])("tells a spent limit from a refusal: HTTP %i %s", async (status, message, rateLimited) => {
    const error = await failure(status, message);
    assert.ok(error instanceof GitHubCallError);
    assert.deepEqual([error.status, error.rateLimited], [status, rateLimited]);
  });

  const refusing = (who, missing) =>
    `refusing to allow ${who} to create or update workflow \`.github/workflows/a.yml\` without ${missing}`;
  it.each([
    [409, refusing("a GitHub App", "`workflows` permission"), true],
    [403, refusing("an OAuth App", "`workflow` scope"), true],
    [409, "Merge conflict", false],
    [403, "Resource not accessible by integration", false],
  ])("tells workflow text it may not write: HTTP %i %s", async (status, message, workflowText) => {
    const error = await failure(status, message);
    assert.deepEqual([error.status, error.workflowText], [status, workflowText]);
  });
});
