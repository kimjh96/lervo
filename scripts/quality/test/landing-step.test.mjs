import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { GitHubCallError, STATUS_DESCRIPTION_LIMIT } from "../lib/ci-github-rest.mjs";
import { LandingGitError } from "../lib/landing-git-merge.mjs";
import { ADMITTING_LIMIT_MS } from "../lib/landing-lone.mjs";
import { landingMembers } from "../lib/landing-pull-request.mjs";
import {
  OPENING_WINDOW_MS,
  parseRequest,
  queueOf,
  requestDescription,
} from "../lib/landing-queue.mjs";
import { withdraw } from "../lib/landing-request.mjs";
import { requeue } from "../lib/landing-requeue.mjs";
import { landingStep, MERGE_REFUSED_LIMIT_MS } from "../lib/landing-step.mjs";
import { PROOF_STOP_UNREAD_LIMIT_MS, PROOFS_STOPPED } from "../lib/landing-stopped-proofs.mjs";
import {
  CANCELLED_RUN,
  CHECK_ENDING,
  RUN_ATTEMPTS_LIMIT,
  SILENCE_LIMIT_HOURS,
} from "../lib/landing-verdict.mjs";
import { landingGitHubDouble } from "./fixtures/landing-github-double.mjs";

const review = `pli_${"c".repeat(24)}`;
const template = "## Summary\n\n## Scope and authority\n\n## Risk and recovery\n";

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
const readQueue = async (double) =>
  queueOf(await double.github.openPullRequests(), await double.github.loneBranches());
/** One step on the queue as it stands, or on an earlier `queue` another driver read. */
const step = async (double, { red = false, queue, log, stop = null } = {}) =>
  (
    await landingStep({
      github: double.github,
      queue: queue ?? (await readQueue(double)),
      readMainRed: () => ({ status: red ? "read" : "none" }),
      readProofStop: () => stop,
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
    clock += ADMITTING_LIMIT_MS;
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
    assert.equal(double.state.branches.size, 0);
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

  it("tells a head at once that it conflicts with one that lands before it", async () => {
    const double = waiting(3, { conflicts: [["h1", "h2"]] });
    await step(double);
    assert.deepEqual(joined(double.landings()[0]), [1, 3]);
    assert.match(double.landings()[0].body, /conflict with a head above: #2 with #1\./u);
    const { state, description } = double.state.statuses.get("h2");
    assert.equal(state, "failure");
    assert.match(description, /^landing_conflicts_with_head: conflicts with #1 /u);
    assert.ok(description.length <= STATUS_DESCRIPTION_LIMIT, description);

    // Asked again as it is, it waits for what becomes of h1, which then is on `main`.
    await ask(double, 2);
    assert.equal(await step(double), "verifying");
    double.finishRuns();
    await step(double);
    assert.equal(await step(double), "nothing_to_join");
    assert.match(double.state.statuses.get("h2").description, /^landing_conflicts_with_main/u);
    assert.equal(double.state.branches.size, 0);
    assert.equal(await step(double), "empty");
  });

  it("tells a head at once that it conflicts with main, however many join before it", async () => {
    const double = waiting(3, {
      conflicts: [
        ["h3", "main"],
        ["h3", "h1"],
      ],
    });
    await step(double);
    assert.deepEqual(joined(double.landings()[0]), [1, 2]);
    assert.match(double.state.statuses.get("h3").description, /^landing_conflicts_with_main/u);
  });

  it("lands a head that was told of a conflict once the other one failed", async () => {
    const double = waiting(2, {
      conflicts: [["h1", "h2"]],
      fails: (heads) => heads.includes("h1"),
    });
    await step(double);
    await ask(double, 2);
    await drain(double);
    assert.deepEqual(double.state.main, ["h2"]);
  });

  it("says so when a head conflicts only with several heads together", async () => {
    const double = waiting(3, { conflicts: [["h1", "h3"]] });
    double.github.firstConflict = async () => null;
    await step(double);
    assert.match(double.landings()[0].body, /#3 with several of them together\./u);
    assert.match(
      double.state.statuses.get("h3").description,
      /^landing_conflicts_with_head: conflicts with heads now landing\. Merge them /u,
    );
  });

  it("keeps a head in the queue while Git cannot tell what it conflicts with", async () => {
    const double = waiting(3, { conflicts: [["h1", "h3"]] });
    const log = [];
    double.github.firstConflict = async () => {
      throw new LandingGitError(["fetch"], "timeout");
    };
    assert.equal(await step(double, { log: (line) => log.push(line) }), "opened");
    assert.deepEqual(joined(double.landings()[0]), [1, 2]);
    assert.ok(parseRequest(double.state.statuses.get("h3")));
    assert.match(double.landings()[0].body, /could not tell what they conflict with: #3\./u);
    assert.match(log.join("\n"), /landing_head_waits: #3 .*git fetch: timeout/u);
  });

  it("tells no head of a conflict when the landing did not open", async () => {
    const double = waiting(3, { conflicts: [["h1", "h2"]] });
    double.github.open = async () => {
      throw new GitHubCallError("HTTP 502", 502);
    };
    await assert.rejects(step(double), GitHubCallError);
    assert.ok(parseRequest(double.state.statuses.get("h2")));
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
    const double = waiting(2);
    const died = { ...double, github: { ...double.github, open: () => new Promise(() => {}) } };
    void step(died);
    while (double.state.branches.size === 0) await Promise.resolve();
    assert.equal(await step(double), "opening_elsewhere");
    clock += OPENING_WINDOW_MS;
    assert.equal(await step(double), "opened");
  });

  it("clears the branch of one head that a cut-off step left, and lands the head at once", async () => {
    const double = waiting(1);
    const died = { ...double, github: { ...double.github, join: () => new Promise(() => {}) } };
    void step(died);
    while (double.state.branches.size === 0) await Promise.resolve();
    assert.equal(await step(double), "members_changed");
    assert.deepEqual(await drain(double), ["opened", "merged", "empty"]);
    assert.equal(double.state.branches.size, 0);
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

  it("closes a landing GitHub keeps refusing to merge, so that the others land", async () => {
    const double = waiting(6, { forbids: (heads) => heads.includes("h1") });
    const lines = [];
    for (let looks = 0; looks < 60 && (await readQueue(double)).requests.length > 0; looks += 1) {
      await step(double, { log: (line) => lines.push(line) });
      double.finishRuns();
      clock += MERGE_REFUSED_LIMIT_MS / 2;
    }
    assert.deepEqual(double.state.main.toSorted(), ["h2", "h3", "h4", "h5", "h6"]);
    const { state, description } = double.state.statuses.get("h1");
    assert.equal(state, "failure");
    assert.match(description, /^landing_merge_refused: .*#\d+.*HTTP 403/u);
    assert.ok(description.length <= STATUS_DESCRIPTION_LIMIT, description);
    assert.match(lines[0], /^landing_merge_refused: GitHub did not merge #\d+\. HTTP 403$/u);
  });

  it("marks a refused landing, and gives GitHub the whole time from then on", async () => {
    const double = waiting(2, { held: Infinity });
    await step(double);
    double.finishRuns();
    const [{ head }] = double.landings();
    for (const passed of [0, MERGE_REFUSED_LIMIT_MS - 10]) {
      clock += passed;
      assert.equal(await step(double), "merge_refused");
      assert.match(double.state.statuses.get(head).description, /^landing_merge_refused: /u);
    }
    clock += 10;
    assert.equal(await step(double), "split");
    assert.deepEqual(parseRequest(double.state.statuses.get("h1")), { review, limit: 1 });
  });

  it("builds a landing again when main conflicts with it, blaming no head", async () => {
    const double = waiting(2, { fails: () => true });
    await step(double);
    double.finishRuns();
    double.landings()[0].mergeState = "DIRTY";
    assert.equal(await step(double), "conflicts_with_main");
    assert.deepEqual(parseRequest(double.state.statuses.get("h1")), { review });
  });

  it("builds a landing again when main moved, and merges only what its checks verified", async () => {
    const double = waiting(1);
    await step(double);
    double.finishRuns();
    double.state.pushed += 1;
    assert.equal(await step(double), "main_moved");
    assert.deepEqual([double.landings().length, double.state.main], [0, []]);
    assert.deepEqual(await drain(double), ["opened", "merged", "empty"]);
    assert.equal(double.state.runs.length, 2);
  });

  it("merges a landing that passed only once its run ended", async () => {
    // Its push to main takes over the pass of an ended run; jobs that judge nothing end later.
    const double = waiting(1);
    await step(double);
    double.finishRuns();
    const [run] = double.state.runs;
    run.status = "in_progress";
    assert.equal(await step(double), CHECK_ENDING);
    assert.deepEqual(double.state.main, []);
    run.status = "completed";
    assert.equal(await step(double), "merged");
  });

  it("merges no head whose withdrawal a write of the queue covered", async () => {
    const double = waiting(2);
    await step(double);
    double.finishRuns();
    const { github } = double;
    await withdraw({ github, head: "h2" });
    await requeue({ github, head: "h2", request: { review }, link: "pull/1" });
    assert.equal(await step(double), "members_changed");
    assert.deepEqual([double.state.main, double.landings()], [[], []]);
  });

  it("starts the check that the step before did not, once", async () => {
    const double = waiting(1);
    const { startCheck } = double.github;
    double.github.startCheck = async () => {
      throw new GitHubCallError("HTTP 502", 502);
    };
    await assert.rejects(step(double), /HTTP 502/u);
    double.github.startCheck = startCheck;
    // However late the next step comes, a landing nobody checked has not failed.
    clock += 2 * SILENCE_LIMIT_HOURS * 3_600_000;
    assert.equal(await step(double), "check_started");
    assert.equal(await step(double), "verifying");
    assert.equal(double.state.runs.length, 1);
    double.finishRuns();
    assert.equal(await step(double), "merged");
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
      "never started": { options: { starts: false }, end: () => {} },
      "not started again": { options: { reruns: false }, end: cancel },
    };
    for (const [name, { options, end }] of Object.entries(scenes)) {
      const double = waiting(2, options);
      const attempt = () => step(double).catch(({ message }) => message);
      const waits = options.starts === false ? "dispatched_run_unlisted" : "verifying";
      await attempt();
      end(double);
      assert.equal(await attempt(), waits, name);
      clock += SILENCE_LIMIT_HOURS * 3_600_000;
      assert.equal(await step(double), "split", name);
      assert.equal(parseRequest(double.state.statuses.get("h1")).limit, 1, name);
      await attempt();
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

describe("a landing whose check relied on proofs (ADR-1215)", () => {
  const STOP = { detail: "proof_missed 7", read: true };
  const UNREAD = { detail: "proof_stop_unreadable", read: false };
  /** A landing of two heads whose check passed. */
  async function passedLanding({ provenOut }) {
    clock = 1_000;
    const double = waiting(2);
    double.state.provenOut = provenOut;
    assert.equal(await step(double), "opened");
    double.finishRuns();
    return double;
  }
  /** What a run does that knows of the stop, or cannot read it: it leaves nothing out. */
  const testEverything = (double) => (double.state.provenOut = false);

  it("does not merge on proofs that are stopped, and lands on a new check", async () => {
    const double = await passedLanding({ provenOut: true });
    assert.equal(await step(double, { stop: STOP }), PROOFS_STOPPED);
    assert.deepEqual(double.state.main, []);
    assert.equal(double.landings().length, 0);
    testEverything(double);
    assert.equal(await step(double, { stop: STOP }), "opened");
    double.finishRuns();
    assert.equal(await step(double, { stop: STOP }), "merged");
    assert.deepEqual(double.state.main, ["h1", "h2"]);
    assert.equal(double.state.runs.length, 2);
  });

  it("does not take a run for a newer one because its failed jobs ran again", async () => {
    const double = await passedLanding({ provenOut: true });
    // GitHub gives the run a new start then, while the job that chose the tests stays as it was.
    double.state.runs.at(-1).run_started_at = new Date((clock += 60_000)).toISOString();
    assert.equal(await step(double, { stop: STOP }), PROOFS_STOPPED);
    assert.deepEqual(double.state.main, []);
  });

  it("merges when its check ran every test", async () => {
    for (const stop of [STOP, UNREAD])
      assert.equal(await step(await passedLanding({ provenOut: false }), { stop }), "merged");
  });

  it("waits while nobody can read the stop, and merges once it reads", async () => {
    const double = await passedLanding({ provenOut: true });
    assert.equal(await step(double, { stop: UNREAD }), "proof_stop_unread");
    assert.equal(double.landings().length, 1);
    assert.equal(await step(double), "merged");
  });

  it("holds the queue for a stop that stays unread no longer than the limit", async () => {
    const double = await passedLanding({ provenOut: true });
    assert.equal(await step(double, { stop: UNREAD }), "proof_stop_unread");
    clock += PROOF_STOP_UNREAD_LIMIT_MS;
    assert.equal(await step(double, { stop: UNREAD }), PROOFS_STOPPED);
    assert.equal(double.landings().length, 0);
    testEverything(double);
    assert.equal(await step(double, { stop: UNREAD }), "opened");
    double.finishRuns();
    assert.equal(await step(double, { stop: UNREAD }), "merged");
    assert.deepEqual(double.state.main, ["h1", "h2"]);
  });
});
