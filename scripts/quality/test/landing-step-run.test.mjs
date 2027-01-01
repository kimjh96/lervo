import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

import { describe, it } from "vitest";
import { parse } from "yaml";

import { GitHubCallError } from "../lib/ci-github-rest.mjs";
import { requestDescription } from "../lib/landing-queue.mjs";
import { runLandingStep } from "../lib/landing-step-run.mjs";
import { ACTIONS_LOGIN } from "../lib/main-follow-ups.mjs";
import { decideMainGuard } from "../lib/main-guard.mjs";
import { landingGitHubDouble } from "./fixtures/landing-github-double.mjs";
import { evaluateWorkflowValue } from "./fixtures/workflow-expression.mjs";

/** ADR-1193: one run of the landing step, and what starts it. */

const review = `pli_${"c".repeat(24)}`;
const WORKFLOWS = resolve(import.meta.dirname, "../../../.github/workflows");
const workflowText = (name) => readFileSync(resolve(WORKFLOWS, name), "utf8");

/**
 * A queue of one head, and the API of what follows a merge: `journal` holds, in order, the dispatches
 * and what the step did to the queue. `endsAfter` is how often the asking check still goes on.
 */
async function scene({ endsAfter = 0, ...options } = {}) {
  const double = landingGitHubDouble(options);
  double.add(1);
  await double.github.writeStatus("h1", "pending", requestDescription({ review }));
  const journal = [];
  const runs = new Map();
  let reads = 0;
  /** In the run that merged, GitHub does not name the pull request of the new commit yet. */
  let merging = false;
  const { github } = double;
  for (const name of ["open", "merge", "startCheck"]) {
    const act = github[name];
    github[name] = async (...values) => {
      journal.push(name);
      if (name === "merge") merging = true;
      return act(...values);
    };
  }
  const api = async (path, { method = "GET" } = {}) => {
    const [, workflow, kind] = /workflows\/([^/]+)\/(runs|dispatches)/u.exec(path) ?? [];
    const { main } = double.state;
    if (method === "POST") {
      journal.push(workflow);
      const run = { event: "workflow_dispatch", head_branch: "main", status: "queued" };
      const title = `Hold what a newer main can break, moved from ADE release of main`;
      runs.set(workflow, [{ ...run, display_title: title }]);
      return null;
    }
    if (kind === "runs") return { workflow_runs: runs.get(workflow) ?? [] };
    if (/\/commits\/(?:main|m\d+)$/u.test(path))
      return {
        sha: `m${main.length}`,
        parents: [{ sha: "before" }],
        commit: { committer: { date: new Date() } },
      };
    if (path.endsWith("/pulls"))
      return main.length > 0 && !merging
        ? [{ number: 9, merge_commit_sha: `m${main.length}` }]
        : [];
    if (path.endsWith("/pulls/9")) return { merged_by: { login: ACTIONS_LOGIN } };
    if (path.endsWith("/actions/runs/70"))
      return { status: (reads += 1) > endsAfter ? "completed" : "in_progress" };
    throw new Error(`no answer: ${path}`);
  };
  const log = [];
  const run = (values = {}) => {
    merging = false;
    return runLandingStep({
      api,
      repository: "o/r",
      git: ([command]) => ({ status: 0, stdout: command === "diff" ? "docs/a.md\0" : "" }),
      github,
      workflowText,
      template: "## Summary\n",
      readMainRed: () => ({ status: "none" }),
      readProofStop: () => null,
      log: (line) => log.push(line),
      sleep: async () => {},
      ...values,
    });
  };
  return { ...double, journal, log, run, reads: () => reads };
}

describe("one run of the landing step", () => {
  it("opens a landing with its check, and later merges it and starts what follows", async () => {
    const queue = await scene();
    await queue.run();
    assert.deepEqual(queue.journal.splice(0), ["startCheck"]);
    queue.finishRuns();
    queue.add(2);
    await queue.github.writeStatus("h2", "pending", requestDescription({ review }));
    await queue.run();
    // What follows the merge asks for its runners before the next landing does.
    assert.deepEqual(queue.journal, [
      "merge",
      "code-quality.yml",
      "commit-convention.yml",
      "code-quality-main-moved.yml",
      "startCheck",
    ]);
  });

  it("starts what a run that was cut off after its merge did not", async () => {
    const queue = await scene();
    await queue.run();
    queue.finishRuns();
    await queue.github.merge(1);
    queue.journal.length = 0;
    await queue.run();
    assert.deepEqual(queue.journal, [
      "code-quality.yml",
      "commit-convention.yml",
      "code-quality-main-moved.yml",
    ]);
    await queue.run();
    assert.equal(queue.journal.length, 3);
  });

  it("waits for the check whose last job started it to end, but not for ever", async () => {
    const queue = await scene({ endsAfter: 2 });
    await queue.run({ runId: "70" });
    assert.equal(queue.reads(), 3);
    const stuck = await scene({ endsAfter: Infinity });
    await stuck.run({ runId: "70" });
    assert.match(stuck.log[0], /^landing_check_goes_on: run 70 /u);
    assert.deepEqual(stuck.journal, ["startCheck"]);
  });

  it("says that GitHub refused a merge, and tries it again in the next run", async () => {
    const queue = await scene({ held: 1 });
    queue.add(2);
    await queue.github.writeStatus("h2", "pending", requestDescription({ review }));
    await queue.run();
    queue.finishRuns();
    assert.deepEqual(await queue.run(), ["merge_refused"]);
    assert.ok(queue.log.some((line) => line.startsWith("landing_merge_refused: ")));
    await queue.run();
    assert.deepEqual(queue.state.main, ["h1", "h2"]);
  });

  it("fails its run when GitHub does not answer", async () => {
    const down = await scene();
    down.github.openPullRequests = async () => {
      throw new GitHubCallError("HTTP 502", 502);
    };
    await assert.rejects(down.run(), /HTTP 502/u);
  });
});

describe("the workflow of the landing step", () => {
  const { on, concurrency, permissions, jobs } = parse(workflowText("landing.yml"));
  const quality = parse(workflowText("code-quality.yml"));

  it("runs on main alone, one at a time, with only what it needs", () => {
    assert.equal(evaluateWorkflowValue(jobs.step.if, { github: { ref: "refs/heads/main" } }), true);
    assert.equal(evaluateWorkflowValue(jobs.step.if, { github: { ref: "refs/heads/x" } }), false);
    assert.deepEqual(concurrency, { group: "landing-step", "cancel-in-progress": false });
    assert.deepEqual(permissions, { contents: "read" });
    assert.deepEqual(jobs.step.permissions, {
      contents: "write",
      "pull-requests": "write",
      statuses: "write",
      actions: "write",
      checks: "write",
    });
    const [checkout] = jobs.step.steps;
    assert.equal(checkout.with.ref, undefined);
    assert.equal(checkout.with["persist-credentials"], false);
  });

  const lastSteps = (wanted) =>
    quality.jobs.verification.steps.find(({ run }) => run?.includes(wanted));
  const asked = (
    step,
    { event_name = "workflow_dispatch", expected_sha = "", plannedEvent = "" },
  ) =>
    evaluateWorkflowValue(step.if, {
      github: { event_name },
      inputs: { expected_sha },
      needs: { plan: { outputs: { plannedEvent } } },
      functions: { always: () => true },
    });

  it("sees the verdict of its check, which GitHub shows on a pull request only as a status", () => {
    const report = lastSteps("ci-main-moved.mjs report");
    assert.equal(asked(report, { plannedEvent: "pull_request" }), true);
    assert.equal(asked(report, { plannedEvent: "workflow_dispatch" }), false);
    assert.equal(
      asked(report, { event_name: "pull_request", plannedEvent: "pull_request" }),
      false,
    );
    assert.equal(report.env.EXPECTED_SHA, "${{ github.sha }}");
    assert.equal(report.env.VERIFICATION, "${{ steps.outcome.outputs.result }}");
  });

  it("starts when a check ends, whoever started it, and at the latest by its timer", () => {
    assert.deepEqual(on.workflow_run, { workflows: [quality.name], types: ["completed"] });
    assert.ok(on.schedule[0].cron);
    const wake = lastSteps("gh workflow run landing.yml");
    assert.equal(asked(wake, {}), true);
    assert.equal(asked(wake, { expected_sha: "a".repeat(40) }), false);
    for (const event_name of ["push", "pull_request"])
      assert.equal(asked(wake, { event_name }), false);
    assert.ok("run_id" in on.workflow_dispatch.inputs);
    assert.match(wake.run, / --ref main -f "run_id=\$\{GITHUB_RUN_ID\}" && exit 0$/mu);
    // The verdict is on the commit before the step that reads it starts.
    assert.deepEqual(quality.jobs.verification.steps.slice(-2), [
      lastSteps("ci-main-moved.mjs report"),
      wake,
    ]);
  });

  /** Runs the text of `step` with a `gh` that answers its calls with these exit codes. */
  function runStep(step, exitCodes) {
    const bin = mkdtempSync(join(tmpdir(), "landing-step-"));
    const calls = join(bin, "calls");
    try {
      const gh = `#!/bin/sh\necho "$@" >> "${calls}"\nset -- ${exitCodes.join(" ")}\nshift $(($(wc -l < "${calls}") - 1))\nexit "$1"\n`;
      writeFileSync(join(bin, "gh"), gh, { mode: 0o755 });
      writeFileSync(join(bin, "sleep"), "#!/bin/sh\n", { mode: 0o755 });
      const PATH = `${bin}${delimiter}${process.env.PATH}`;
      const env = { ...step.env, PATH, GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "7" };
      const { status, stdout } = spawnSync("bash", ["-e", "-c", step.run], {
        env,
        encoding: "utf8",
      });
      return { status, stdout, calls: readFileSync(calls, "utf8").trim().split("\n") };
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  }

  it("tries the start three times, and says when GitHub refused it each time", () => {
    const wake = lastSteps("gh workflow run landing.yml");
    const second = runStep(wake, [1, 0]);
    assert.deepEqual([second.status, second.calls.length, second.stdout], [0, 2, ""]);
    assert.match(second.calls[1], /-f run_id=7$/u);
    const never = runStep(wake, [1, 1, 1]);
    assert.deepEqual([never.status, never.calls.length], [1, 3]);
    assert.match(never.stdout, /^::warning title=landing_step_not_started::/u);
  });

  it("leaves a passed check of main passed when only what follows the verdict failed", () => {
    const { steps } = quality.jobs.verification;
    const conclusionWithout = (failed) =>
      failed.every((step) => step["continue-on-error"] === true) ? "success" : "failure";
    const judge = (failed) =>
      decideMainGuard({
        conclusion: conclusionWithout(failed),
        attempt: 2,
        commit: "a".repeat(40),
        subject: "Merge pull request #7 from o/b",
        marker: null,
        parentPassed: true,
        kind: "other",
        failedJobs: ["CI verification (lervo-ci-v1)"],
        failedFiles: [],
        runId: 1,
        now: new Date(0),
      }).action;
    assert.equal(judge(steps.slice(-2)), "none");
    // A call that never answers ends at the step's own limit, before the job's fails the job.
    const limits = steps.slice(-2).map((step) => step["timeout-minutes"]);
    assert.ok(
      limits.reduce((sum, limit) => sum + limit) < quality.jobs.verification["timeout-minutes"],
    );
    // Any other step of the job still marks `main`.
    assert.equal(judge([steps.find(({ id }) => id === "outcome")]), "mark");
  });
});
