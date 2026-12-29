import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { GitHubCallError, STATUS_DESCRIPTION_LIMIT } from "../lib/ci-github-rest.mjs";
import { LandingGitError } from "../lib/landing-git-merge.mjs";
import { landingMembers } from "../lib/landing-pull-request.mjs";
import {
  OPENING_WINDOW_MS,
  parseRequest,
  queueOf,
  requestDescription,
} from "../lib/landing-queue.mjs";
import { withdraw } from "../lib/landing-request.mjs";
import { landingStep } from "../lib/landing-step.mjs";
import { CANCELLED_RUN, RUN_ATTEMPTS_LIMIT, SILENCE_LIMIT_HOURS } from "../lib/landing-verdict.mjs";
import { requestAndDrive } from "./fixtures/drive-landing.mjs";
import { approvedIn, landingGitHubDouble } from "./fixtures/landing-github-double.mjs";

const review = `pli_${"c".repeat(24)}`;
const template = "## Summary\n\n## Risk and recovery\n";

/** The double with `count` heads that ask to land, h1 first. */
function waiting(count, options) {
  const double = landingGitHubDouble({ now: () => clock, ...options });
  for (let number = 1; number <= count; number += 1) {
    double.add(number);
    ask(double, number);
  }
  return double;
}
const ask = (double, number) =>
  double.github.writeStatus(`h${number}`, "pending", requestDescription({ review }));
let clock = 0;
const readQueue = async (double) => queueOf(await double.github.openPullRequests());
/** One step on the queue as it stands, or on an earlier `queue` another driver read. */
const step = async (double, { red = false, queue, log } = {}) =>
  (
    await landingStep({
      github: double.github,
      queue: queue ?? (await readQueue(double)),
      readMainRed: () => ({ status: red ? "read" : "none" }),
      ...{ template, log },
      now: () => (clock += 1),
    })
  ).step;
/** Steps until nothing waits, each run ending between two steps; returns the steps. */
async function drain(double) {
  const steps = [];
  while (steps.length < 60) {
    steps.push(await step(double));
    if (steps.at(-1) === "empty") return steps;
    double.finishRuns();
  }
  throw new Error(`the queue did not empty: ${steps.join(", ")}`);
}
const joined = ({ body }) => landingMembers(body).map(({ number }) => number);

describe("the steps of a landing (ADR-1047)", () => {
  it("lands ten waiting heads with one verification", async () => {
    const double = waiting(10);
    assert.deepEqual(await drain(double), ["opened", "merged", "empty"]);
    assert.equal(double.state.runs.length, 1);
    for (let number = 1; number <= 10; number += 1)
      assert.equal((await double.github.pullRequest(number)).merged, true);
  });

  it("needs a landing for each ten heads, not for each head", async () => {
    const double = waiting(35);
    await drain(double);
    assert.equal(double.state.runs.length, 4);
  });

  it("merges nothing before the joined result passed", async () => {
    const double = waiting(2);
    await step(double);
    assert.equal(await step(double), "verifying");
    assert.deepEqual(double.state.main, []);
  });

  it("finds the one head that fails, lands the others, and says why it left", async () => {
    for (const culprit of [1, 4, 10]) {
      const double = waiting(10, { fails: (heads) => heads.includes(`h${culprit}`) });
      await drain(double);
      assert.equal(double.state.main.length, 9, `culprit ${culprit}`);
      const { state, description } = double.state.statuses.get(`h${culprit}`);
      assert.equal(state, "failure");
      assert.match(description, /^landing_checks_failed: .* Fix it and ask again\. .*run\/\d+$/u);
      assert.ok(description.length <= STATUS_DESCRIPTION_LIMIT, description);
      assert.ok(double.state.runs.length <= 9, `${double.state.runs.length} runs`);
    }
  });

  it("catches two heads that only fail together, and lands one of them", async () => {
    const double = waiting(4, {
      fails: (heads) => heads.includes("h2") && heads.includes("h3"),
    });
    await drain(double);
    assert.deepEqual(double.state.main.toSorted(), ["h1", "h2", "h4"]);
    assert.equal(double.state.statuses.get("h3").state, "failure");
  });

  it("leaves a head that conflicts with another for the next landing", async () => {
    const double = waiting(3, { conflicts: [["h1", "h2"]] });
    await step(double);
    assert.deepEqual(joined(double.landings()[0]), [1, 3]);
    double.finishRuns();
    await step(double);
    // By then `main` holds h1, so h2 conflicts with it and its author has to merge `main`.
    assert.equal(await step(double), "nothing_to_join");
    assert.match(double.state.statuses.get("h2").description, /^landing_conflicts_with_main/u);
    assert.equal(double.state.branches.size, 1);
    assert.equal(await step(double), "empty");
  });

  it("closes a landing when a joined head was pushed, withdrawn, or merged", async () => {
    const changes = {
      pushed: (double) => (double.state.pullRequests.get(1).head = "h1-new"),
      withdrawn: (double) => withdraw({ github: double.github, head: "h1" }),
      merged: (double) => (double.state.pullRequests.get(1).state = "closed"),
    };
    for (const [name, change] of Object.entries(changes)) {
      const double = waiting(3);
      await step(double);
      await change(double);
      double.finishRuns();
      assert.equal(await step(double), "members_changed", name);
      await step(double);
      assert.deepEqual(joined(double.landings()[0]), [2, 3], name);
    }
  });

  it("opens one landing when several drivers read the same queue", async () => {
    const double = waiting(3);
    const queue = await readQueue(double);
    assert.equal(await step(double, { queue }), "opened");
    assert.equal(await step(double, { queue }), "opening_elsewhere");
    assert.equal(double.landings().length, 1);
    assert.equal(double.state.runs.length, 1);
  });

  it("opens the landing again once a branch a dead driver left has aged", async () => {
    const double = waiting(1);
    const died = { ...double, github: { ...double.github, open: () => new Promise(() => {}) } };
    void step(died);
    while (double.state.branches.size === 0) await Promise.resolve();
    assert.equal(await step(double), "opening_elsewhere");
    clock += OPENING_WINDOW_MS;
    assert.equal(await step(double), "opened");
  });

  it("keeps the older of two landings and stops the checks of the other", async () => {
    const double = waiting(2);
    const queue = await readQueue(double);
    await step(double);
    // Another request arrived between the two reads, so the second driver builds another branch.
    double.add(3);
    await ask(double, 3);
    await step(double, { queue: { ...queue, requests: (await readQueue(double)).requests } });
    const [older, newer] = double.landings();
    assert.ok(newer);
    await step(double);
    assert.deepEqual(double.landings(), [older]);
    assert.deepEqual(
      double.state.runs.map(({ status }) => status),
      ["in_progress", "completed"],
    );
  });

  it("waits on a held landing and merges it once it is verified again", async () => {
    const double = waiting(2, { held: 1 });
    await step(double);
    double.finishRuns();
    assert.equal(await step(double), "merge_refused");
    assert.equal(double.landings().length, 1);
    assert.equal(await step(double), "merged");
  });

  it("builds a landing again when main conflicts with it, blaming no head", async () => {
    const double = waiting(2, { fails: () => true });
    await step(double);
    double.finishRuns();
    double.landings()[0].mergeState = "DIRTY";
    assert.equal(await step(double), "conflicts_with_main");
    assert.deepEqual(parseRequest(double.state.statuses.get("h1")), { review });
  });

  it("does not read a failure before GitHub knows whether main conflicts", async () => {
    const double = waiting(2, { fails: () => true });
    await step(double);
    double.finishRuns();
    double.landings()[0].mergeState = "UNKNOWN";
    assert.equal(await step(double), "verifying");
  });

  const cancel = (double, { jobFailed = false } = {}) =>
    Object.assign(double.state.runs.at(-1), {
      status: "completed",
      conclusion: CANCELLED_RUN,
      jobFailed,
    });

  it("starts a cancelled run again, which no hold asks the sweep to do", async () => {
    const double = waiting(3);
    await step(double);
    cancel(double);
    assert.equal(await step(double), "reran");
    assert.equal(await step(double), "verifying");
    double.finishRuns();
    assert.equal(await step(double), "merged");
    assert.equal(double.state.main.length, 3);
  });

  it("waits for the sweep when a held landing's rerun is cancelled, and splits nothing", async () => {
    const double = waiting(10);
    await step(double);
    const [run] = double.state.runs;
    double.state.onHold = true;
    // Each newer main cancels the rerun of the one before it (ADR-0997).
    for (let moved = 0; moved <= RUN_ATTEMPTS_LIMIT; moved += 1) {
      cancel(double);
      assert.equal(await step(double), "verifying");
      await double.github.rerun(run.id);
    }
    double.state.onHold = false;
    double.finishRuns();
    assert.equal(await step(double), "merged");
    assert.equal(double.state.runs.length, 1);
    assert.equal(double.state.main.length, 10);
  });

  it("splits a cancelled landing at once when one of its jobs had failed", async () => {
    const double = waiting(1);
    await step(double);
    cancel(double, { jobFailed: true });
    assert.equal(await step(double), "split");
    assert.match(double.state.statuses.get("h1").description, /^landing_checks_failed: /u);
  });

  it("ends a landing that cannot pass while its other jobs still run", async () => {
    const scenes = {
      landing_checks_failed: { jobFailed: true },
      landing_job_timed_out: { timedOutJob: "Release manifest and SBOM" },
    };
    for (const [code, found] of Object.entries(scenes)) {
      const double = waiting(2);
      await step(double);
      Object.assign(double.state.runs[0], found);
      assert.equal(await step(double), "split", code);
      assert.equal(double.state.runs[0].status, "completed", code);
      assert.equal(double.state.runs[0].run_attempt, 1, code);
      assert.equal(parseRequest(double.state.statuses.get("h1")).limit, 1, code);
      await step(double);
      Object.assign(double.state.runs[1], found);
      assert.equal(await step(double), "split", code);
      const { description } = double.state.statuses.get("h1");
      assert.ok(description.startsWith(`${code}: `), description);
      assert.ok(description.length <= STATUS_DESCRIPTION_LIMIT, description);
    }
  });

  it("splits a landing whose run keeps stopping, and says so to a head alone", async () => {
    const double = waiting(1);
    await step(double);
    for (let attempt = 1; attempt < RUN_ATTEMPTS_LIMIT; attempt += 1) {
      cancel(double);
      assert.equal(await step(double), "reran");
    }
    cancel(double);
    assert.equal(await step(double), "split");
    assert.match(double.state.statuses.get("h1").description, /^landing_checks_stopped: /u);
  });

  it("finds the head another required check fails, and lands the others", async () => {
    const double = waiting(3, { leaks: (heads) => heads.includes("h2") });
    await drain(double);
    assert.deepEqual(double.state.main.toSorted(), ["h1", "h3"]);
    const { state, description } = double.state.statuses.get("h2");
    assert.equal(state, "failure");
    assert.match(description, /^landing_required_check_failed: "GitGuardian Security Checks" /u);
    assert.ok(description.length <= STATUS_DESCRIPTION_LIMIT, description);
  });

  it("closes a landing whose checks never start, or do not start again, once it is silent", async () => {
    const scenes = {
      "never started": [{ starts: false }, () => {}],
      "not started again": [{ reruns: false }, cancel],
    };
    for (const [name, [options, end]] of Object.entries(scenes)) {
      const double = waiting(2, options);
      await step(double);
      end(double);
      assert.equal(await step(double), "verifying", name);
      clock += SILENCE_LIMIT_HOURS * 3_600_000;
      assert.equal(await step(double), "split", name);
      assert.equal(parseRequest(double.state.statuses.get("h1")).limit, 1, name);
      await step(double);
      end(double);
      clock += SILENCE_LIMIT_HOURS * 3_600_000;
      assert.equal(await step(double), "split", name);
      const { description } = double.state.statuses.get("h1");
      assert.match(description, /^landing_checks_silent: /u, name);
      assert.ok(description.length <= STATUS_DESCRIPTION_LIMIT, description);
    }
  });

  it("lands the other heads while Git has no answer for one, which stays in the queue", async () => {
    const double = waiting(3);
    const { join } = double.github;
    double.github.join = async (branch, head, message) => {
      if (head === "h1") throw new LandingGitError(["merge-tree"], "bad object");
      return join(branch, head, message);
    };
    const logs = [];
    assert.equal(await step(double, { log: (line) => logs.push(line) }), "opened");
    assert.match(logs[0], /^landing_head_waits: #1 .*git merge-tree: bad object/u);
    double.finishRuns();
    assert.equal(await step(double), "merged");
    assert.deepEqual(double.state.main, ["h2", "h3"]);
    assert.equal((await readQueue(double)).requests.length, 1);
    // Alone, nothing can land, so the driver counts its failures.
    const branches = double.state.branches.size;
    await assert.rejects(step(double), LandingGitError);
    assert.equal(double.state.branches.size, branches);
  });

  it("takes a head whose merge GitHub changed out of the queue, with its own code", async () => {
    const double = waiting(3, { changes: ["h2"] });
    assert.deepEqual(await drain(double), ["opened", "merged", "empty"]);
    assert.deepEqual(double.state.main, ["h1", "h3"]);
    const { state, description } = double.state.statuses.get("h2");
    assert.equal(state, "failure");
    assert.match(description, /^landing_merge_changed: /u);
    assert.ok(description.length <= STATUS_DESCRIPTION_LIMIT, description);
  });

  it("takes only the head GitHub refuses to join out of the queue", async () => {
    for (const refused of ["h1", "h2", "h3"]) {
      const double = waiting(3, { refuses: [refused] });
      assert.deepEqual(await drain(double), ["opened", "merged", "empty"]);
      assert.equal(double.state.main.length, 2, refused);
      const { state, description } = double.state.statuses.get(refused);
      assert.equal(state, "failure");
      assert.match(description, /^landing_join_refused: .*HTTP 404/u);
      assert.ok(description.length <= STATUS_DESCRIPTION_LIMIT, description);
    }
  });

  it("opens nothing on a red main, and blames no head for a failure there", async () => {
    const double = waiting(2, { fails: () => true });
    assert.equal(await step(double, { red: true }), "main_red");
    assert.equal(double.state.runs.length, 0);
    await step(double);
    double.finishRuns();
    assert.equal(await step(double, { red: true }), "main_red");
    assert.deepEqual(double.landings(), []);
    assert.deepEqual(parseRequest(double.state.statuses.get("h1")), { review });
  });

  it("leaves no branch behind when the pull request could not be opened", async () => {
    const double = waiting(2);
    double.github.open = async () => {
      throw new GitHubCallError("HTTP 422", 422);
    };
    await assert.rejects(step(double), /HTTP 422/u);
    assert.equal(double.state.branches.size, 0);
  });
});

describe("asking for a head to land", () => {
  function drive(double, overrides = {}) {
    const logs = [];
    const run = requestAndDrive({
      github: double.github,
      number: 1,
      head: "h1",
      review,
      template,
      readMainRed: () => ({ status: "none" }),
      log: (line) => logs.push(line),
      sleep: async () => double.finishRuns(),
      ...overrides,
    });
    return run.then((outcome) => ({ ...outcome, logs }));
  }
  const one = (extra) => {
    const double = landingGitHubDouble();
    double.add(1, extra);
    return double;
  };

  it("asks, drives the queue, and ends when the head is on main", async () => {
    const double = one();
    const { code, exitCode, logs } = await drive(double);
    assert.deepEqual([code, exitCode], ["landing_landed", 0]);
    assert.deepEqual(logs, ["landing_step opened", "landing_step merged #1001"]);
  });

  it("refuses with its own code what may not land, and asks for nothing", async () => {
    const cases = [
      [one(), { review: "approved" }, "landing_review_missing"],
      [one({ draft: true }), {}, "landing_not_open"],
      [one({ state: "closed" }), {}, "landing_not_open"],
      [one(), { head: "h0" }, "landing_head_moved"],
      [one({ passed: false }), {}, "landing_not_passed"],
      [
        one(),
        { readApproval: () => ({ approved: false, records: [], unknown: [] }) },
        "landing_not_approved",
      ],
      [one(), { readApproval: approvedIn(`pli_${"d".repeat(24)}`) }, "landing_review_mismatch"],
      [one(), { readApproval: () => ({ unread: "work_usage: x" }) }, "landing_approval_unread"],
    ];
    for (const [double, overrides, code] of cases) {
      const outcome = await drive(double, overrides);
      assert.deepEqual([outcome.code, outcome.exitCode], [code, 2]);
      assert.equal(double.state.statuses.size, 0);
    }
  });

  it("ends with the reason when the head left the queue or was replaced", async () => {
    const failing = landingGitHubDouble({ fails: (heads) => heads.includes("h1") });
    failing.add(1);
    const left = await drive(failing);
    assert.deepEqual([left.code, left.exitCode], ["landing_left_queue", 3]);
    assert.match(left.text, /^landing_checks_failed/u);

    const pushed = one();
    const replaced = await drive(pushed, {
      sleep: async () => (pushed.state.pullRequests.get(1).head = "h1-new"),
    });
    assert.deepEqual([replaced.code, replaced.exitCode], ["landing_head_replaced", 4]);
  });

  it("keeps the limit a failed landing gave a head that asks again", async () => {
    const double = one();
    await double.github.writeStatus("h1", "pending", requestDescription({ review, limit: 2 }));
    const other = `pli_${"d".repeat(24)}`;
    await drive(double, { review: other });
    assert.deepEqual(parseRequest(double.state.statuses.get("h1")), { review: other, limit: 2 });
  });

  it("says so when GitHub keeps refusing a merge the checks allow", async () => {
    const double = landingGitHubDouble({ held: 100 });
    double.add(1);
    const { code, exitCode, text } = await drive(double);
    assert.deepEqual([code, exitCode], ["landing_merge_refused", 5]);
    assert.match(text, /#1001 15 times in a row/u);
    assert.deepEqual(parseRequest(double.state.statuses.get("h1")), { review });
  });

  it("reads its own head from GitHub only when the queue does not show it", async () => {
    const double = one();
    const reads = [];
    for (const name of ["openPullRequests", "pullRequest", "landingStatus"]) {
      const read = double.github[name];
      double.github[name] = (...values) => {
        reads.push(name);
        return read(...values);
      };
    }
    await drive(double);
    const [refusal, standing, ...steps] = reads;
    assert.deepEqual([refusal, standing], ["pullRequest", "landingStatus"]);
    assert.deepEqual(steps, [
      "openPullRequests", // opens the landing
      "openPullRequests",
      "pullRequest", // the landing's own, which merges
      "openPullRequests",
      "pullRequest", // the asked head left the queue
    ]);
  });

  it("waits two minutes for each head that waits, ten at most", async () => {
    for (const [heads, minutes] of [
      [1, 2],
      [3, 6],
      [35, 10],
    ]) {
      const double = waiting(heads);
      const pauses = [];
      await drive(double, {
        sleep: async (ms) => {
          pauses.push(ms / 60_000);
          double.finishRuns();
        },
      });
      assert.equal(pauses[0], minutes, `${heads} heads`);
    }
  });

  it("still waits two minutes when the queue shows no head, as GitHub's list can lag", async () => {
    const double = one();
    const { openPullRequests } = double.github;
    double.github.openPullRequests = async () => [];
    const pauses = [];
    await drive(double, {
      sleep: async (ms) => {
        pauses.push(ms / 60_000);
        double.github.openPullRequests = openPullRequests;
        double.finishRuns();
      },
    });
    assert.equal(pauses[0], 2);
  });

  it("goes on after a failed call, gives up after fifteen in a row, and hides no other error", async () => {
    const flaky = one();
    const { openPullRequests } = flaky.github;
    let failures = 14;
    flaky.github.openPullRequests = async () => {
      if (failures-- > 0) throw new GitHubCallError("HTTP 502", 502);
      return openPullRequests();
    };
    const { code, logs } = await drive(flaky);
    assert.equal(code, "landing_landed");
    assert.equal(logs.filter((line) => line.startsWith("landing_step_failed")).length, 14);

    const down = one();
    down.github.openPullRequests = async () => {
      throw new GitHubCallError("HTTP 502", 502);
    };
    await assert.rejects(drive(down), /HTTP 502/u);

    const gitless = one();
    const { join } = gitless.github;
    let gone = 1;
    gitless.github.join = async (...values) => {
      if (gone-- > 0) throw new LandingGitError(["fetch"], "could not resolve host");
      return join(...values);
    };
    const answered = await drive(gitless);
    assert.equal(answered.code, "landing_landed");
    assert.match(answered.logs[0], /^landing_step_failed: git fetch: could not resolve host/u);

    const broken = one();
    broken.github.openPullRequests = async () => {
      throw new TypeError("defect");
    };
    await assert.rejects(drive(broken), /defect/u);
  });
});
