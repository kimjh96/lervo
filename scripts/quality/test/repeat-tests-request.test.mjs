import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, beforeEach, describe, it } from "vitest";
import { parse } from "yaml";

import {
  LOGIN_CALLS_KEPT,
  MAXIMUM_PATCH_CHARACTERS,
  MAXIMUM_TRIAL_MINUTES,
  REPEAT_LIMIT_MS,
  REPEAT_WORKFLOW,
  RESULT_ARTIFACT,
  RESULT_FILE,
} from "../lib/repeat-tests-contract.mjs";
import { askRepetition, orNoResult } from "../lib/repeat-tests-request.mjs";
import { MAXIMUM_WAITING_CHECKS, readTurn, runTitle } from "../lib/repeat-tests-turn.mjs";

const repository = "owner/name";
const MINUTE = 60_000;
const job = (status, label = "ubuntu-latest") => ({ status, labels: [label] });

/** GitHub with `repeats` as this workflow's runs and `runs` as the jobs of the unfinished others. */
function github({ repeats = [], runs = [] }) {
  const state = { repeats, runs, calls: [], dispatched: [] };
  state.api = async (path, { method = "GET", body } = {}) => {
    if (path === "rate_limit") return { resources: { core: state.core } };
    state.calls.push(path);
    if (method === "POST") {
      state.dispatched.push(body);
      state.repeats.unshift({
        id: 7,
        status: "completed",
        conclusion: "success",
        display_title: body.inputs.title,
        html_url: "https://run",
      });
      return null;
    }
    if (path.includes(`/workflows/${REPEAT_WORKFLOW}/runs`))
      return { workflow_runs: state.repeats };
    const jobs = /\/runs\/(\d+)\/jobs/u.exec(path);
    if (jobs) return { jobs: state.runs[Number(jobs[1])] };
    if (path.includes("status=in_progress")) return { workflow_runs: [] };
    return { workflow_runs: state.runs.map((_, id) => ({ id })) };
  };
  return state;
}

describe("a request to repeat tests on CI (ADR-1142)", () => {
  let directory;
  beforeEach(() => (directory = mkdtempSync(join(tmpdir(), "repeat-request-"))));
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  const request = {
    id: "ab12",
    base: "abc",
    patch: "",
    files: ["packages/core/test/a.test.ts"],
    times: 2,
    build: false,
  };
  const repetition = { outcome: "passed", seconds: 1, tests: 1, reasons: [] };

  function ask(state, { result, onSleep = () => {}, ...given } = {}) {
    let clock = 0;
    const said = [];
    if (result !== undefined) writeFileSync(join(directory, RESULT_FILE), JSON.stringify(result));
    const outcome = askRepetition({
      api: state.api,
      repository,
      request,
      withinMs: 60 * MINUTE,
      download: () => directory,
      log: (line) => said.push(line),
      now: () => clock,
      sleep: async (ms) => {
        // A wait without an end fails here instead of holding the test.
        assert.ok(ms > 0 && clock < 10 * 60 * MINUTE, `slept ${ms} ms at ${clock} ms`);
        clock += ms;
        onSleep(clock);
      },
      ...given,
    });
    return outcome.then((ended) => ({ ...ended, said, endedAt: clock }));
  }

  const full = () => [Array.from({ length: MAXIMUM_WAITING_CHECKS + 1 }, () => job("queued"))];

  it("starts while few checks wait, counting only Linux jobs without a runner", async () => {
    const waiting = Array.from({ length: MAXIMUM_WAITING_CHECKS }, () => job("queued"));
    const beside = [job("in_progress"), job("completed"), job("queued", "macos-15")];
    const few = github({ runs: [[...waiting, ...beside]] });
    assert.equal((await readTurn({ api: few.api, repository })).ready, true);
    const many = github({ runs: [[...waiting, ...beside], [job("queued")]] });
    assert.equal((await readTurn({ api: many.api, repository })).ready, false);
  });

  it("stays behind another repetition without reading the checks", async () => {
    const state = github({ repeats: [{ status: "in_progress", display_title: "Repeat tests x" }] });
    assert.match((await readTurn({ api: state.api, repository })).reason, /1 other request/u);
    assert.equal(state.calls.length, 1);
  });

  it("spends no call while the login has few left, and starts once it has them again", async () => {
    const state = github({});
    state.core = { remaining: LOGIN_CALLS_KEPT - 1, reset: 60 };
    const outcome = await ask(state, {
      result: { base: "abc", asked: 2, repetitions: [repetition, repetition], stopped: null },
      onSleep: (clock) => {
        if (clock < 4 * MINUTE) assert.equal(state.calls.length, 0);
        else state.core = { remaining: LOGIN_CALLS_KEPT, reset: 60 };
      },
    });
    assert.equal(outcome.exitCode, 0);
    assert.match(outcome.said[0], /has 1999 calls left until 1970-01-01T00:01:00/u);
  });

  it("ends with 2 and one line when GitHub refuses or anything else breaks", async () => {
    const refused = async () => {
      throw new Error("github_call_failed: HTTP 403 GET runs\n    at a stack");
    };
    const outcome = await orNoResult(() => ask({ api: refused }));
    assert.deepEqual(outcome, {
      exitCode: 2,
      text: "repeat_no_result: github_call_failed: HTTP 403 GET runs",
    });
  });

  it("waits its turn, says why and how long earlier requests waited, and gives the result", async () => {
    const state = github({
      runs: full(),
      repeats: [12, 3].map((min) => ({
        status: "completed",
        display_title: runTitle("old", min * MINUTE),
      })),
    });
    const outcome = await ask(state, {
      result: { base: "abc", asked: 2, repetitions: [repetition, repetition], stopped: null },
      onSleep: (clock) => {
        if (clock >= 25 * MINUTE) state.runs.length = 0;
      },
    });
    assert.equal(outcome.exitCode, 0);
    assert.match(outcome.text, /2 asked, 2 ran on an unknown system: 2 passed, 0 failed/u);
    assert.match(
      outcome.said[0],
      /waiting for 0 min: more than 10 checks.*last 2 waited 12, 3 min/u,
    );
    // Once at the start and once each ten minutes, not at every look.
    assert.equal(outcome.said.filter((line) => line.startsWith("waiting")).length, 3);
    const [{ ref, inputs }] = state.dispatched;
    assert.equal(ref, "main");
    assert.equal(inputs.title, "Repeat tests ab12, waited 26 min");
    assert.deepEqual(JSON.parse(inputs.files), request.files);
  });

  it("ends without asking when no turn came in time", async () => {
    const state = github({ runs: full() });
    const outcome = await ask(state, { withinMs: 5 * MINUTE });
    assert.deepEqual([outcome.exitCode, state.dispatched.length], [2, 0]);
    assert.match(outcome.text, /^repeat_not_started: no turn in 5 min/u);
    assert.equal(outcome.endedAt, 5 * MINUTE);
  });

  it("says when the run left no result or GitHub shows no run", async () => {
    assert.match((await ask(github({}))).text, /^repeat_result_missing.*https:\/\/run/u);
    const state = github({});
    const hidden = async (path, options) =>
      options?.method === "POST" ? null : state.api(path, options);
    const outcome = await ask({ ...state, api: hidden });
    assert.equal(outcome.exitCode, 2);
    assert.match(outcome.text, /^repeat_run_not_seen/u);
  });

  it("refuses a difference GitHub would not take", async () => {
    const state = github({});
    const patch = "x".repeat(MAXIMUM_PATCH_CHARACTERS + 1);
    const outcome = await ask(state, { request: { ...request, patch } });
    assert.match(outcome.text, /^change_too_large/u);
    assert.equal(state.calls.length, 0);
  });

  it("matches the workflow that runs it", async () => {
    const root = resolve(import.meta.dirname, "../../..");
    const text = readFileSync(join(root, ".github/workflows", REPEAT_WORKFLOW), "utf8");
    const workflow = parse(text);
    const state = github({});
    await ask(state);
    const { inputs } = workflow.on.workflow_dispatch;
    assert.deepEqual(Object.keys(state.dispatched[0].inputs).sort(), Object.keys(inputs).sort());
    assert.equal(workflow["run-name"], "${{ inputs.title }}");
    assert.deepEqual(workflow.concurrency, {
      group: "repeat-tests",
      queue: "max",
      "cancel-in-progress": false,
    });
    const { repeat } = workflow.jobs;
    const [, trial, repetition] = /trial != '' && (\d+) \|\| (\d+)/u.exec(
      repeat["timeout-minutes"],
    );
    assert.ok(Number(repetition) * MINUTE > REPEAT_LIMIT_MS);
    assert.ok(Number(trial) > MAXIMUM_TRIAL_MINUTES);
    const upload = repeat.steps.find(({ uses }) => uses?.startsWith("actions/upload-artifact"));
    assert.equal(upload.with.name, RESULT_ARTIFACT);
    // A request's text reaches the shell only as an environment value.
    for (const { run } of repeat.steps) assert.doesNotMatch(run ?? "", /\$\{\{/u);
  });
});
