import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { parseRequest, queueOf, requestDescription } from "../lib/landing-queue.mjs";
import { withdraw } from "../lib/landing-request.mjs";
import { requeue } from "../lib/landing-requeue.mjs";
import { landingStep } from "../lib/landing-step.mjs";
import { requestAndDrive } from "./fixtures/drive-landing.mjs";
import { landingGitHubDouble } from "./fixtures/landing-github-double.mjs";

const review = `pli_${"c".repeat(24)}`;
const template = "## Summary\n";
const MINUTE = 60_000;

/** `count` heads that ask to land, failing while `state.broken`, on a virtual clock. */
async function scene(count) {
  const cause = { broken: true };
  let clock = MINUTE;
  const now = () => clock;
  const double = landingGitHubDouble({ now, fails: (heads) => cause.broken && heads.length > 0 });
  const { github } = double;
  for (let number = 1; number <= count; number += 1) {
    double.add(number);
    await github.writeStatus(`h${number}`, "pending", requestDescription({ review }));
  }
  const drive = {
    template,
    readMainRed: () => ({ status: "none" }),
    readProofStop: () => null,
    now,
  };
  const step = async (port = github) => {
    clock += MINUTE;
    const queue = queueOf(await github.openPullRequests(), await github.loneBranches());
    return (await landingStep({ ...drive, github: port, queue })).step;
  };
  return {
    ...double,
    cause,
    drive,
    step,
    /** One step in which h1 is withdrawn just after the queue read `call`, before it writes. */
    async stepWithdrawnAt(call) {
      const read = async (...values) => {
        const answer = await github[call](...values);
        await withdraw({ github, head: "h1" });
        return answer;
      };
      return step({ ...github, [call]: read });
    },
    async steps(times) {
      for (let taken = 0; taken < times; taken += 1) {
        await step();
        double.finishRuns();
      }
    },
    status: (number) => double.state.statuses.get(`h${number}`),
  };
}

/** A scene in which the split of a failed landing wrote over the withdrawal of h1. */
async function coveredBySplit() {
  const queue = await scene(2);
  await queue.step();
  queue.finishRuns();
  assert.equal(await queue.stepWithdrawnAt("requiredChecks"), "split");
  assert.ok(parseRequest(queue.status(1)), "the split covered the withdrawal");
  queue.cause.broken = false;
  return queue;
}

describe("a withdrawal the queue writes over (ADR-1047)", () => {
  it("holds when a failed landing is split, and the other head lands", async () => {
    const queue = await coveredBySplit();
    await queue.steps(4);
    assert.deepEqual(queue.state.main, ["h2"]);
    assert.equal(queue.status(1).state, "error");
    assert.match(queue.status(1).description, /^landing_withdrawn: /u);
  });

  it("holds when a head that was set aside is released", async () => {
    const queue = await scene(1);
    const [verdict] = queue.state.mainRuns;
    Object.assign(verdict, { status: "in_progress", conclusion: null });
    await queue.step();
    queue.finishRuns();
    await queue.step();
    assert.equal(parseRequest(queue.status(1)).awaitsMain, 1001);
    Object.assign(verdict, { status: "completed", conclusion: "failure" });
    queue.state.mainRuns.push({
      ...verdict,
      id: 2,
      conclusion: "success",
      created_at: new Date(10 * MINUTE).toISOString(),
    });
    queue.cause.broken = false;
    await queue.stepWithdrawnAt("mainRuns");
    assert.deepEqual(parseRequest(queue.status(1)), { review }, "the release covered it");
    await queue.steps(4);
    assert.deepEqual(queue.state.main, []);
    assert.equal(queue.status(1).state, "error");
  });

  it("holds when a slow driver writes after the next landing opened", async () => {
    const queue = await scene(1);
    queue.cause.broken = false;
    assert.equal(await queue.step(), "opened");
    await withdraw({ github: queue.github, head: "h1" });
    await requeue({ github: queue.github, head: "h1", request: { review, limit: 1 }, link: "x" });
    queue.finishRuns();
    assert.equal(await queue.step(), "members_changed");
    assert.deepEqual(queue.state.main, []);
    assert.equal(queue.status(1).state, "error");
  });

  it("ends when the requester asks again, under the same review too", async () => {
    const queue = await coveredBySplit();
    const outcome = await requestAndDrive({
      ...queue.drive,
      github: queue.github,
      number: 1,
      head: "h1",
      review,
      log: () => {},
      sleep: async () => queue.finishRuns(),
    });
    assert.equal(outcome.code, "landing_landed");
    assert.ok(queue.state.main.includes("h1"));
  });

  it("reads the history only of a head the queue wrote on", async () => {
    const queue = await scene(2);
    const read = [];
    const { landingStatuses } = queue.github;
    queue.github.landingStatuses = (head) => {
      read.push(head);
      return landingStatuses(head);
    };
    await requeue({ github: queue.github, head: "h2", request: { review }, link: "x" });
    queue.cause.broken = false;
    await queue.steps(2);
    assert.deepEqual(queue.state.main, ["h1", "h2"]);
    assert.deepEqual(read, ["h2", "h2"]);
  });
});
