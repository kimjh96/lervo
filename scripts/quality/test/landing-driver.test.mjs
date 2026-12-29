import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { afterEach, beforeEach, describe, it, vi } from "vitest";

import { landingDriver } from "../lib/landing-driver.mjs";

const head = "2".repeat(40);
const review = `pli_${"c".repeat(24)}`;

describe("the driver of a landing command", () => {
  let bin;
  let server;
  let asked;

  const program = (name, body) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };

  beforeEach(async () => {
    asked = [];
    bin = mkdtempSync(join(tmpdir(), "lervo-landing-driver-"));
    program("gh", 'case "$1" in repo) echo owner/name ;; auth) echo token ;; esac');
    server = createServer((request, response) => {
      asked.push(`${request.method} ${request.url}`);
      const pullRequest = { state: "open", merged: false, draft: false };
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ ...pullRequest, base: { ref: "main" }, head: { sha: head } }));
    });
    await new Promise((listening) => server.listen(0, "127.0.0.1", listening));
    vi.stubEnv("GITHUB_API_URL", `http://127.0.0.1:${server.address().port}`);
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await new Promise((closed) => server.close(closed));
    rmSync(bin, { recursive: true });
  });

  it("asks the installed `lervo` about the head, and writes nothing for one it does not approve", async () => {
    const said = join(bin, "said");
    const answer = { commit: head, approved: false, makers: [], works: [], approvals: [] };
    program("lervo", `echo "$@" > '${said}'; echo '${JSON.stringify(answer)}'`);
    const driver = landingDriver({ checkout: bin, log: assert.fail });
    const args = ["land", "--pull-request", "7", "--head", head, "--review", review];
    const { outcome } = await driver.start(args);
    assert.equal(outcome.code, "landing_not_approved");
    assert.deepEqual(asked, ["GET /repos/owner/name/pulls/7"]);
    assert.equal(readFileSync(said, "utf8").trim(), `work approved --commit ${head} --json`);
  });
});
