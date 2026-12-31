import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, it } from "vitest";

import { askTrial, readTrial } from "../lib/parts-request.mjs";
import { MAXIMUM_TRIAL_MINUTES, RESULT_ARTIFACT } from "../lib/repeat-tests-contract.mjs";
import { noPushedCommitText } from "../lib/repeat-tests-text.mjs";

const PUSHED = "a".repeat(40);
const MINUTE = 60_000;

/** A checkout of a pushed commit. `local` are the commits GitHub does not have, `untracked` its files. */
const checkout =
  ({ local = [], untracked = [], pushed = [PUSHED] } = {}) =>
  (args) => {
    const answer = {
      "rev-list": () =>
        args.includes("--max-count=1")
          ? local.filter((commit) => args.includes(commit))
          : args.includes("--first-parent")
            ? pushed
            : [],
      "ls-files": () => untracked,
      "diff-index": () => [],
    }[args[0]];
    return Buffer.from((answer?.() ?? []).join("\n"));
  };

/** GitHub where `running` other requests run, and what was asked of it. */
function github({ running = 0 } = {}) {
  const dispatched = [];
  const runs = Array.from({ length: running }, () => ({ status: "queued", display_title: "x" }));
  const api = async (path, { body } = {}) => {
    if (body !== undefined) {
      dispatched.push(body.inputs);
      runs.unshift({ id: 1, status: "completed", display_title: body.inputs.title });
      return null;
    }
    return path === "rate_limit" ? {} : { workflow_runs: path.includes("/workflows/") ? runs : [] };
  };
  return { api, dispatched };
}

async function ask({ hub = github(), git = checkout(), ...given } = {}) {
  let clock = 0;
  const [said, downloaded] = [[], []];
  const outcome = await askTrial({
    api: hub.api,
    repository: "owner/name",
    git,
    id: "ab12",
    since: PUSHED,
    minutes: 5,
    paths: ["packages/core"],
    withinMs: 10 * MINUTE,
    log: (line) => said.push(line),
    download: (_, artifact) => {
      downloaded.push(artifact);
      return "/nowhere";
    },
    now: () => clock,
    sleep: async (ms) => void (clock += ms),
    ...given,
  });
  return { ...outcome, said, downloaded, dispatched: hub.dispatched };
}

describe("a trial of removable parts on CI (ADR-1090)", () => {
  it("asks the workflow that repeats tests, and reads its result", async () => {
    const { dispatched, downloaded, said } = await ask();
    assert.equal(dispatched.length, 1);
    const [{ title, trial, files, base }] = dispatched;
    assert.equal(base, PUSHED);
    assert.equal(title, "Try parts ab12, waited 0 min");
    assert.deepEqual(JSON.parse(trial), { since: PUSHED, minutes: 5, paths: ["packages/core"] });
    assert.equal(files, "[]");
    assert.deepEqual(downloaded, [RESULT_ARTIFACT]);
    assert.deepEqual(said.slice(0, 1), ["asked for a trial of up to 5 min after 0 min"]);
  });

  it("refuses at once what CI cannot do, and says how to go on", async () => {
    const long = await ask({ minutes: MAXIMUM_TRIAL_MINUTES + 1 });
    assert.match(long.text, /^untried_parts_minutes_too_many: 21 .* at most 20.*--here/u);
    const local = await ask({ since: "b".repeat(40), git: checkout({ local: ["b".repeat(40)] }) });
    assert.match(local.text, /^untried_parts_base_not_pushed: .*--here/u);
    const alone = await ask({ git: checkout({ pushed: [] }) });
    assert.equal(alone.text, noPushedCommitText);
    for (const { exitCode, dispatched } of [long, local, alone])
      assert.deepEqual([exitCode, dispatched.length], [2, 0]);
  });

  it("sends a base GitHub has, and refuses one only this Mac has", async () => {
    const place = mkdtempSync(join(tmpdir(), "lervo-parts-request-"));
    try {
      const git = (args, { env, input } = {}) =>
        execFileSync("git", ["-C", place, ...args], { env: { ...process.env, ...env }, input });
      const commit = () => {
        const author = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
        git([...author, "commit", "-q", "--allow-empty", "--no-verify", "-m", "a"]);
        return git(["rev-parse", "HEAD"]).toString("utf8").trim();
      };
      git(["init", "-q", "-b", "main"]);
      const old = commit();
      git(["update-ref", "refs/remotes/origin/main", old]);
      const own = commit();
      // Another remote is not GitHub's copy of this repository.
      git(["update-ref", "refs/remotes/backup/main", own]);
      const sent = await ask({ git, since: old });
      assert.deepEqual([sent.dispatched.length, sent.dispatched[0]?.base], [1, old]);
      const refused = await ask({ git, since: own });
      assert.match(refused.text, /^untried_parts_base_not_pushed: /u);
      assert.deepEqual([refused.exitCode, refused.dispatched.length], [2, 0]);
    } finally {
      rmSync(place, { recursive: true, force: true });
    }
  });

  it("names the files it does not send", async () => {
    const { said } = await ask({ git: checkout({ untracked: ["new.ts"] }) });
    assert.match(said[0], /does not track them: new\.ts/u);
  });

  it("ends without a trial when no turn came, and says how to go on", async () => {
    const { exitCode, text, dispatched } = await ask({ hub: github({ running: 1 }) });
    assert.deepEqual([exitCode, dispatched.length], [2, 0]);
    assert.match(text, /^untried_parts_not_started: no turn on CI in 10 min.*--here/u);
  });

  it("gives the report with where it ran, and no report as no result", () => {
    const result = { base: "abc", system: "macOS", exitCode: 0, report: "3 parts\n", tail: "" };
    assert.deepEqual(readTrial(result), {
      exitCode: 0,
      text: "3 parts\nTried on macOS in CI. Commit abc, with what the checkout changed since.",
    });
    assert.match(readTrial({ ...result, system: "" }).text, /on an unknown system/u);
    const failed = readTrial({ ...result, exitCode: 1, tail: "untried_parts_not_confined" });
    assert.equal(failed.exitCode, 2);
    assert.match(failed.text, /^untried_parts_failed: .* 1 on CI\.\nuntried_parts_not_confined$/u);
  });
});
