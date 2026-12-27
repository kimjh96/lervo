import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import { describe, it } from "vitest";
import { parse } from "yaml";

const workflows = resolve(import.meta.dirname, "../../../.github/workflows");
const run = promisify(execFile);

/** `actions/checkout` tries a failed fetch three times and waits up to 20 seconds in between. */
const CHECKOUT_TRIES = 3;
const CHECKOUT_LONGEST_WAIT_SECONDS = 20;

/** Every workflow with a job that checks out the repository, with those jobs. */
async function checkoutWorkflows() {
  const found = [];
  for (const name of (await readdir(workflows)).filter((file) => file.endsWith(".yml"))) {
    const workflow = parse(await readFile(join(workflows, name), "utf8"));
    const jobs = Object.values(workflow.jobs).filter((job) =>
      job.steps?.some(({ uses }) => uses?.startsWith("actions/checkout@")),
    );
    if (jobs.length > 0) found.push({ name, env: workflow.env ?? {}, jobs });
  }
  return found;
}

describe("a stalled checkout fetch (ADR-1019)", () => {
  it("is cut off by the same limits in every workflow that checks out", async () => {
    const found = await checkoutWorkflows();
    assert.ok(found.length > 1);
    // A called workflow does not inherit its caller's `env`, so each file carries the limits.
    for (const { name, env } of found) {
      assert.equal(env.GIT_HTTP_LOW_SPEED_LIMIT, "1000", name);
      assert.equal(env.GIT_HTTP_LOW_SPEED_TIME, "30", name);
    }
  });

  it("leaves the job time for every try", async () => {
    for (const { name, env, jobs } of await checkoutWorkflows()) {
      const longest =
        CHECKOUT_TRIES * Number(env.GIT_HTTP_LOW_SPEED_TIME) +
        (CHECKOUT_TRIES - 1) * CHECKOUT_LONGEST_WAIT_SECONDS;
      for (const job of jobs) {
        const minutes = job["timeout-minutes"];
        // A matrix job names its limit by expression; those are read where the matrix is tested.
        if (typeof minutes === "number") assert.ok(minutes * 60 > longest, `${name}: ${job.name}`);
      }
    }
  });

  it("makes Git end a fetch whose server stops answering", async () => {
    const sockets = new Set();
    const silent = createServer(() => {}); // It takes the request and never answers.
    silent.on("connection", (socket) => sockets.add(socket));
    await new Promise((listening) => silent.listen(0, "127.0.0.1", listening));
    const directory = await mkdtemp(join(tmpdir(), "lervo-stalled-fetch-"));
    try {
      await run("git", ["init", "--quiet", directory]);
      const url = `http://127.0.0.1:${silent.address().port}/repository.git`;
      const env = {
        ...process.env,
        GIT_HTTP_LOW_SPEED_LIMIT: "1000",
        GIT_HTTP_LOW_SPEED_TIME: "1",
      };
      await assert.rejects(
        run("git", ["-C", directory, "fetch", url], { env, timeout: 20_000 }),
        // `killed` would mean that this test's own limit ended Git.
        ({ code, killed, stderr }) => code === 128 && !killed && /too slow/u.test(stderr),
      );
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise((closed) => silent.close(closed));
      await rm(directory, { recursive: true, force: true });
    }
  });
});
