import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { STATUS_DESCRIPTION_LIMIT } from "../lib/ci-github-rest.mjs";
import { parseRequest, queueOf, requestDescription } from "../lib/landing-queue.mjs";
import { landingStep } from "../lib/landing-step.mjs";
import { CANCELLED_RUN, SILENCE_LIMIT_HOURS } from "../lib/landing-verdict.mjs";
import { requestAndDrive } from "./fixtures/drive-landing.mjs";
import { landingGitHubDouble } from "./fixtures/landing-github-double.mjs";

const review = `pli_${"c".repeat(24)}`;
const template = "## Summary\n";
const MINUTE = 60_000;

/** `count` heads that ask to land on a virtual clock, with one step of the queue at a time. */
function scene(count, options) {
  let clock = MINUTE;
  const double = landingGitHubDouble({ now: () => clock, ...options });
  const { github, state } = double;
  for (let number = 1; number <= count; number += 1) {
    double.add(number);
    state.statuses.set(`h${number}`, {
      state: "pending",
      description: requestDescription({ review }),
    });
  }
  return {
    ...double,
    now: () => clock,
    pass: (minutes) => (clock += minutes * MINUTE),
    async step({ red = false } = {}) {
      const queue = queueOf(await github.openPullRequests(), await github.loneBranches());
      const readMainRed = () => ({ status: red ? "read" : "none" });
      return (
        await landingStep({
          github,
          queue,
          readMainRed,
          readProofStop: () => null,
          template,
          now: () => clock,
        })
      ).step;
    },
    /** Lets the newest push run of `main` go on, or gives it `conclusion`. */
    main(conclusion) {
      const status = conclusion ? "completed" : "in_progress";
      const updated = new Date(clock).toISOString();
      Object.assign(state.mainRuns.at(-1), {
        status,
        conclusion: conclusion ?? null,
        updated_at: updated,
      });
    },
    push(conclusion) {
      const at = new Date(clock).toISOString();
      const id = state.mainRuns.length + 1;
      state.mainRuns.push({ id, status: "completed", conclusion, created_at: at, updated_at: at });
    },
    request: (number) => parseRequest(state.statuses.get(`h${number}`)),
    description: (number) => state.statuses.get(`h${number}`).description,
    left: () => [...state.statuses].filter(([, { state: is }]) => is === "failure"),
  };
}

/** A scene whose one head failed alone in run 1001 while the run of `main` went on. */
async function setAside(options = { fails: (heads) => heads.includes("h1") }) {
  const queue = scene(1, options);
  queue.main();
  await queue.step();
  queue.pass(5);
  queue.finishRuns();
  assert.equal(await queue.step(), "split");
  assert.deepEqual(queue.request(1), { review, awaitsMain: 1001 });
  return queue;
}

describe("a head that failed alone (ADR-1047)", () => {
  for (const marker of [70, 120])
    it(`stays in the queue while main is broken and is marked only after ${marker} minutes`, async () => {
      const queue = scene(10, { fails: () => true });
      queue.main();
      const start = queue.now();
      const minutes = () => (queue.now() - start) / MINUTE;
      for (; minutes() <= marker; queue.pass(2)) {
        for (const landing of queue.landings()) {
          const run = queue.state.runs.find(({ head }) => head === landing.head);
          if (queue.now() - Date.parse(landing.created_at) >= 5 * MINUTE) run.jobFailed = true;
        }
        // The first run of `main` fails at half the time, and its rerun brings the marker.
        if (minutes() === marker / 2 + ((marker / 2) % 2)) queue.main("failure");
        await queue.step({ red: minutes() >= marker });
      }
      assert.deepEqual(queue.left(), []);
      assert.ok(queue.state.runs.length > 1);
    });

  it("leaves at once when main had passed, and with the same words once main passes", async () => {
    const known = scene(1, { fails: (heads) => heads.includes("h1") });
    await known.step();
    known.finishRuns();
    await known.step();
    const waited = await setAside();
    assert.equal(await waited.step(), "awaits_main");
    waited.main("success");
    assert.equal(await waited.step(), "awaits_main");
    assert.equal(await waited.step(), "empty");
    assert.match(
      waited.description(1),
      /^landing_checks_failed: failed alone on main\. .*run\/1001/u,
    );
    assert.equal(waited.description(1), known.description(1));
  });

  it("names the job that ran out of time after the wait too", async () => {
    const queue = scene(1);
    queue.main();
    await queue.step();
    queue.state.runs[0].timedOutJob = "ADE conversation";
    assert.equal(await queue.step(), "split");
    assert.deepEqual(queue.request(1), { review, awaitsMain: 1001 });
    queue.main("success");
    await queue.step();
    assert.match(queue.description(1), /^landing_job_timed_out: "ADE conversation" /u);
  });

  it("does not hold up the heads that wait behind it", async () => {
    const queue = await setAside();
    queue.add(2);
    await queue.github.writeStatus("h2", "pending", requestDescription({ review }));
    assert.equal(await queue.step(), "opened");
    queue.finishRuns();
    assert.equal(await queue.step(), "merged");
    assert.deepEqual(queue.state.main, ["h2"]);
    assert.deepEqual(queue.request(1), { review, awaitsMain: 1001 });
  });

  it("lands again with the others once a broken main is repaired", async () => {
    let repaired = false;
    const queue = await setAside({ fails: () => !repaired });
    queue.main("failure");
    queue.pass(2);
    assert.equal(await queue.step({ red: true }), "main_red");
    assert.equal(await queue.step(), "awaits_main");
    repaired = true;
    queue.push("success");
    assert.equal(await queue.step(), "awaits_main");
    assert.deepEqual(queue.request(1), { review });
    assert.equal(await queue.step(), "opened");
    queue.finishRuns();
    assert.equal(await queue.step(), "merged");
  });

  it("leaves with its own code when no run of main will answer", async () => {
    const queue = await setAside();
    queue.main(CANCELLED_RUN);
    queue.pass(SILENCE_LIMIT_HOURS * 60 - 1);
    await queue.step();
    assert.deepEqual(queue.left(), []);
    queue.pass(1);
    await queue.step();
    assert.match(queue.description(1), /^landing_main_unverified: run 1001 failed/u);
    assert.ok(queue.description(1).length <= STATUS_DESCRIPTION_LIMIT);
  });

  it("does not wait for main when the end says nothing about the code", async () => {
    const queue = scene(1, { leaks: () => true });
    queue.main();
    await queue.step();
    queue.finishRuns();
    assert.equal(await queue.step(), "admitting");
    queue.pass(3);
    // Its own pull request cannot merge, so a landing of its own shows which check is missing.
    assert.equal(await queue.step(), "opened_after_refusal");
    assert.equal(await queue.step(), "split");
    assert.match(queue.description(1), /^landing_required_check_failed: /u);
  });

  /** Asks for h1 of `queue` and drives until the outcome; `sleep` runs between the steps. */
  const drive = async (queue, sleep) => {
    const logs = [];
    const outcome = await requestAndDrive({
      github: queue.github,
      number: 1,
      head: "h1",
      review,
      template,
      readMainRed: () => ({ status: "none" }),
      readProofStop: () => null,
      log: (line) => logs.push(line),
      sleep,
      now: queue.now,
    });
    return { ...outcome, logs };
  };

  for (const [name, end, code] of [
    ["failed", { conclusion: "failure" }, "landing_checks_failed"],
    ["ran out of time", { timedOutJob: "ADE" }, 'landing_job_timed_out: "ADE"'],
  ])
    it(`tells its requester at once that its landing ${name}, why, and where, and stays`, async () => {
      const queue = scene(1, { fails: (heads) => heads.includes("h1") });
      queue.main();
      let pauses = 0;
      const {
        code: outcome,
        exitCode,
        text,
      } = await drive(queue, async () => {
        pauses += 1;
        queue.pass(2);
        if (end.timedOutJob) Object.assign(queue.state.runs[0], end);
        else queue.finishRuns();
      });
      assert.deepEqual([outcome, exitCode, pauses], ["landing_set_aside", 6, 1]);
      assert.ok(text.startsWith(code), text);
      assert.match(text, / Failed run: run\/1001 /u);
      assert.deepEqual(queue.request(1), { review, awaitsMain: 1001 });
      assert.equal(queue.state.statuses.get("h1").targetUrl, "run/1001");
    });

  it("is moved on by its requester, who asks again and hears main's verdict", async () => {
    const queue = await setAside();
    let pauses = 0;
    const { code, logs } = await drive(queue, async () => {
      if ((pauses += 1) === 3) queue.main("success");
    });
    assert.deepEqual([code, pauses], ["landing_left_queue", 3]);
    assert.match(logs[0], /^landing_set_aside: landing_checks_failed: .*run\/1001/u);
  });

  it("stays set aside when it is asked for again under another review", async () => {
    const queue = await setAside();
    const other = `pli_${"d".repeat(24)}`;
    const seen = [];
    const outcome = await requestAndDrive({
      github: queue.github,
      number: 1,
      head: "h1",
      review: other,
      template,
      readMainRed: () => ({ status: "none" }),
      readProofStop: () => null,
      log: () => {},
      sleep: async () => {
        seen.push(queue.request(1));
        queue.main("success");
      },
    });
    assert.deepEqual(seen[0], { review: other, awaitsMain: 1001 });
    assert.equal(outcome.code, "landing_left_queue");
    assert.match(outcome.text, /^landing_checks_failed: /u);
  });
});
