import assert from "node:assert/strict";

import { describe, it } from "vitest";

import { GitHubCallError, STATUS_DESCRIPTION_LIMIT } from "../lib/ci-github-rest.mjs";
import { parseRequest, requestDescription } from "../lib/landing-queue.mjs";
import { withdraw } from "../lib/landing-request.mjs";
import { requestAndDrive } from "./fixtures/drive-landing.mjs";
import { approvedIn, landingGitHubDouble } from "./fixtures/landing-github-double.mjs";

const review = `pli_${"c".repeat(24)}`;
const template = "## Summary\n\n## Risk and recovery\n";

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
      readProofStop: () => null,
      log: (line) => logs.push(line),
      sleep: async () => double.finishRuns(),
      ...overrides,
    });
    return run.then((outcome) => ({ ...outcome, logs }));
  }
  const one = (extra, options) => {
    const double = landingGitHubDouble(options);
    double.add(1, extra);
    return double;
  };

  it("asks, starts the landing step, and ends when the head is on main", async () => {
    const double = one();
    const { code, exitCode, logs } = await drive(double);
    assert.deepEqual([code, exitCode], ["landing_landed", 0]);
    assert.deepEqual(logs, ["landing_waits: #1001 is being verified, 1 asked for."]);
    assert.equal(double.state.stepStarts, 1);
  });

  it("refuses with its own code what may not land, and asks for nothing", async () => {
    const cases = [
      [one(), { review: "approved" }, "landing_review_missing"],
      [one({ draft: true }), {}, "landing_not_open"],
      [one({ state: "closed" }), {}, "landing_not_open"],
      [one(), { head: "h0" }, "landing_head_moved"],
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
    const left = await drive(one({}, { fails: (heads) => heads.includes("h1") }));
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

  it("says so when a landing that could merge stays open", async () => {
    const double = one({}, { held: 100 });
    const { code, exitCode, text } = await drive(double);
    assert.deepEqual([code, exitCode], ["landing_not_merged", 5]);
    assert.match(text, /#1001 could merge at the last 15 looks/u);
    assert.deepEqual(parseRequest(double.state.statuses.get("h1")), { review });
  });

  it("says so when the landing steps keep failing, and waits out a single failure", async () => {
    const ended = (conclusion) => ({ status: "completed", conclusion, html_url: "run/step" });
    const [failed, passed] = [ended("failure"), ended("success")];
    const going = { status: "in_progress", conclusion: null };
    const broken = one();
    // A step that a newer one replaced was cancelled and says nothing.
    broken.state.stepRuns = [going, failed, ended("cancelled"), failed, failed, passed];
    const { code, exitCode, text } = await drive(broken);
    assert.deepEqual([code, exitCode], ["landing_steps_fail", 8]);
    assert.match(text, /run\/step/u);
    assert.deepEqual(parseRequest(broken.state.statuses.get("h1")), { review });
    const once = one();
    once.state.stepRuns = [failed, failed, passed];
    assert.equal((await drive(once)).code, "landing_landed");
  });

  it("looks every two minutes, and starts the landing step again at every fifth look", async () => {
    const double = one();
    const pauses = [];
    await drive(double, {
      sleep: async (ms) => {
        pauses.push(ms / 60_000);
        if (pauses.length === 11) double.finishRuns();
      },
    });
    assert.deepEqual(new Set(pauses), new Set([2]));
    assert.equal(double.state.stepStarts, 3);
  });

  it("goes on after a failed call, gives up after fifteen in a row, and hides no other error", async () => {
    const flaky = one();
    const { openPullRequests } = flaky.github;
    let failures = 28;
    flaky.github.openPullRequests = async () => {
      if (failures-- > 0) throw new GitHubCallError("HTTP 502", 502);
      return openPullRequests();
    };
    const { code, logs } = await drive(flaky);
    assert.equal(code, "landing_landed");
    assert.equal(logs.filter((line) => line.startsWith("landing_look_failed")).length, 14);

    const down = one();
    down.github.openPullRequests = async () => {
      throw new GitHubCallError("HTTP 502", 502);
    };
    await assert.rejects(drive(down), /HTTP 502/u);

    const broken = one();
    broken.github.openPullRequests = async () => {
      throw new TypeError("defect");
    };
    await assert.rejects(drive(broken), /defect/u);
  });

  describe("when the merge needs workflow text that is on no branch", () => {
    const textBranches = ({ state }) =>
      [...state.branches.keys()].filter((name) => name.startsWith("landing-text/"));

    it("writes the merge with its own login, asks again, and deletes its branch at the end", async () => {
      const double = one({}, { rewrites: (head) => head === "h1" });
      await double.github.writeStatus("h1", "pending", requestDescription({ review, limit: 2 }));
      const { code, logs } = await drive(double);
      assert.equal(code, "landing_landed");
      assert.match(logs[0], /^landing_workflow_text: merged #1 on landing-text\/1 /u);
      assert.deepEqual(parseRequest(double.state.statuses.get("h1")), { review, limit: 2 });
      assert.deepEqual(textBranches(double), []);
    });

    it("writes it again when another change reached main first", async () => {
      const double = one({}, { rewrites: (head) => head === "h1" });
      let looks = 0;
      const { code, logs } = await drive(double, {
        sleep: async () => {
          looks += 1;
          // The text written for the older main fits no more.
          if (looks === 1) double.state.main.push("h9");
          double.finishRuns();
        },
      });
      assert.equal(code, "landing_landed");
      assert.equal(logs.filter((line) => line.startsWith("landing_workflow_text")).length, 2);
    });

    it("tells the requester when its login may not write the text either, or it never helps", async () => {
      const unable = one({}, { rewrites: () => true });
      const { join } = unable.github;
      unable.github.join = async (branch, head) =>
        branch.startsWith("landing-text/") ? { outcome: "workflow_text" } : join(branch, head);
      const moving = one({}, { rewrites: () => true });
      const moved = async () => moving.state.main.push("h9");
      for (const [double, overrides, writes] of [
        [unable, {}, 0],
        [moving, { sleep: moved }, 5],
      ]) {
        const { code, exitCode, text, logs } = await drive(double, overrides);
        assert.deepEqual([code, exitCode], ["landing_left_queue", 3]);
        assert.match(text, /^landing_workflow_text: /u);
        assert.ok(text.length <= STATUS_DESCRIPTION_LIMIT, text);
        assert.equal(
          logs.filter((line) => line.startsWith("landing_workflow_text")).length,
          writes,
        );
        assert.deepEqual(textBranches(double), []);
      }
    });

    it("does not ask again for a head that was withdrawn just before the refusal", async () => {
      const double = one({}, { rewrites: () => true });
      const { join, writeStatus } = double.github;
      double.github.join = async (branch, head) => {
        const answer = await join(branch, head);
        await withdraw({ github: { ...double.github, writeStatus }, head });
        return answer;
      };
      assert.equal((await drive(double)).code, "landing_left_queue");
      assert.equal(parseRequest(double.state.statuses.get("h1")), null);
      assert.deepEqual(textBranches(double), []);
    });

    it("lands no head that is withdrawn while its text is written", async () => {
      // A withdrawal right before each call that `land` makes between the refusal and its request.
      const calls = ["deleteBranch", "mainHead", "createBranch", "join", "writeStatus"];
      for (const call of calls) {
        const double = one({}, { rewrites: (head) => head === "h1" });
        const github = { ...double.github };
        let writes = false;
        let withdrawn = false;
        for (const name of calls)
          github[name] = async (...values) => {
            writes ||= name === "deleteBranch" && values[0].startsWith("landing-text/");
            if (writes && !withdrawn && name === call) {
              withdrawn = true;
              await withdraw({ github: double.github, head: "h1" });
            }
            return double.github[name](...values);
          };
        const { code } = await drive({ ...double, github });
        assert.equal(withdrawn, true, call);
        assert.equal(code, "landing_left_queue", call);
        assert.deepEqual(double.state.main, [], call);
        assert.equal(parseRequest(double.state.statuses.get("h1")), null, call);
        assert.deepEqual(textBranches(double), [], call);
      }
    });

    it("deletes the branch that a killed command left", async () => {
      const double = one();
      await double.github.createBranch("landing-text/1", await double.github.mainHead());
      assert.equal((await drive(double)).code, "landing_landed");
      assert.deepEqual(textBranches(double), []);
    });

    it("goes on waiting when another command asked for the head meanwhile", async () => {
      const double = one({}, { rewrites: (head) => head === "h1" });
      const { landingStatus, writeStatus } = double.github;
      let reads = 0;
      double.github.landingStatus = async (head) => {
        const status = await landingStatus(head);
        // Both commands read the refusal; the other one writes the text and asks first.
        if (/^landing_workflow_text:/u.test(status?.description ?? "") && ++reads === 1) {
          await double.github.createBranch("landing-text/1", await double.github.mainHead());
          await double.github.join("landing-text/1", "h1", "Merge the head");
          await writeStatus("h1", "pending", requestDescription({ review }), "pull/1");
        }
        return status;
      };
      const { code, logs } = await drive(double);
      assert.equal(code, "landing_landed");
      assert.equal(logs.filter((line) => line.startsWith("landing_workflow_text")).length, 0);
    });
  });

  it("starts the landing step for a withdrawal, which closes the landing at once", async () => {
    const double = one();
    await withdraw({ github: double.github, head: "h1" });
    assert.equal(double.state.stepStarts, 1);
  });
});
