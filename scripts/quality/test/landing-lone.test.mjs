import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { GitHubCallError, STATUS_DESCRIPTION_LIMIT } from "../lib/ci-github-rest.mjs";
import { MAIN_MOVED_HOLD_TITLE, REQUIRED_CHECK } from "../lib/ci-main-moved.mjs";
import { LandingGitError } from "../lib/landing-git-merge.mjs";
import { landingGitHub } from "../lib/landing-github.mjs";
import { ADMITTING, ADMITTING_LIMIT_MS, OPENED_AFTER_REFUSAL } from "../lib/landing-lone.mjs";
import { LONE_BRANCH_PREFIX, queueOf, requestDescription } from "../lib/landing-queue.mjs";
import { withdraw } from "../lib/landing-request.mjs";
import { landingStep } from "../lib/landing-step.mjs";
import { PROOF_STOP_UNREAD_LIMIT_MS, PROOFS_STOPPED } from "../lib/landing-stopped-proofs.mjs";
import { CHECK_ENDING } from "../lib/landing-verdict.mjs";
import { landingGitHubDouble } from "./fixtures/landing-github-double.mjs";

/** ADR-1214: one head lands through its own pull request. */

const review = `pli_${"c".repeat(24)}`;
const template = "## Summary\n\n## Risk and recovery\n";

/** A queue of `count` heads that ask to land, and the names of the steps it takes. */
async function scene(count = 1, options = {}) {
  let clock = 0;
  const double = landingGitHubDouble({ now: () => clock, ...options });
  const { github } = double;
  const merges = [];
  const { merge } = github;
  github.merge = async (number, head) => {
    merges.push([number, head]);
    return merge(number, head);
  };
  for (let number = 1; number <= count; number += 1) {
    double.add(number);
    await github.writeStatus(`h${number}`, "pending", requestDescription({ review }));
  }
  const log = [];
  return {
    ...double,
    log,
    merges,
    wait: (ms) => (clock += ms),
    landingPullRequests: () =>
      [...double.state.pullRequests.values()].filter(({ number }) => number >= 1000),
    async step({ red = false, stop = null } = {}) {
      clock += 1;
      const { step } = await landingStep({
        github,
        queue: queueOf(await github.openPullRequests(), await github.loneBranches()),
        readMainRed: () => ({ status: red ? "read" : "none" }),
        readProofStop: () => stop,
        template,
        log: (line) => log.push(line),
        now: () => clock,
      });
      return step;
    },
  };
}

describe("a landing of one head (ADR-1214)", () => {
  it("checks the head on main and merges its own pull request, with no other one", async () => {
    const queue = await scene();
    assert.equal(await queue.step(), "opened");
    assert.equal(await queue.step(), "verifying");
    assert.deepEqual(queue.state.main, []);
    queue.finishRuns();
    assert.equal(await queue.step(), "merged");
    assert.deepEqual(queue.merges, [[1, "h1"]]);
    assert.deepEqual(queue.landingPullRequests(), []);
    assert.equal(queue.state.runs.length, 1);
    assert.deepEqual([queue.state.main, queue.state.branches.size], [["h1"], 0]);
    assert.equal(await queue.step(), "empty");
  });

  it("stands ready to merge for those who watch only once its check passed", async () => {
    const queue = await scene();
    const mergeState = async () => {
      const { github } = queue;
      const read = queueOf(await github.openPullRequests(), await github.loneBranches());
      return read.landings[0].mergeState;
    };
    await queue.step();
    assert.equal(queue.state.pullRequests.get(1).mergeState, "CLEAN");
    assert.equal(await mergeState(), "BLOCKED");
    queue.finishRuns();
    assert.equal(await mergeState(), "CLEAN");
  });

  it("checks it again when main moved, and merges only what was checked", async () => {
    const queue = await scene();
    await queue.step();
    queue.finishRuns();
    queue.state.pushed += 1;
    assert.equal(await queue.step(), "main_moved");
    assert.deepEqual(queue.merges, []);
    await queue.step();
    assert.equal(queue.state.runs.length, 2);
    assert.equal(await queue.step(), "verifying");
    queue.finishRuns();
    assert.equal(await queue.step(), "merged");
  });

  it("merges nothing whose check failed, however well the pull request stands itself", async () => {
    const queue = await scene(1, { fails: (heads) => heads.includes("h1") });
    await queue.step();
    assert.equal(queue.state.pullRequests.get(1).mergeState, "CLEAN");
    queue.finishRuns();
    assert.equal(await queue.step(), "split");
    assert.deepEqual([queue.merges, queue.state.branches.size], [[], 0]);
    const { state, description } = queue.state.statuses.get("h1");
    assert.equal(state, "failure");
    assert.match(description, /^landing_checks_failed: failed alone on main\. /u);
    assert.ok(description.length <= STATUS_DESCRIPTION_LIMIT, description);
  });

  it("waits until the run of a check that passed has ended", async () => {
    const queue = await scene();
    await queue.step();
    queue.finishRuns();
    queue.state.runs[0].status = "in_progress";
    assert.equal(await queue.step(), CHECK_ENDING);
    queue.state.runs[0].status = "completed";
    assert.equal(await queue.step(), "merged");
  });

  it("does not merge the head on proofs that are stopped, and checks it anew (ADR-1215)", async () => {
    const stop = { detail: "proof_missed 7", read: true };
    const queue = await scene();
    queue.state.provenOut = true;
    await queue.step();
    queue.finishRuns();
    assert.equal(await queue.step({ stop }), PROOFS_STOPPED);
    assert.deepEqual([queue.merges, queue.state.branches.size], [[], 0]);
    // The choice of a run that knows of the stop leaves nothing out.
    queue.state.provenOut = false;
    assert.equal(await queue.step({ stop }), "opened");
    queue.finishRuns();
    assert.equal(await queue.step({ stop }), "merged");
    assert.equal(queue.state.runs.length, 2);
  });

  it("waits with the head for a stop that does not read, no longer than the limit", async () => {
    const stop = { detail: "proof_stop_unreadable", read: false };
    const queue = await scene();
    queue.state.provenOut = true;
    await queue.step();
    queue.finishRuns();
    assert.equal(await queue.step({ stop }), "proof_stop_unread");
    queue.wait(PROOF_STOP_UNREAD_LIMIT_MS);
    assert.equal(await queue.step({ stop }), PROOFS_STOPPED);
    assert.deepEqual(queue.merges, []);
  });

  it("gives up the landing when the head was pushed, withdrawn, or main is red", async () => {
    const scenes = {
      pushed: (queue) => (queue.state.pullRequests.get(1).head = "h1-new"),
      withdrawn: (queue) => withdraw({ github: queue.github, head: "h1" }),
    };
    for (const [name, change] of Object.entries(scenes)) {
      const queue = await scene();
      await queue.step();
      await change(queue);
      queue.finishRuns();
      assert.equal(await queue.step(), "members_changed", name);
      assert.deepEqual([queue.merges, queue.state.branches.size], [[], 0], name);
    }
    const broken = await scene(1, { fails: () => true });
    await broken.step();
    broken.finishRuns();
    assert.equal(await broken.step({ red: true }), "main_red");
    assert.equal(broken.state.statuses.get("h1").state, "pending");
  });

  it("ends the holds of the head that its check answers, then merges", async () => {
    const queue = await scene();
    queue.state.heldHeads.add("h1");
    await queue.step();
    // A hold is no answer about the landing: it ends only after the check passed.
    assert.equal(await queue.step(), "verifying");
    assert.ok(queue.state.heldHeads.has("h1"));
    queue.finishRuns();
    assert.equal(await queue.step(), ADMITTING);
    assert.ok(!queue.state.heldHeads.has("h1"));
    assert.equal(await queue.step(), "merged");
    assert.deepEqual(queue.landingPullRequests(), []);
  });

  it("gives GitHub the same minutes from the end of a hold, however late the step came", async () => {
    const queue = await scene();
    queue.state.heldHeads.add("h1");
    await queue.step();
    queue.finishRuns();
    queue.wait(2 * ADMITTING_LIMIT_MS);
    assert.equal(await queue.step(), ADMITTING);
    queue.state.pullRequests.get(1).mergeState = "BLOCKED";
    queue.wait(ADMITTING_LIMIT_MS - 10);
    assert.equal(await queue.step(), ADMITTING);
    queue.wait(10);
    assert.equal(await queue.step(), OPENED_AFTER_REFUSAL);
  });

  it("opens a pull request for the checked branch when GitHub refuses the head's own", async () => {
    const scenes = {
      "refuses the merge": [{ held: 1 }, () => {}, /does not merge it\. \S/u],
      "calls it a conflict": [
        {},
        ({ state }) => (state.pullRequests.get(1).mergeState = "DIRTY"),
        /GitHub calls it a conflict/u,
      ],
      "keeps it blocked": [
        {},
        ({ state, wait }) => {
          state.pullRequests.get(1).mergeState = "BLOCKED";
          wait(ADMITTING_LIMIT_MS);
        },
        /merge state is BLOCKED/u,
      ],
    };
    for (const [name, [options, refuse, cause]] of Object.entries(scenes)) {
      const queue = await scene(1, options);
      await queue.step();
      queue.finishRuns();
      refuse(queue);
      assert.equal(await queue.step(), OPENED_AFTER_REFUSAL, name);
      assert.match(queue.log.at(-1), /^landing_own_merge_refused: #1 passed/u);
      assert.match(queue.log.at(-1), cause, name);
      // The check stands for the same commit, so nothing runs again.
      assert.equal(await queue.step(), "merged", name);
      assert.equal(queue.state.runs.length, 1, name);
      assert.equal(queue.landingPullRequests().length, 1, name);
      assert.deepEqual(queue.state.main, ["h1"], name);
    }
  });

  it("gives GitHub minutes to admit the head before it opens another pull request", async () => {
    const queue = await scene();
    await queue.step();
    queue.finishRuns();
    queue.state.pullRequests.get(1).mergeState = "UNKNOWN";
    queue.wait(ADMITTING_LIMIT_MS - 10);
    assert.equal(await queue.step(), ADMITTING);
    queue.state.pullRequests.get(1).mergeState = "CLEAN";
    assert.equal(await queue.step(), "merged");
  });

  it("says why Git gave no answer for the one head that was left of its batch", async () => {
    for (const waiting of [2, 3]) {
      const queue = await scene(waiting, { conflicts: [["h1", "h2"]] });
      if (waiting === 3)
        await queue.github.writeStatus("h3", "pending", requestDescription({ review, limit: 1 }));
      const { join } = queue.github;
      let joins = 0;
      queue.github.join = async (branch, head, message) => {
        if (head === "h1" && (joins += 1) === 2) throw new LandingGitError(["fetch"], "timeout");
        return join(branch, head, message);
      };
      if (waiting === 2) await assert.rejects(queue.step(), LandingGitError);
      else {
        assert.equal(await queue.step(), "opened");
        assert.match(queue.log.join("\n"), /landing_head_waits: #1 is not in this landing/u);
      }
    }
  });

  it("needs no second pull request either when the others of its batch conflict", async () => {
    const queue = await scene(2, { conflicts: [["h1", "h2"]] });
    assert.equal(await queue.step(), "opened");
    assert.deepEqual(queue.joined(), [[1]]);
    assert.equal(queue.lone().length, 1);
    assert.equal(queue.state.branches.size, 1);
    assert.match(
      queue.state.statuses.get("h2").description,
      /^landing_conflicts_with_head: conflicts with #1 /u,
    );
    queue.finishRuns();
    assert.equal(await queue.step(), "merged");
    assert.deepEqual(queue.landingPullRequests(), []);
  });

  it("tells the others of a conflict only when the one head does land", async () => {
    const queue = await scene(2, { conflicts: [["h1", "h2"]] });
    const { createBranch } = queue.github;
    queue.github.createBranch = async (branch, main) =>
      !branch.startsWith(LONE_BRANCH_PREFIX) && createBranch(branch, main);
    assert.equal(await queue.step(), "opening_elsewhere");
    assert.equal(queue.state.statuses.get("h2").state, "pending");
  });
});

describe("a head whose own run checked all that a landing would (ADR-1214)", () => {
  it("merges at once, without a branch, a check, or a pull request", async () => {
    const queue = await scene(1, { documents: ["h1"] });
    assert.equal(await queue.step(), "merged");
    assert.deepEqual([queue.state.runs, queue.state.branches.size], [[], 0]);
    assert.deepEqual(queue.state.main, ["h1"]);
  });

  it("is checked like any other when main moved, it is held, or another head waits too", async () => {
    const scenes = {
      moved: [1, (queue) => (queue.state.pushed += 1)],
      held: [1, (queue) => queue.state.heldHeads.add("h1")],
      together: [2, () => {}],
    };
    for (const [name, [count, change]] of Object.entries(scenes)) {
      const queue = await scene(count, { documents: ["h1", "h2"] });
      change(queue);
      assert.equal(await queue.step(), "opened", name);
      assert.equal(queue.state.runs.length, 1, name);
      assert.deepEqual(queue.merges, [], name);
    }
  });
});

describe("what a landing of one head reads and writes on GitHub", () => {
  const repository = "o/r";
  const sha = (digit) => String(digit).repeat(40);
  /** The adapter over `answers`, by `METHOD path`, and the calls it made. */
  function adapter(answers) {
    const calls = [];
    const api = async (path, { method = "GET", body } = {}) => {
      const call = `${method} ${path.replace(`repos/${repository}/`, "")}`;
      calls.push({ call, body });
      const [key] = Object.keys(answers).filter((start) => call.startsWith(start));
      if (key === undefined) throw new GitHubCallError(`no answer: ${call}`, 404);
      return typeof answers[key] === "function" ? answers[key]() : answers[key];
    };
    return { github: landingGitHub({ api, repository }), calls };
  }

  it("reads an open landing from its branch alone", async () => {
    const commit = (parents, status = null) => ({
      oid: sha(3),
      committedDate: "2027-01-01T10:00:00Z",
      parents: { nodes: parents.map((oid) => ({ oid })) },
      status,
    });
    const verdict = {
      context: {
        ...{ __typename: "StatusContext", context: REQUIRED_CHECK },
        ...{ state: "SUCCESS", createdAt: "2027-01-01T10:20:00Z" },
      },
    };
    const read = (nodes) =>
      adapter({ "POST graphql": { data: { repository: { refs: { nodes } } } } });
    const { github, calls } = read([
      { name: "7-abc", target: commit([sha(1), sha(2)], verdict) },
      { name: "8-abc", target: commit([sha(1)]) },
    ]);
    const [landing, cutOff] = await github.loneBranches();
    assert.match(calls[0].body.query, /refPrefix: "refs\/heads\/landing\/lone\/"/u);
    assert.deepEqual(landing, {
      branch: `${LONE_BRANCH_PREFIX}7-abc`,
      head: sha(3),
      main: sha(1),
      joined: sha(2),
      openedAt: "2027-01-01T10:00:00Z",
      checks: [{ name: REQUIRED_CHECK, state: "passed", at: "2027-01-01T10:20:00Z" }],
    });
    assert.deepEqual([cutOff.joined, cutOff.checks], [undefined, []]);
    const failed = adapter({ "POST graphql": { errors: [{ message: "timeout" }] } });
    await assert.rejects(failed.github.loneBranches(), /landing_lone_unread: timeout/u);
  });

  it("closes one by its branch and its runs, for it has no pull request", async () => {
    const { github, calls } = adapter({
      "DELETE git/refs/heads/landing/lone/7-abc": null,
      "GET actions/workflows/code-quality.yml/runs": {
        // A branch that joined nothing yet is at a commit of main, whose own check goes on.
        workflow_runs: ["main", "landing/lone/7-abc"].map((branch, index) => ({
          ...{ id: 4 + index, event: "workflow_dispatch", head_branch: branch },
          status: "in_progress",
        })),
      },
      "POST actions/runs/": null,
    });
    await github.close({ branch: "landing/lone/7-abc", head: sha(3) });
    assert.deepEqual(
      calls.map(({ call }) => call.split("?")[0]),
      [
        "DELETE git/refs/heads/landing/lone/7-abc",
        "GET actions/workflows/code-quality.yml/runs",
        "POST actions/runs/5/cancel",
      ],
    );
  });

  const ownRun = ({ conclusion = "success", base = sha(1), files = ["docs/a.md"] } = {}) =>
    adapter({
      "GET actions/workflows/code-quality.yml/runs": {
        workflow_runs: [{ id: 5, status: "completed", conclusion, run_attempt: 2 }],
      },
      "GET actions/runs/5/attempts/2/jobs": {
        jobs: [
          {
            ...{ name: REQUIRED_CHECK, labels: ["ubuntu-latest"], conclusion: "success" },
            steps: [{ name: `Passed on base: ${base}`, conclusion: "success" }],
          },
        ],
      },
      "GET pulls/7/files": files.map((file) =>
        typeof file === "string" ? { filename: file } : file,
      ),
    }).github.passedAsLanding({ number: 7, head: sha(2), main: sha(1) });

  it("takes a head's own pass only for documentation, on the same main", async () => {
    assert.equal(await ownRun(), true);
    assert.equal(await ownRun({ conclusion: "failure" }), false);
    assert.equal(await ownRun({ base: sha(9) }), false);
    assert.equal(await ownRun({ files: ["docs/a.md", "apps/cli/src/a.ts"] }), false);
    const moved = { filename: "docs/a.md", previous_filename: "apps/cli/src/a.ts" };
    assert.equal(await ownRun({ files: [moved] }), false);
  });

  it("does not take a list of files that GitHub may have cut", async () => {
    const page = Array.from({ length: 100 }, (_, index) => ({ filename: `docs/${index}.md` }));
    const { github } = adapter({
      "GET actions/workflows/code-quality.yml/runs": {
        workflow_runs: [{ id: 5, status: "completed", conclusion: "success", run_attempt: 1 }],
      },
      "GET actions/runs/5/attempts/1/jobs": {
        jobs: [
          {
            ...{ name: REQUIRED_CHECK, labels: ["ubuntu-latest"], conclusion: "success" },
            steps: [{ name: `Passed on base: ${sha(1)}`, conclusion: "success" }],
          },
        ],
      },
      ...Object.fromEntries(
        Array.from({ length: 30 }, (_, index) => [
          `GET pulls/7/files?per_page=100&page=${index + 1}`,
          page,
        ]).reverse(),
      ),
      "GET pulls/7/files": [],
    });
    assert.equal(await github.passedAsLanding({ number: 7, head: sha(2), main: sha(1) }), false);
  });

  /** A head with one open hold, while `main` is at `now`. */
  const held = (now) => {
    const hold = {
      ...{ id: 9, name: REQUIRED_CHECK, status: "in_progress", started_at: "2027-01-01T10:00:00Z" },
      output: { title: MAIN_MOVED_HOLD_TITLE },
    };
    const { github, calls } = adapter({
      [`GET commits/${sha(2)}/check-runs`]: () => ({ check_runs: [{ ...hold }] }),
      "GET git/ref/heads/main": { object: { sha: now } },
      "PATCH check-runs/9": () =>
        Object.assign(hold, {
          ...{ status: "completed", conclusion: "success" },
          completed_at: "2027-01-01T10:30:00Z",
        }),
      [`POST statuses/${sha(2)}`]: null,
    });
    const end = () =>
      github.endHolds({ head: sha(2), main: sha(1), runUrl: "run/5", now: 5, log: () => {} });
    return { end, written: () => calls.filter(({ call }) => !call.startsWith("GET ")) };
  };

  it("ends a hold with the pass of the landing, in the check and in the status", async () => {
    const { end, written } = held(sha(1));
    assert.equal(await end(), 5);
    const [check, status] = written();
    assert.deepEqual([check.call, check.body.conclusion], ["PATCH check-runs/9", "success"]);
    assert.match(check.body.output.summary, new RegExp(`on \`main\` at ${sha(1)}`, "u"));
    assert.deepEqual([status.body.context, status.body.state], [REQUIRED_CHECK, "success"]);
    // Nothing is left to end, so the next step merges or asks why GitHub refuses.
    assert.equal(await end(), Date.parse("2027-01-01T10:30:00Z"));
    assert.equal(written().length, 2);
  });

  it("leaves the hold of a main newer than the one it was verified on", async () => {
    const { end, written } = held(sha(8));
    assert.equal(await end(), null);
    assert.deepEqual(written(), []);
  });
});
