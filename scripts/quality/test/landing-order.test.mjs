import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { LandingGitError } from "../lib/landing-git-merge.mjs";
import { LANDING_SIZE, nextBatch } from "../lib/landing-order.mjs";
import { landingMembers } from "../lib/landing-pull-request.mjs";
import { isUrgent, queueOf, requestDescription, urgentDescription } from "../lib/landing-queue.mjs";
import { withdraw } from "../lib/landing-request.mjs";
import { landingStep } from "../lib/landing-step.mjs";
import { requestAndDrive } from "./fixtures/drive-landing.mjs";
import { landingGitHubDouble } from "./fixtures/landing-github-double.mjs";

const review = `pli_${"c".repeat(24)}`;
const cause = `pli_${"d".repeat(24)}`;
const template = "## Summary\n";
const MINUTE = 60_000;
const at = (minute) => new Date(minute * MINUTE).toISOString();
/** `count` requests from #100 on, asked for in the order of their numbers. */
const requests = (count, extra = () => ({})) =>
  Array.from({ length: count }, (_, index) => ({
    number: 100 + index,
    askedAt: at(index),
    ...extra(index),
  }));
const numbers = (batch) => batch.map(({ number }) => number);

describe("which heads the next landing joins (ADR-1097)", () => {
  it("joins the heads asked for first, up to the size, whatever their numbers are", () => {
    const later = requests(LANDING_SIZE + 3, (index) => ({ askedAt: at(100 - index) }));
    assert.deepEqual(numbers(nextBatch(later)), numbers(later.slice(3).reverse()));
    const together = requests(3, () => ({ askedAt: at(0) }));
    assert.deepEqual(numbers(nextBatch(together.toReversed())), [100, 101, 102]);
    assert.deepEqual(nextBatch([]), []);
  });

  it("never joins a head with more others than its limit", () => {
    const limits = [3, 1, 3, 2, 3];
    const failed = requests(5, (index) => ({ limit: limits[index] }));
    assert.deepEqual(numbers(nextBatch(failed)), [100, 102, 104]);
    assert.deepEqual(numbers(nextBatch(failed.slice(1))), [101]);
  });

  it("lands the heads of a failed landing only with each other, in their turn", () => {
    const mixed = requests(6, (index) => (index === 1 || index === 2 ? { limit: 1 } : {}));
    assert.deepEqual(numbers(nextBatch(mixed)), [100, 103, 104, 105]);
    // #101 failed at minute 1 and lets heads go first that ask within the hour after, no longer.
    const next = (minute) => [mixed[1], { number: 200, askedAt: at(minute) }];
    assert.deepEqual(numbers(nextBatch(next(60))), [200]);
    assert.deepEqual(numbers(nextBatch(next(62))), [101]);
  });

  it("puts an urgent head first, and a failed one never beside it", () => {
    const urgent = requests(LANDING_SIZE + 2, (index) => ({
      urgent: index === LANDING_SIZE + 1,
      ...(index === 0 ? { limit: 3 } : {}),
    }));
    const batch = numbers(nextBatch(urgent));
    assert.equal(batch[0], 100 + LANDING_SIZE + 1);
    assert.equal(batch.length, LANDING_SIZE);
    assert.ok(!batch.includes(100));
  });

  it("reads as urgent only a passed status that names a record", () => {
    const description = urgentDescription(cause);
    assert.ok(isUrgent({ state: "SUCCESS", description }));
    for (const status of [
      null,
      { state: "error", description },
      { state: "success", description: "first" },
      { state: "success", description: null },
    ])
      assert.equal(isUrgent(status), false);
  });
});

/** The double on a virtual clock, one minute a step; `ask` asks for a head as `land` does. */
function scene(options) {
  let clock = 0;
  const now = () => clock;
  const double = landingGitHubDouble({ now, ...options });
  const { github } = double;
  const drive = {
    template,
    readMainRed: () => ({ status: "none" }),
    readProofStop: () => null,
    log: () => {},
  };
  const read = async () => queueOf(await github.openPullRequests());
  return {
    ...double,
    drive,
    read,
    async ask(...asked) {
      for (const number of asked) {
        clock += MINUTE;
        if (!double.state.pullRequests.has(number)) double.add(number);
        await github.writeStatus(`h${number}`, "pending", requestDescription({ review }));
      }
    },
    wait(minutes) {
      clock += minutes * MINUTE;
    },
    async step() {
      clock += MINUTE;
      return (await landingStep({ github, queue: await read(), now, ...drive })).step;
    },
    joined: () => double.landings().map(({ body }) => numbers(landingMembers(body))),
  };
}

describe("the queue after a failed landing", () => {
  it("lands a head that never failed before the heads of a landing that did", async () => {
    // The queue of 2026-12-29: #2899 failed with five heads left, and #2897 was asked for after.
    const failing = scene({ fails: (heads) => heads.includes("h5") });
    await failing.ask(1, 2, 3, 4, 5);
    await failing.step();
    await failing.ask(9);
    failing.finishRuns();
    assert.equal(await failing.step(), "split");
    await failing.step();
    assert.deepEqual(failing.joined(), [[9]]);
    failing.finishRuns();
    assert.equal(await failing.step(), "merged");
    await failing.step();
    assert.deepEqual(failing.joined(), [[1, 2]]);
  });

  // Why the heads Git has no answer for come first: a wait past the yield, or urgency (ADR-1097).
  it.each([
    { name: "a head alone in its group", heads: ["h1"], limit: 1, urgent: false },
    { name: "an urgent head alone in its group", heads: ["h1"], limit: 1, urgent: true },
    { name: "a whole group of urgent heads", heads: ["h1", "h4", "h5"], limit: 3, urgent: true },
    { name: "an urgent head that never failed", heads: ["h1"], urgent: true },
  ])("lands the others in the same step when Git has no answer for $name", async (stuckHeads) => {
    const { heads, limit, urgent } = stuckHeads;
    const stuck = scene();
    for (const head of heads) {
      stuck.add(Number(head.slice(1)));
      if (urgent) await stuck.github.markUrgent(head, urgentDescription(cause));
      await stuck.github.writeStatus(head, "pending", requestDescription({ review, limit }), "x");
    }
    stuck.wait(90);
    await stuck.ask(2, 3);
    const asked = async () =>
      (await stuck.read()).requests
        .filter(({ head }) => heads.includes(head))
        .map(({ head, askedAt, limit: kept, urgent: first }) => ({ head, askedAt, kept, first }));
    const before = await asked();
    const { join } = stuck.github;
    stuck.github.join = async (branch, head, message) => {
      if (heads.includes(head)) throw new LandingGitError(["merge-tree"], "bad object");
      return join(branch, head, message);
    };
    assert.equal(await stuck.step(), "opened");
    assert.deepEqual(stuck.joined(), [[2, 3]]);
    stuck.finishRuns();
    assert.equal(await stuck.step(), "merged");
    assert.deepEqual(stuck.state.main, ["h2", "h3"]);
    assert.deepEqual(await asked(), before);
    // With nobody behind it the step fails, so its driver counts failures; nothing is written.
    const written = stuck.state.statuses.written.length;
    await assert.rejects(stuck.step(), LandingGitError);
    assert.equal(stuck.state.statuses.written.length, written);
    // Once Git answers, they land without being asked for again.
    stuck.github.join = join;
    assert.equal(await stuck.step(), "opened");
    assert.deepEqual(stuck.joined(), [heads.map((head) => Number(head.slice(1)))]);
  });
});

describe("asking for a head that goes first", () => {
  const request = (queue, values) =>
    requestAndDrive({
      ...{ github: queue.github, number: 9, head: "h9", review, ...queue.drive },
      sleep: async () => queue.finishRuns(),
      ...values,
    });

  it("lands it before heads that waited longer, and keeps it first when asked again", async () => {
    const queue = scene({ conflicts: [["h1", "h9"]] });
    await queue.ask(1);
    queue.add(9);
    const { code } = await request(queue, { urgent: cause });
    assert.equal(code, "landing_landed");
    assert.deepEqual(queue.state.main, ["h9"]);

    const again = scene();
    await again.ask(1, 9);
    await again.github.markUrgent("h9", urgentDescription(cause));
    await withdraw({ github: again.github, head: "h9" });
    await again.ask(9);
    assert.deepEqual(numbers(nextBatch((await again.read()).requests)), [9, 1]);
  });

  it("refuses one without a record that says why, and marks nothing", async () => {
    const queue = scene();
    queue.add(9);
    const { code, exitCode } = await request(queue, { urgent: "now" });
    assert.deepEqual([code, exitCode], ["landing_urgent_unnamed", 2]);
    assert.equal((await queue.github.openPullRequests())[0].urgency, null);
  });
});
