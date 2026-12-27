import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { BudgetSpentError, GitHubCallError } from "../lib/ci-github-rest.mjs";
import {
  BASE_CHANGE_HOLD_TITLE,
  closeGate,
  owedGate,
  reconcileGates,
  reportVerdict,
  settleGate,
} from "../lib/ci-main-moved-gate.mjs";
import { MAIN_MOVED_HOLD_TITLE, REQUIRED_CHECK } from "../lib/ci-main-moved.mjs";
import { STATUS_DESCRIPTION_LIMIT } from "./fixtures/github-commit-status.mjs";
import { pullRequestTimelines } from "./fixtures/github-pull-request-timelines.mjs";

const repository = "owner/lervo";
const head = "a".repeat(40);
const otherHead = "b".repeat(40);
const runUrl = "run-url";
const checkUrl = (id) => `check-url-${id}`;
// A main-moved hold explains itself at more length than a status may.
const SUMMARIES = {
  [MAIN_MOVED_HOLD_TITLE]: "x".repeat(STATUS_DESCRIPTION_LIMIT + 1),
  [BASE_CHANGE_HOLD_TITLE]: "The base changed. Run the failed jobs again, or push.",
};
// The starts of the calls these tests let GitHub refuse.
const READ_CHECKS = "GET repos/";
const READ_STATUSES = "POST graphql";
const WRITE_STATUS = "POST repos/";

/**
 * A check run of the required name that started at `at` minutes past nine; open without a verdict.
 * One with a verdict ended at `endedAt`, or as it started.
 */
function check(id, at, conclusion = null, title = null, endedAt = at) {
  return {
    id,
    name: REQUIRED_CHECK,
    status: conclusion ? "completed" : "in_progress",
    conclusion,
    started_at: `2026-12-26T09:0${at}:00Z`,
    completed_at: conclusion ? `2026-12-26T09:0${endedAt}:00Z` : null,
    details_url: checkUrl(id),
    output: { title, summary: SUMMARIES[title] },
  };
}
const hold = (id, at, conclusion) => check(id, at, conclusion, MAIN_MOVED_HOLD_TITLE);
const baseHold = (id, at, conclusion, endedAt) =>
  check(id, at, conclusion, BASE_CHANGE_HOLD_TITLE, endedAt);

/**
 * GitHub as open pull requests with their check runs and statuses. A written status is what the
 * next read returns. `refuse` maps the start of a call to the errors its next tries throw.
 */
function gitHub(pullRequests, { refuse = {} } = {}) {
  const written = [];
  const dispatched = [];
  const descriptions = [];
  const logs = [];
  const nodes = pullRequests.map(({ sha = head, status, ...rest }) => ({
    number: 1,
    headRefOid: sha,
    checkRuns: [],
    statuses: status ? { [REQUIRED_CHECK]: status } : {},
    ...rest,
  }));
  const named = (path) => nodes.find(({ headRefOid }) => path.includes(headRefOid));
  const api = async (path, { method = "GET", body } = {}) => {
    const call = `${method} ${path}`;
    for (const [start, errors] of Object.entries(refuse))
      if (call.startsWith(start) && errors.length > 0) throw errors.shift();
    if (path === "graphql") return pullRequestTimelines(nodes)({ body });
    if (path.includes("/check-runs?"))
      return { check_runs: structuredClone(named(path).checkRuns) };
    if (path.includes("/runs?event=workflow_dispatch&")) {
      assert.ok(path.includes(`/code-quality.yml/runs?event=workflow_dispatch&head_sha=${head}&`));
      return { workflow_runs: dispatched };
    }
    assert.equal(call, `POST repos/${repository}/statuses/${named(path)?.headRefOid}`);
    assert.equal(body.context, REQUIRED_CHECK);
    assert.ok(body.description.length <= STATUS_DESCRIPTION_LIMIT);
    named(path).statuses[REQUIRED_CHECK] = body.state.toUpperCase();
    written.push(body.state);
    descriptions.push(body.description);
    return {};
  };
  return {
    api,
    logs,
    written,
    dispatched,
    descriptions,
    nodes,
    statuses: () => nodes.map(({ statuses }) => statuses[REQUIRED_CHECK] ?? null),
    shared: { api, repository, log: (line) => logs.push(line) },
  };
}

describe("the status a head's check runs owe (ADR-1000)", () => {
  for (const [name, checkRuns, state] of [
    ["no hold ever", [check(1, 1, "success")], undefined],
    ["an open hold", [check(1, 1, "success"), hold(2, 2)], "pending"],
    ["an open base-change hold", [check(1, 1, "success"), baseHold(2, 2)], "pending"],
    // The case GitHub admitted: Code quality ran again, so the hold is not the check run it counts.
    ["an open hold under a newer pass", [hold(1, 1), check(2, 2, "success")], "pending"],
    ["a settled hold and a newer pass", [hold(1, 1, "success"), check(2, 2, "success")], "success"],
    ["a hold that passed last", [check(1, 1, "failure"), hold(2, 2, "success")], "success"],
    ["a hold that failed last", [check(1, 1, "success"), hold(2, 2, "failure")], "failure"],
    ["a cancelled newest run", [hold(1, 1, "success"), check(2, 2, "cancelled")], "failure"],
    ["a newest run still going", [hold(1, 1, "failure"), check(2, 2)], undefined],
    // Neither GitHub's order of check runs nor their ids say which ended last.
    ["a hold with the higher id", [hold(3, 1, "failure"), check(2, 2, "success")], "success"],
    ["the newest listed first", [check(2, 2, "success"), hold(1, 1, "failure")], "success"],
    ["two that ended together", [hold(3, 1, "failure"), check(4, 1, "success")], "failure"],
    // The run a base change cancelled gives way with a pass, in a job that started after the hold
    // and ended before the base-change run gave its verdict (ADR-1033).
    [
      "a run that gave way under a failed base-change hold",
      [baseHold(1, 1, "failure", 5), check(2, 2, "success", null, 3)],
      "failure",
    ],
  ])
    it(`${name}: ${state ?? "none"}`, () => {
      assert.equal(owedGate(checkRuns)?.state, state);
    });

  it("links the open hold, or the run that gave the verdict", () => {
    const pass = check(2, 2, "success");
    assert.equal(owedGate([hold(1, 1), pass]).url, checkUrl(1));
    assert.equal(owedGate([hold(1, 1, "success"), pass]).url, checkUrl(2));
    assert.equal(owedGate([baseHold(1, 1, "failure", 5), pass]).url, checkUrl(1));
  });
});

it("repeats what a base-change hold says, as no sweep reruns it", async () => {
  assert.equal(owedGate([baseHold(1, 1)]).description, SUMMARIES[BASE_CHANGE_HOLD_TITLE]);
  assert.equal(owedGate([hold(1, 1)]).description, undefined);
  const github = gitHub([{ status: "SUCCESS" }]);
  const heads = [{ number: 1, head, gate: owedGate([baseHold(1, 1)]) }];
  await reconcileGates({ ...github.shared, heads });
  assert.deepEqual(github.descriptions, [SUMMARIES[BASE_CHANGE_HOLD_TITLE]]);
});

describe("reporting a dispatched run's verdict", () => {
  const report = (github, overrides = {}) =>
    reportVerdict({
      ...github.shared,
      headSha: head,
      verification: "success",
      runId: "42",
      runUrl,
      sleep: async () => {},
      ...overrides,
    });
  const unread = () => new GitHubCallError("HTTP 403", 403);

  it("writes the verdict on a commit no hold is open on", async () => {
    for (const checkRuns of [[], [hold(1, 1, "success"), check(2, 2, "success")]]) {
      const github = gitHub([{ checkRuns }]);
      assert.equal(await report(github), true);
      assert.deepEqual(github.written, ["success"]);
      assert.deepEqual(github.descriptions, ["Code quality run 42: success"]);
    }
  });

  it("leaves the status to a newer dispatched run of the commit (ADR-1033)", async () => {
    // The run it replaced still reports, now at any time: its failure must not follow the pass.
    const github = gitHub([{ status: "SUCCESS" }]);
    github.dispatched.push({ id: 43 }, { id: 42 }, { id: 9 });
    assert.equal(await report(github, { verification: "failure" }), true);
    assert.deepEqual(github.written, []);
    assert.match(github.logs[0], /left to run 43/u);
    assert.equal(await report(github, { runId: "43" }), true);
    assert.deepEqual(github.written, ["success"]);
  });

  it("writes nothing when the dispatched runs cannot be read, and fails", async () => {
    const github = gitHub([{ status: "PENDING" }], {
      refuse: { "GET repos/owner/lervo/actions/": [unread()] },
    });
    assert.equal(await report(github), false);
    assert.deepEqual(github.written, []);
    assert.match(github.logs[0], /^::error::ci_main_moved_verdict_unreported: .*HTTP 403/u);
  });

  it("keeps the status pending beside a hold that was open before", async () => {
    const github = gitHub([{ checkRuns: [hold(1, 1), check(2, 2, "success")], status: "PENDING" }]);
    assert.equal(await report(github), true);
    assert.deepEqual(github.written, ["pending"]);
  });

  it("takes a pass back when a hold opened while it was being written", async () => {
    const github = gitHub([{}]);
    const api = async (path, options) => {
      const answer = await github.api(path, options);
      if (options?.body?.state === "success") github.nodes[0].checkRuns.push(hold(1, 1));
      return answer;
    };
    assert.equal(await report(github, { api }), true);
    assert.deepEqual(github.written, ["success", "pending"]);
  });

  it("writes a failure beside an open hold, as it refuses the merge too", async () => {
    const github = gitHub([{ checkRuns: [hold(1, 1)], status: "PENDING" }]);
    assert.equal(await report(github, { verification: "failure" }), true);
    assert.deepEqual(github.written, ["failure"]);
  });

  it("writes no pass when the holds cannot be read, and fails", async () => {
    const github = gitHub([{ status: "PENDING" }], { refuse: { [READ_CHECKS]: [unread()] } });
    assert.equal(await report(github), false);
    assert.deepEqual(github.written, []);
    assert.match(github.logs[0], /^::error::ci_main_moved_verdict_unreported: .*HTTP 403/u);
  });

  it("tries a transient failure again", async () => {
    const github = gitHub([{}], {
      refuse: { [READ_CHECKS]: [new GitHubCallError("HTTP 502", 502)] },
    });
    assert.equal(await report(github), true);
    assert.deepEqual(github.written, ["success"]);
  });
});

it("closes the gate for a hold just opened", async () => {
  const github = gitHub([{}]);
  await closeGate(github.api, repository, head, runUrl);
  assert.deepEqual(github.statuses(), ["PENDING"]);
});

describe("settling the status with a verification's verdict", () => {
  const settling = (github, checkRuns, overrides = {}) =>
    settleGate({
      ...github.shared,
      headSha: head,
      checkRuns,
      settled: checkRuns.filter(({ status }) => status !== "completed"),
      verification: "success",
      runUrl,
      ...overrides,
    });

  it("writes the verdict of the holds it answered for", async () => {
    for (const verification of ["success", "failure"]) {
      const github = gitHub([{ checkRuns: [hold(1, 1, verification)], status: "PENDING" }]);
      assert.equal(await settling(github, [hold(1, 1)], { verification }), true);
      assert.deepEqual(github.written, [verification]);
    }
  });

  it("writes nothing for a head no hold named, nor beside a hold it did not complete", async () => {
    const github = gitHub([{ status: "PENDING" }]);
    assert.equal(await settling(github, [check(1, 1, "success")]), true);
    const mine = hold(1, 1);
    assert.equal(await settling(github, [mine, baseHold(2, 2)], { settled: [mine] }), true);
    assert.deepEqual(github.written, []);
  });

  it("takes a pass back when a push held the head while it was being written", async () => {
    // The push opened its hold and wrote `pending` just before this job wrote `success` over it.
    const github = gitHub([{ checkRuns: [hold(1, 1, "success"), hold(2, 2)], status: "PENDING" }]);
    assert.equal(await settling(github, [hold(1, 1)]), true);
    assert.deepEqual(github.written, ["success", "pending"]);
    assert.match(github.logs[0], /its status is pending again/u);
  });

  it("leaves the status refusing the merge when GitHub refuses the write", async () => {
    const github = gitHub([{ status: "PENDING" }], {
      refuse: { [WRITE_STATUS]: [new GitHubCallError("HTTP 403", 403)] },
    });
    assert.equal(await settling(github, [hold(1, 1)]), false);
    assert.deepEqual(github.statuses(), ["PENDING"]);
    assert.match(github.logs[0], /^::warning::ci_main_moved_status_unwritten: /u);
  });

  it("throws when a written pass could not be checked for a newer hold", async () => {
    const github = gitHub([{ status: "PENDING" }], {
      refuse: { [READ_CHECKS]: [new GitHubCallError("HTTP 502", 502)] },
    });
    await assert.rejects(settling(github, [hold(1, 1)]), /HTTP 502/u);
    assert.deepEqual(github.written, ["success"]);
  });
});

describe("the sweep's reconciliation", () => {
  const owes = (state) => ({ number: 1, head, gate: state ? { state, url: runUrl } : null });
  const reconcile = (github, heads) => reconcileGates({ ...github.shared, heads });

  for (const [status, state, written] of [
    ["PENDING", "pending", []],
    ["SUCCESS", "pending", ["pending"]],
    [undefined, "pending", ["pending"]],
    ["PENDING", "success", ["success"]],
    ["PENDING", "failure", ["failure"]],
    [undefined, "failure", ["failure"]],
    // Its check run admits it, so a verified head without a status costs no write.
    [undefined, "success", []],
    ["PENDING", undefined, []],
  ])
    it(`turns ${status ?? "no status"} into what is owed, ${state ?? "nothing"}`, async () => {
      const github = gitHub([{ status, checkRuns: [hold(1, 1, "success")] }]);
      assert.deepEqual(await reconcile(github, [owes(state)]), []);
      assert.deepEqual(github.written, written);
    });

  it("reads the status of the required name only", async () => {
    const github = gitHub([{ statuses: { "Another check": "PENDING" } }]);
    await reconcile(github, [owes("pending")]);
    assert.deepEqual(github.written, ["pending"]);
  });

  it("skips a head that moved, and asks nothing when no head owes a status", async () => {
    const moved = gitHub([{ sha: otherHead, status: "PENDING" }]);
    assert.deepEqual(await reconcile(moved, [owes("success")]), []);
    assert.deepEqual(moved.written, []);
    const idle = gitHub([{}], { refuse: { [READ_STATUSES]: [new Error("asked")] } });
    assert.deepEqual(await reconcile(idle, [owes(null)]), []);
  });

  it("takes a pass back when a push held the head meanwhile", async () => {
    const github = gitHub([{ status: "PENDING", checkRuns: [hold(1, 1, "success"), hold(2, 2)] }]);
    await reconcile(github, [owes("success")]);
    assert.deepEqual(github.written, ["success", "pending"]);
    assert.deepEqual(github.logs, ["#1: status pending -> pending"]);
  });

  it("goes on past a head it could not write, and reports it", async () => {
    const github = gitHub(
      [{ status: "SUCCESS" }, { number: 2, sha: otherHead, status: "SUCCESS" }],
      { refuse: { [WRITE_STATUS]: [new GitHubCallError("HTTP 403", 403)] } },
    );
    const heads = [owes("pending"), { ...owes("pending"), number: 2, head: otherHead }];
    assert.deepEqual(await reconcile(github, heads), [{ number: 1, outcome: "error" }]);
    assert.deepEqual(github.statuses(), ["SUCCESS", "PENDING"]);
  });

  it("reports an unread list, and stops at a spent budget", async () => {
    const unread = gitHub([{}], { refuse: { [READ_STATUSES]: [new Error("HTTP 502")] } });
    assert.deepEqual(await reconcile(unread, [owes("pending")]), [
      { number: "every", outcome: "error" },
    ]);
    for (const call of [READ_STATUSES, WRITE_STATUS]) {
      const spent = gitHub([{}], { refuse: { [call]: [new BudgetSpentError("spent")] } });
      await assert.rejects(reconcile(spent, [owes("pending")]), BudgetSpentError);
    }
  });
});
