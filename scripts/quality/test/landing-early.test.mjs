import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { STATUS_DESCRIPTION_LIMIT } from "../lib/ci-github-rest.mjs";
import { landingMembers } from "../lib/landing-pull-request.mjs";
import { parseRequest, queueOf, requestDescription } from "../lib/landing-queue.mjs";
import { withdraw } from "../lib/landing-request.mjs";
import { landingStep } from "../lib/landing-step.mjs";
import { SILENCE_LIMIT_MS } from "../lib/landing-verdict.mjs";
import { requestAndDrive } from "./fixtures/drive-landing.mjs";
import { landingGitHubDouble } from "./fixtures/landing-github-double.mjs";

const review = `pli_${"c".repeat(24)}`;
const template = "## Summary\n\n## Risk and recovery\n";

/** The double with head h1, which asked before its checks passed; `run` is its Code quality run. */
function early({ run, ...options } = {}) {
  let clock = 0;
  const double = landingGitHubDouble({ now: () => clock, ...options });
  double.add(1, { passed: false });
  if (run) double.state.runs.push({ id: 1, head: "h1", run_attempt: 1, html_url: "run/1", ...run });
  const request = (number, values = {}) =>
    double.github.writeStatus(
      `h${number}`,
      "pending",
      requestDescription({ review, awaitsPass: number === 1, ...values }),
    );
  return {
    ...double,
    request,
    status: () => double.state.statuses.get("h1"),
    pass: () => Object.assign(double.state.pullRequests.get(1), { passed: true }),
    joined: () => double.landings().flatMap(({ body }) => landingMembers(body)),
    async step({ red = false, at } = {}) {
      clock = at ?? clock + 1;
      const queue = queueOf(await double.github.openPullRequests());
      const readMainRed = () => ({ status: red ? "read" : "none" });
      const now = () => clock;
      return (
        await landingStep({
          github: double.github,
          queue,
          readMainRed,
          readProofStop: () => null,
          template,
          now,
        })
      ).step;
    },
  };
}
const RUNNING = { status: "in_progress", conclusion: null };
const FAILED = { status: "completed", conclusion: "failure" };

describe("a head that asks to land before its checks passed (ADR-1190)", () => {
  it("waits without holding back another head, and lands with the next once it passed", async () => {
    const queue = early({ run: RUNNING });
    await queue.request(1);
    assert.equal(await queue.step(), "awaits_pass");
    queue.add(2);
    await queue.request(2);
    assert.equal(await queue.step(), "opened");
    assert.deepEqual(
      queue.joined().map(({ number }) => number),
      [2],
    );
    // It passes while the other one lands, and joins the landing after it.
    queue.pass();
    assert.equal(await queue.step(), "verifying");
    assert.deepEqual(parseRequest(queue.status()), { review });
    queue.finishRuns();
    assert.equal(await queue.step(), "merged");
    assert.equal(await queue.step(), "opened");
    assert.deepEqual(
      queue.joined().map(({ number }) => number),
      [1],
    );
  });

  it("leaves the queue with the reason once its checks ended without a pass", async () => {
    for (const [scene, reason] of [
      [{ run: FAILED }, "Code quality failed"],
      [{ run: { ...RUNNING, jobFailed: true } }, "Code quality failed"],
      [{ run: { ...RUNNING, timedOutJob: "Tests (shard 1/6)" } }, "ran out of time"],
      [{ run: RUNNING, leaks: () => true }, '"GitGuardian Security Checks" failed'],
      [
        { run: { status: "completed", conclusion: "cancelled", run_attempt: 3 } },
        "stopped 3 times",
      ],
    ]) {
      const queue = early(scene);
      await queue.request(1);
      assert.equal(await queue.step(), "awaits_pass", reason);
      const { state, description } = queue.status();
      assert.equal(state, "failure", reason);
      assert.match(description, /^landing_head_not_passed: .* on this head\. /u);
      assert.ok(description.includes(reason), description);
      assert.ok(description.length <= STATUS_DESCRIPTION_LIMIT, description);
    }
  });

  it("costs no call of its own while its checks go on", async () => {
    const queue = early({ run: RUNNING });
    await queue.request(1);
    Object.assign(queue.state.pullRequests.get(1), { checking: true });
    queue.github.passed = () => assert.fail("read");
    assert.equal(await queue.step(), "awaits_pass");
  });

  it("starts a run again that ended without a verdict", async () => {
    const queue = early({ run: { status: "completed", conclusion: "cancelled" } });
    await queue.request(1);
    await queue.step();
    assert.deepEqual(parseRequest(queue.status()), { review, awaitsPass: true });
    assert.equal(queue.state.runs[0].run_attempt, 2);
  });

  it("waits for a run that has not started, but not for ever, and not where none can start", async () => {
    const queue = early();
    // The time counts from the request, however old the head's other checks are.
    assert.equal(await queue.step({ at: SILENCE_LIMIT_MS }), "empty");
    await queue.request(1);
    await queue.step({ at: 2 * SILENCE_LIMIT_MS - 1 });
    assert.ok(parseRequest(queue.status()));
    await queue.step({ at: 2 * SILENCE_LIMIT_MS });
    assert.match(queue.status().description, /no check moved for 2 hours/u);

    const conflicting = early();
    Object.assign(conflicting.state.pullRequests.get(1), { mergeState: "DIRTY" });
    await conflicting.request(1);
    await conflicting.step();
    assert.match(conflicting.status().description, /^landing_conflicts_with_main: /u);
  });

  it("is not judged while main is red, whose break fails every head on it", async () => {
    const queue = early({ run: FAILED });
    await queue.request(1);
    assert.equal(await queue.step({ red: true }), "awaits_pass");
    assert.ok(parseRequest(queue.status()));
  });

  it("stays out when its requester withdrew it while the queue noted the pass", async () => {
    const queue = early({ run: RUNNING });
    await queue.request(1);
    queue.pass();
    const { writeStatus } = queue.github;
    // The withdrawal lands between the queue's reading and its writing.
    queue.github.writeStatus = async (...status) => {
      queue.github.writeStatus = writeStatus;
      await withdraw({ github: queue.github, head: "h1" });
      await writeStatus(...status);
    };
    await queue.step();
    assert.ok(parseRequest(queue.status()), "the queue's note covered the withdrawal");
    assert.equal(await queue.step(), "nothing_to_join");
    assert.match(queue.status().description, /^landing_withdrawn: /u);
  });

  it("is asked for once: the command waits for the pass and drives the head to main", async () => {
    const queue = early({ run: RUNNING });
    const logs = [];
    const outcome = await requestAndDrive({
      ...{ number: 1, head: "h1", review, template, github: queue.github },
      readMainRed: () => ({ status: "none" }),
      readProofStop: () => null,
      now: () => 1,
      log: (line) => logs.push(line),
      async sleep() {
        if (logs.length === 2) queue.pass();
        queue.finishRuns();
      },
    });
    assert.equal(outcome.code, "landing_landed");
    assert.equal(logs[0], "landing_waits: no landing is open, 1 asked for.");
    assert.equal(logs.at(-1), "landing_waits: #1001 is being verified, 1 asked for.");
  });
});
