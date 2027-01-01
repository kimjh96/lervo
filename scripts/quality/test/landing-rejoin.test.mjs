import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { landingMembers } from "../lib/landing-pull-request.mjs";
import { parseRequest, queueOf, requestDescription } from "../lib/landing-queue.mjs";
import { rejoin } from "../lib/landing-rejoin.mjs";
import { landingTurns, withdraw } from "../lib/landing-request.mjs";
import { landingStep } from "../lib/landing-step.mjs";
import { approvedIn, landingGitHubDouble } from "./fixtures/landing-github-double.mjs";

const review = `pli_${"c".repeat(24)}`;
const cause = `pli_${"e".repeat(24)}`;

/** `count` waiting heads whose first landing, #`failed`, fails for a cause outside all of them. */
async function flaked(count) {
  const flake = { on: true };
  const double = landingGitHubDouble({ fails: (heads) => flake.on && heads.length > 0 });
  const { github } = double;
  for (let number = 1; number <= count; number += 1) {
    double.add(number);
    await github.writeStatus(`h${number}`, "pending", requestDescription({ review }));
  }
  const step = async () => {
    const queue = queueOf(await github.openPullRequests(), await github.loneBranches());
    const readMainRed = () => ({ status: "none" });
    return (
      await landingStep({
        github,
        queue,
        readMainRed,
        readProofStop: () => null,
        template: "## Summary\n",
      })
    ).step;
  };
  await step();
  const failed = double.landings()[0].number;
  double.finishRuns();
  assert.equal(await step(), "split");
  flake.on = false;
  const request = (number) => parseRequest(double.state.statuses.get(`h${number}`));
  return { ...double, flake, failed, step, request };
}

describe("letting a wrongly split landing stand again (ADR-1080)", () => {
  it("lands all heads with one more run, and leaves the cause on the failed landing", async () => {
    const queue = await flaked(6);
    assert.deepEqual(queue.request(1), { review, limit: 3 });
    const outcome = await rejoin({ github: queue.github, landing: queue.failed, cause });
    assert.deepEqual([outcome.code, outcome.exitCode], ["landing_rejoined", 0]);
    await queue.step();
    const [landing] = queue.landings();
    assert.equal(landingMembers(landing.body).length, 6);
    queue.finishRuns();
    assert.equal(await queue.step(), "merged");
    assert.equal(queue.state.runs.length, 2);
    const [{ number, body }] = queue.state.comments;
    assert.equal(number, queue.failed);
    assert.ok(body.includes(cause), body);
  });

  it("leaves a head that waits for main to its requester, who withdraws it and asks again", async () => {
    const queue = await flaked(2);
    queue.flake.on = true;
    queue.state.mainRuns.push({ ...queue.state.mainRuns[0], id: 9, status: "in_progress" });
    queue.state.mainRuns.at(-1).created_at = new Date().toISOString();
    await queue.step();
    queue.finishRuns();
    await queue.step();
    assert.deepEqual(queue.request(1), { review, awaitsMain: queue.state.runs[1].id });
    await rejoin({ github: queue.github, landing: queue.failed, cause });
    assert.ok(queue.request(1).awaitsMain);
    await withdraw({ github: queue.github, head: "h1" });
    const turns = landingTurns({
      github: queue.github,
      readApproval: approvedIn(review),
      log: () => {},
    });
    await turns.ask({ number: 1, head: "h1", review });
    assert.deepEqual(queue.request(1), { review });
  });

  it("does not bring back a head withdrawn meanwhile", async () => {
    const queue = await flaked(2);
    const read = queue.github.openPullRequests;
    queue.github.openPullRequests = async () => {
      const answer = await read();
      queue.github.openPullRequests = read;
      await withdraw({ github: queue.github, head: "h1" });
      return answer;
    };
    await rejoin({ github: queue.github, landing: queue.failed, cause });
    await queue.step();
    queue.finishRuns();
    await queue.step();
    assert.deepEqual(queue.state.main, ["h2"]);
  });

  it("leaves alone what a later landing gave a head", async () => {
    const queue = await flaked(4);
    queue.flake.on = true;
    await queue.step();
    queue.finishRuns();
    await queue.step();
    const outcome = await rejoin({ github: queue.github, landing: queue.failed, cause });
    assert.match(outcome.text, /^#3, #4 can land/u);
    assert.deepEqual(queue.request(1), { review, limit: 1 });
    assert.deepEqual(queue.request(3), { review });
  });

  it("refuses with its own code, and writes nothing", async () => {
    const queue = await flaked(4);
    const written = queue.state.statuses.written.length;
    await queue.step();
    const open = queue.landings()[0].number;
    for (const [values, code] of [
      [{ landing: queue.failed, cause: "a flaky test" }, "landing_cause_missing"],
      [{ landing: Number.NaN, cause }, "landing_arguments"],
      [{ landing: 1, cause }, "landing_not_failed"],
      [{ landing: open, cause }, "landing_not_failed"],
    ]) {
      const outcome = await rejoin({ github: queue.github, ...values });
      assert.deepEqual([outcome.code, outcome.exitCode], [code, 2]);
    }
    assert.equal(queue.state.statuses.written.length, written);
    await rejoin({ github: queue.github, landing: queue.failed, cause });
    const again = await rejoin({ github: queue.github, landing: queue.failed, cause });
    assert.equal(again.code, "landing_nothing_held_back");
    assert.equal(queue.state.comments.length, 1);
  });
});
