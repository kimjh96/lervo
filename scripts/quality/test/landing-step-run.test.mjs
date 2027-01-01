import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, it } from "vitest";
import { parse } from "yaml";

import { GitHubCallError } from "../lib/ci-github-rest.mjs";
import { requestDescription } from "../lib/landing-queue.mjs";
import { runLandingStep } from "../lib/landing-step-run.mjs";
import { ACTIONS_LOGIN } from "../lib/main-follow-ups.mjs";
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
    assert.deepEqual(queue.journal.splice(0), ["open", "startCheck"]);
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
      "open",
      "startCheck",
    ]);
  });

  it("starts what a run that was cut off after its merge did not", async () => {
    const queue = await scene();
    await queue.run();
    queue.finishRuns();
    await queue.github.merge(queue.landings()[0].number);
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
    assert.deepEqual(stuck.journal, ["open", "startCheck"]);
  });

  it("says that GitHub refused a merge, and tries it again in the next run", async () => {
    const queue = await scene({ held: 1 });
    await queue.run();
    queue.finishRuns();
    assert.deepEqual(await queue.run(), ["merge_refused"]);
    assert.ok(queue.log.some((line) => line.startsWith("landing_merge_refused: ")));
    await queue.run();
    assert.deepEqual(queue.state.main, ["h1"]);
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
      checks: "read",
    });
    const [checkout] = jobs.step.steps;
    assert.equal(checkout.with.ref, undefined);
    assert.equal(checkout.with["persist-credentials"], false);
  });

  it("sees the verdict of its check, which GitHub shows on a pull request only as a status", () => {
    const report = quality.jobs["dispatched-status"];
    const { EXPECTED_SHA } = report.steps.at(-1).env;
    const sha = "a".repeat(40);
    const evaluate = (value, ref, expected_sha = "") =>
      evaluateWorkflowValue(value, {
        github: { event_name: "workflow_dispatch", ref, sha },
        inputs: { expected_sha },
        functions: { always: () => true },
      });
    assert.equal(evaluate(report.if, "refs/heads/landing/1-a"), true);
    assert.equal(evaluate(report.if, "refs/heads/main"), false);
    assert.equal(evaluate(EXPECTED_SHA, "refs/heads/landing/1-a"), sha);
    assert.equal(evaluate(EXPECTED_SHA, "refs/heads/main", "b"), "b");
  });

  it("starts when a check ends, whoever started it, and at the latest by its timer", () => {
    assert.deepEqual(on.workflow_run, { workflows: [quality.name], types: ["completed"] });
    assert.ok(on.schedule[0].cron);
    const wake = quality.jobs["wake-landing"];
    const asked = (event_name, ref) =>
      evaluateWorkflowValue(wake.if, {
        github: { event_name, ref },
        functions: { always: () => true },
      });
    assert.equal(asked("workflow_dispatch", "refs/heads/main"), true);
    assert.equal(asked("workflow_dispatch", "refs/heads/landing/1-a"), true);
    assert.equal(asked("push", "refs/heads/main"), false);
    assert.equal(asked("pull_request", "refs/pull/1/merge"), false);
    assert.ok("run_id" in on.workflow_dispatch.inputs);
    assert.match(wake.steps[0].run, /gh workflow run landing\.yml .*--ref main -f "run_id=/u);
    assert.deepEqual(wake.needs, ["verification", "dispatched-status"]);
  });
});
