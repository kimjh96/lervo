import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

import { describe, it } from "vitest";
import { parse } from "yaml";

import { readFollowedCheck } from "../lib/followed-main-check.mjs";

const repository = "o/r";
const SOURCE = "a".repeat(40);
/** A check of `main` that the landing step dispatched, as GitHub answers it. */
const check = {
  path: ".github/workflows/code-quality.yml",
  head_branch: "main",
  head_sha: SOURCE,
  head_repository: { full_name: repository },
  event: "workflow_dispatch",
  status: "completed",
  conclusion: "success",
};
const read = (overrides, runId = "70") =>
  readFollowedCheck({
    runId,
    repository,
    request: (path) => {
      assert.equal(path, `repos/${repository}/actions/runs/${runId}`);
      return { ...check, ...overrides };
    },
  });

describe("the main check a dispatched preparation follows (ADR-1192)", () => {
  it("gives its commit, and only the tag step after one that did not pass", () => {
    assert.deepEqual(read({}), { source: SOURCE, tagOnly: false });
    assert.deepEqual(read({ event: "push" }), { source: SOURCE, tagOnly: false });
    for (const conclusion of ["failure", "timed_out"])
      assert.deepEqual(read({ conclusion }), { source: SOURCE, tagOnly: true });
  });

  it("is refused when it is no ended check of this repository's main", () => {
    for (const other of [
      { path: ".github/workflows/ade-review.yml" },
      { head_branch: "lervo/release-cli" },
      { head_repository: { full_name: "fork/r" } },
      { head_repository: null },
      { event: "pull_request" },
      { event: "schedule" },
      { status: "in_progress", conclusion: null },
      { conclusion: "cancelled" },
    ])
      assert.throws(
        () => read(other),
        /release_followed_run_invalid: run 70 is no ended check of main/u,
        JSON.stringify(other),
      );
    for (const runId of ["", "0", "70/jobs", "x"])
      assert.throws(() => read({}, runId), /release_followed_run_invalid: ".*" names no run/u);
  });

  it("tells a run GitHub does not answer for from one it may not follow", () => {
    const request = () => {
      throw new Error("gh: Not Found (HTTP 404)");
    };
    assert.throws(
      () => readFollowedCheck({ runId: "70", repository, request }),
      /release_followed_run_unread: .* run 70\. .*HTTP 404/u,
    );
  });
});

/** Runs the command with a `gh` that answers `run`. */
async function command(run, ...args) {
  const root = await mkdtemp(join(tmpdir(), "lervo-followed-check-"));
  try {
    await writeFile(join(root, "run.json"), JSON.stringify(run));
    await writeFile(join(root, "gh"), `#!/bin/sh\ncat "${root}/run.json"\n`);
    await chmod(join(root, "gh"), 0o755);
    for (const name of ["output", "env"]) await writeFile(join(root, name), "");
    const script = resolve(import.meta.dirname, "../commands/read-followed-check.mjs");
    const result = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      env: {
        PATH: `${root}${delimiter}${process.env.PATH}`,
        FOLLOWED_RUN: "70",
        GITHUB_REPOSITORY: repository,
        GITHUB_OUTPUT: join(root, "output"),
        GITHUB_ENV: join(root, "env"),
      },
    });
    const text = (name) => readFile(join(root, name), "utf8");
    return { ...result, output: await text("output"), env: await text("env") };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe("the step that reads it", () => {
  it("gives the job and the jobs after it the commit", async () => {
    const { status, output, env } = await command({ ...check, conclusion: "failure" });
    assert.equal(status, 0);
    assert.equal(output, `source=${SOURCE}\ntagOnly=true\n`);
    assert.equal(env, `RELEASE_SOURCE_SHA=${SOURCE}\nTAG_ONLY=true\n`);
  });

  it("refuses with the reason and gives nothing", async () => {
    for (const [run, args, reason] of [
      [{ ...check, event: "schedule" }, [], /blocked::release_followed_run_invalid: run 70/u],
      [{ ...check, conclusion: "failure" }, ["--passed"], /release_followed_run_failed: run 70/u],
    ]) {
      const { status, stdout, output, env } = await command(run, ...args);
      assert.deepEqual([status, output, env], [1, "", ""]);
      assert.match(stdout, reason);
    }
  });

  it("runs from main before anything of the commit does, and an ADE one needs a pass", async () => {
    const workflows = resolve(import.meta.dirname, "../../../.github/workflows");
    for (const [file, job, run] of [
      ["release-preparation.yml", "route", "read-followed-check.mjs"],
      ["ade-release-preparation.yml", "reconcile", "read-followed-check.mjs --passed"],
    ]) {
      const workflow = parse(await readFile(join(workflows, file), "utf8"));
      const [checkout, follows] = workflow.jobs[job].steps;
      assert.equal(checkout.with.ref, undefined, "a dispatch checks out the ref it was sent to");
      assert.equal(follows.id, "follows");
      assert.equal(follows.run, `node scripts/release/commands/${run}`);
      assert.equal(workflow.env.FOLLOWED_RUN, "${{ inputs.run_id }}");
      for (const step of [checkout, follows]) assert.equal(step.if, "inputs.run_id != ''");
      assert.match(workflow.jobs[job].if, /github\.ref == 'refs\/heads\/main'/u);
    }
  });
});
