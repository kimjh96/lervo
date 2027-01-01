import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { requestDescription } from "../lib/landing-queue.mjs";
import { takeOwnSteps } from "../lib/landing-own-steps.mjs";
import { CHECK_ENDING } from "../lib/landing-verdict.mjs";
import { landingGitHubDouble } from "./fixtures/landing-github-double.mjs";

const review = `pli_${"c".repeat(24)}`;
/** How often the timer starts a run. */
const TIMER_MS = 15 * 60_000;
const template = "## Summary\n\n## Risk and recovery\n";
/** What a step changes on GitHub. */
const WRITES = [
  "writeStatus",
  "createBranch",
  "join",
  "open",
  "startCheck",
  "close",
  "merge",
  "deleteBranch",
  "endHolds",
];

/** A queue that only its own runs drive; `around(call)` stands before and after each GitHub call. */
function ownQueue(numbers, options = {}) {
  let clock = 0;
  /** The timer starts a run when nothing else did. */
  const pass = (ms) => (clock += ms);
  const double = landingGitHubDouble({ now: () => (clock += 1), ...options });
  const ask = (number) =>
    double.github.writeStatus(`h${number}`, "pending", requestDescription({ review }));
  for (const number of numbers) double.add(number);
  const run = ({
    github = double.github,
    sleep = async () => {},
    afterMerge = async () => {},
  } = {}) =>
    takeOwnSteps({
      github,
      afterMerge,
      template,
      readMainRed: () => ({ status: "none" }),
      readProofStop: () => null,
      log: () => {},
      sleep,
      now: () => (clock += 1),
    });
  /** Each end of a landing's checks starts one run, until no landing is open. */
  const drain = async () => {
    for (let turn = 0; turn < 20 && double.joined().length > 0; turn += 1) {
      double.finishRuns();
      await run();
    }
  };
  return { ...double, ask, run, drain, pass, landed: () => double.state.main.toSorted() };
}

/** `github` with `act(call, name)` awaited around the calls of `names`, counted from 1. */
function watched(github, names, act) {
  let calls = 0;
  const wrap = (name, method) =>
    names && !names.includes(name)
      ? method
      : async (...args) => {
          calls += 1;
          const call = calls;
          await act({ call, name, when: "before" });
          const answer = await method(...args);
          await act({ call, name, when: "after" });
          return answer;
        };
  const plain = new Set(["pullRequestUrl", "landingStatuses"]);
  return {
    count: () => calls,
    github: Object.fromEntries(
      Object.entries(github).map(([name, method]) => [
        name,
        plain.has(name) ? method : wrap(name, method),
      ]),
    ),
  };
}

describe("the steps the landing queue takes by itself (ADR-1183)", () => {
  it("merges a landing that passed and opens the next in one run", async () => {
    const queue = ownQueue([1, 2]);
    await queue.ask(1);
    assert.deepEqual(await queue.run(), ["opened"]);
    await queue.ask(2);
    assert.deepEqual(await queue.run(), ["verifying"]);
    queue.finishRuns();
    assert.deepEqual(await queue.run(), ["merged", "opened"]);
    await queue.drain();
    assert.deepEqual(queue.landed(), ["h1", "h2"]);
  });

  it("opens the next landing while GitHub still lists the heads just merged as open", async () => {
    const queue = ownQueue([1, 2]);
    await queue.ask(1);
    await queue.run();
    await queue.ask(2);
    queue.finishRuns();
    const { openPullRequests, merge } = queue.github;
    let stale = [];
    const github = {
      ...queue.github,
      merge: async (...landing) => {
        stale = (await openPullRequests()).filter(({ number }) => number < 1000);
        return merge(...landing);
      },
      openPullRequests: async () => (stale.length > 0 ? stale : openPullRequests()),
    };
    assert.deepEqual(await queue.run({ github }), ["merged", "opened"]);
    assert.deepEqual(queue.state.branches.get(queue.lone()[0]), ["h1", "h2"]);
  });

  it("halves a landing that failed without waiting for another start", async () => {
    const queue = ownQueue([1, 2], { fails: (heads) => heads.includes("h2") });
    await queue.ask(1);
    await queue.ask(2);
    await queue.run();
    queue.finishRuns();
    assert.deepEqual(await queue.run(), ["split", "opened"]);
    await queue.drain();
    assert.deepEqual(queue.landed(), ["h1"]);
  });

  it("waits the seconds GitHub needs to know whether the landing merges", async () => {
    const queue = ownQueue([1]);
    await queue.ask(1);
    await queue.run();
    queue.finishRuns();
    const landing = queue.state.pullRequests.get(1);
    landing.mergeState = "UNKNOWN";
    let pauses = 0;
    const sleep = async () => {
      if ((pauses += 1) === 3) landing.mergeState = "CLEAN";
    };
    assert.deepEqual(await queue.run({ sleep }), ["merged", "empty"]);
    // GitHub may not get there; the timer's run looks again.
    const stuck = ownQueue([1]);
    await stuck.ask(1);
    await stuck.run();
    stuck.finishRuns();
    stuck.state.pullRequests.get(1).mergeState = "UNKNOWN";
    assert.deepEqual(await stuck.run(), ["admitting"]);
  });

  it("waits for the check of a landing that passed to end, whatever started the run", async () => {
    const passedEarly = async () => {
      const queue = ownQueue([1]);
      await queue.ask(1);
      await queue.run();
      queue.finishRuns();
      queue.state.runs[0].status = "in_progress";
      return queue;
    };
    const queue = await passedEarly();
    let pauses = 0;
    const sleep = async () => {
      if ((pauses += 1) === 3) queue.state.runs[0].status = "completed";
    };
    assert.deepEqual(await queue.run({ sleep }), ["merged", "empty"]);
    // The next start goes on where this one gave up.
    const stuck = await passedEarly();
    assert.deepEqual(await stuck.run(), [CHECK_ENDING]);
    assert.deepEqual(stuck.landed(), []);
  });

  it("loses no request that arrives at any moment of a run", async () => {
    let moment = 0;
    for (let arrived = true; arrived;) {
      moment += 1;
      arrived = false;
      const queue = ownQueue([1, 2]);
      await queue.ask(1);
      await queue.run();
      queue.finishRuns();
      const { github } = watched(queue.github, null, async ({ call, when }) => {
        if (call !== moment || when !== "before") return;
        arrived = true;
        await queue.ask(2);
      });
      await queue.run({ github });
      // The run was shorter than that: every moment of it has been tried.
      if (!arrived) break;
      // The request itself started a run, which waited for the one above to end.
      await queue.run();
      await queue.drain();
      assert.deepEqual(queue.landed(), ["h1", "h2"], `moment ${moment}`);
    }
    assert.ok(moment > 4);
  });

  it.each([
    ["killed before a change", { when: "before", dies: true }],
    ["killed after a change", { when: "after", dies: true }],
    ["refused a change", { when: "before", dies: false }],
    ["left without the answer to a change", { when: "after", dies: false }],
  ])("goes on after a run was %s, whichever change it was", async (_title, { when, dies }) => {
    let changes = 0;
    for (let cut = 1; cut === 1 || cut <= changes; cut += 1) {
      const queue = ownQueue([1, 2, 3], { fails: (heads) => heads.includes("h3") });
      for (const number of [1, 2, 3]) await queue.ask(number);
      let dead = false;
      const { github, count } = watched(queue.github, WRITES, async (seen) => {
        const now = seen.call === cut && seen.when === when;
        if (now && dies) dead = true;
        if (now || dead) throw new Error("cut off");
      });
      // One watched port over the whole way to `main`, so every change on it is tried once.
      for (let turn = 0; turn < 20; turn += 1) {
        await queue.run({ github }).catch(({ message }) => assert.equal(message, "cut off"));
        dead = false;
        queue.finishRuns();
        queue.pass(TIMER_MS);
      }
      changes = Math.max(changes, count());
      assert.deepEqual(queue.landed(), ["h1", "h2"], `change ${cut}`);
      assert.deepEqual(queue.joined(), []);
    }
    assert.ok(changes > 10);
  });

  it("does nothing twice when two runs meet", async () => {
    const queue = ownQueue([1, 2]);
    await queue.ask(1);
    await queue.ask(2);
    for (let turn = 0; turn < 6; turn += 1) {
      await Promise.all([queue.run(), queue.run()]);
      assert.ok(queue.joined().length <= 1);
      queue.finishRuns();
    }
    assert.deepEqual(queue.landed(), ["h1", "h2"]);
  });
});
