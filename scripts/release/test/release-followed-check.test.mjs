import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

import { describe, it } from "vitest";
import { parse } from "yaml";

const SOURCE = "a".repeat(40);
/** A check of `main` that the landing step dispatched, as GitHub answers it. */
const check = {
  path: ".github/workflows/code-quality.yml",
  head_branch: "main",
  head_sha: SOURCE,
  repository: { full_name: "o/r" },
  head_repository: { full_name: "o/r" },
  event: "workflow_dispatch",
  status: "completed",
  conclusion: "success",
};

/** The step's shell as the workflow has it; `gh` answers `run` through the step's own filter. */
async function readFollowed(job, { run = check, followed = "70" }) {
  const root = await mkdtemp(join(tmpdir(), "lervo-followed-check-"));
  const step = job.steps.find(({ id }) => id === "follows");
  try {
    const gh = join(root, "gh");
    // gh api <path> --jq <filter>
    await writeFile(
      gh,
      `#!/bin/sh\n[ "$2" = repos/o/r/actions/runs/70 ] || exit 1\njq -r "$4" "${root}/run.json"\n`,
    );
    await chmod(gh, 0o755);
    await writeFile(join(root, "run.json"), JSON.stringify(run));
    for (const name of ["output", "env"]) await writeFile(join(root, name), "");
    const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", step.run], {
      encoding: "utf8",
      env: {
        PATH: `${root}${delimiter}${process.env.PATH}`,
        FOLLOWED: followed,
        GITHUB_REPOSITORY: "o/r",
        GITHUB_OUTPUT: join(root, "output"),
        GITHUB_ENV: join(root, "env"),
      },
    });
    return {
      status: result.status,
      text: result.stdout + result.stderr,
      output: await readFile(join(root, "output"), "utf8"),
      env: await readFile(join(root, "env"), "utf8"),
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const jobOf = async (file, job) =>
  parse(await readFile(resolve(import.meta.dirname, "../../../.github/workflows", file), "utf8"))
    .jobs[job];
const cli = await jobOf("release-preparation.yml", "route");
const ade = await jobOf("ade-release-preparation.yml", "reconcile");

describe("the main check a dispatched preparation follows (ADR-1192)", () => {
  it("is read before anything of its commit runs", () => {
    for (const job of [cli, ade]) assert.equal(job.steps[0].id, "follows");
  });

  it("gives its commit, and only the tag step after one that failed", async () => {
    for (const [conclusion, tagOnly] of [
      ["success", false],
      ["failure", true],
    ]) {
      const { status, text, output, env } = await readFollowed(cli, {
        run: { ...check, conclusion },
      });
      assert.equal(status, 0, text);
      assert.equal(output, `source=${SOURCE}\ntagOnly=${tagOnly}\n`);
      assert.equal(env, `RELEASE_SOURCE_SHA=${SOURCE}\nTAG_ONLY=${tagOnly}\n`);
    }
  });

  it("prepares an ADE release only after a pass", async () => {
    assert.equal((await readFollowed(ade, {})).env, `RELEASE_SOURCE_SHA=${SOURCE}\n`);
    const failed = await readFollowed(ade, { run: { ...check, conclusion: "failure" } });
    assert.deepEqual([failed.status, failed.env], [1, ""]);
    assert.match(failed.text, /release_followed_run_invalid: run 70 did not pass/u);
  });

  it("is refused when it is no ended check of this repository's main", async () => {
    for (const job of [cli, ade]) {
      for (const other of [
        { path: ".github/workflows/ade-review.yml" },
        { head_branch: "lervo/release-cli" },
        { head_repository: { full_name: "fork/r" } },
        { event: "pull_request" },
        { event: "schedule" },
        { status: "in_progress", conclusion: null },
        { conclusion: "cancelled" },
      ]) {
        const answer = await readFollowed(job, { run: { ...check, ...other } });
        assert.deepEqual([answer.status, answer.env], [1, ""], JSON.stringify(other));
        assert.match(
          answer.text,
          /release_followed_run_invalid: run 70 is no ended check of main/u,
        );
      }
      for (const followed of ["71", "0", "70/jobs", "x"])
        assert.equal((await readFollowed(job, { followed })).status, 1, followed);
    }
  }, 30_000);
});
