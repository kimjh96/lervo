import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { describe, it } from "vitest";
import { parse } from "yaml";

import { hold, settle, sweep } from "../ci-main-moved.mjs";
import { adeVerificationRequired } from "../lib/ci-ade-scope.mjs";
import { BudgetSpentError, GitHubCallError, githubApi } from "../lib/ci-github-rest.mjs";
import {
  MAIN_MOVED_HOLD_TITLE,
  REQUIRED_CHECK,
  SETTLE_STEP,
  affectedPullRequests,
  HOLD_STAYS_TEXT,
  attemptName,
  gaveWayText,
  holdRequest,
  holdText,
  mainMovedHolds,
  newestPullRequestRun,
  openedByCancel,
  runPredatesSettle,
  settleDecision,
  sweepDecision,
  verificationJob,
  verificationMayHaveSettled,
  verifiedSinceBaseChange,
} from "../lib/ci-main-moved.mjs";
import { aggregateCiVerification } from "../lib/ci-verification-result.mjs";
import { BASE_CHANGE_HOLD_TITLE } from "../lib/ci-main-moved-gate.mjs";
import { holdSummary } from "../lib/ci-main-moved-holds.mjs";
import { baseChanges } from "../lib/ci-main-moved-base-changes.mjs";
import { COMPARE_FILE_LIMIT } from "../lib/ci-compared-paths.mjs";
import { gitTree } from "./fixtures/github-git-tree.mjs";
import { pullRequestTimelines } from "./fixtures/github-pull-request-timelines.mjs";

const repositoryRoot = resolve(import.meta.dirname, "../../..");
const repository = "kimjh96/lervo";
const adr0742 =
  "docs/decisions/execution/applications/0742-move-the-ade-design-system-into-design-tokens-and-ui-packages.md";
// #1391 changed only ADR-0742; its head 4b5c1db74 passed on a main from 2026-12-07.
const head1391 = "4b5c1db7470157d6315eef188b5041b13c794734";
const otherHead = "b".repeat(40);
const runUrl = "https://github.com/kimjh96/lervo/actions/runs/1";
const since = "2026-12-08T12:00:00Z";

/**
 * A GitHub API double: `routes` maps `METHOD path-prefix` to a body or a function of the body.
 * Every call is recorded, so tests can check what was written and in which order.
 */
function fakeApi(routes) {
  const calls = [];
  const api = async (path, { method = "GET", body } = {}) => {
    calls.push({ method, path, body });
    const key = Object.keys(routes)
      .filter((route) => `${method} ${path}`.startsWith(route))
      .sort((left, right) => right.length - left.length)[0];
    if (key === undefined) throw new GitHubCallError(`no route: ${method} ${path}`, 404);
    const answer = routes[key];
    return typeof answer === "function" ? answer({ path, body }) : answer;
  };
  return { api, calls };
}

function prRun(overrides = {}) {
  return {
    id: 501,
    head_sha: head1391,
    event: "pull_request",
    status: "completed",
    conclusion: "success",
    created_at: "2026-12-08T13:00:00Z",
    path: ".github/workflows/code-quality.yml",
    ...overrides,
  };
}

/** A workflow job carries its `runs-on` labels; a check run the Actions token creates has none. */
const labels = ["ubuntu-latest"];

const settledJobs = {
  jobs: [{ name: REQUIRED_CHECK, status: "completed", labels, steps: [{ name: SETTLE_STEP }] }],
};

/**
 * The 16 jobs run 48189257786 listed on 2026-12-09 while it was held: the hold check run
 * 147921354532 in progress under the verification job's name, with no labels or steps, and no
 * verification job yet, because the test shards it needs had not ended.
 */
const heldRunJobs = [
  ["Plan verification", "completed"],
  ["Reuse native runtime artifacts", "completed"],
  ["ESLint and Prettier", "completed"],
  ["Release manifest and SBOM", "completed"],
  ["Native runtime artifacts", "completed", ["macos-15"]],
  ["Withdraw a native build that did not reproduce", "completed"],
  [REQUIRED_CHECK, "in_progress", []],
  ["Tests (shard 3/6)", "in_progress"],
  ["Tests (shard 6/6)", "in_progress"],
  ["Tests (shard 1/6)", "queued"],
  ["Tests (shard 5/6)", "in_progress"],
  ["Tests (shard 2/6)", "queued"],
  ["Tests (shard 4/6)", "queued"],
  ["Skip the tests of a superseded main push", "completed"],
  ["Cancel a superseded main push run", "completed"],
  ["Distribution smoke checks", "completed"],
].map(([name, status, runsOn = labels]) => ({ name, status, labels: runsOn, steps: [] }));

function holdRoutes({
  before,
  after,
  compare,
  open,
  files = {},
  run = prRun(),
  jobs = settledJobs,
  pullRequests = [],
  baseChangeRuns = [],
}) {
  const routes = {
    [`GET repos/${repository}/compare/${before}...${after}`]: compare,
    [`GET repos/${repository}/pulls?state=open&base=main`]: open,
    [`GET repos/${repository}/actions/workflows/code-quality-main-moved.yml`]: {
      created_at: since,
    },
    [`GET repos/${repository}/actions/workflows/code-quality.yml/runs`]: ({ path }) => ({
      workflow_runs: [{ ...run, head_sha: path.match(/head_sha=([a-f0-9]{40})/u)[1] }],
    }),
    [`GET repos/${repository}/actions/runs/${run.id}/jobs`]: jobs,
    [`GET repos/${repository}/actions/runs/${run.id}`]: run,
    [`POST repos/${repository}/check-runs`]: { id: 9001 },
    [`POST repos/${repository}/statuses/`]: {},
    [`POST repos/${repository}/actions/runs/${run.id}/rerun`]: null,
    // The sweep after the holds finds no hold left open by an earlier push.
    [`GET repos/${repository}/commits/`]: { check_runs: [] },
    // Pull requests and their timelines, read the way the query asks (pli_57ba1bc5).
    "POST graphql": pullRequestTimelines(pullRequests),
    [`GET repos/${repository}/actions/workflows/code-quality-base-change.yml/runs`]: {
      workflow_runs: baseChangeRuns,
    },
  };
  // `files` is what each head changes against `main`; a head behind `main` compares as `diverged`.
  for (const [number, paths] of Object.entries(files)) {
    const { sha } = open.find((pullRequest) => pullRequest.number === Number(number)).head;
    routes[`GET repos/${repository}/compare/${after}...${sha}`] = {
      status: "diverged",
      files: paths.map((filename) => ({ filename })),
    };
  }
  return routes;
}

/** A fixed GraphQL page, for answers that do not depend on the query: an empty list, or no end. */
function baseChangePage(nodes, pageInfo = { hasNextPage: false, endCursor: null }) {
  return { data: { repository: { pullRequests: { pageInfo, nodes } } } };
}

/** The calls that change something, as `METHOD path`; a GraphQL query is a POST that only reads. */
function writesOf(calls) {
  return calls
    .map(({ method, path }) => `${method} ${path}`)
    .filter((call) => !call.startsWith("GET ") && call !== "POST graphql");
}

const quiet = () => {};

/** A fixture keeps a pull request's list as its text; a test can give GitHub's answer itself. */
const recordedText = (value) => (typeof value === "string" ? githubFile(value) : value);

/** What GitHub answers for a file of this text. */
const githubFile = (text) => ({
  encoding: "base64",
  content: Buffer.from(text).toString("base64").replace(/.{60}/gu, "$&\n"),
});

describe("what a push to main changed", () => {
  it("selects pull requests that share a path, or all of them for a shared or unknown change", () => {
    const pullRequests = [
      { number: 1, head: head1391, files: [adr0742] },
      { number: 2, head: otherHead, files: ["apps/ade/src/x.ts"] },
      { number: 3, head: otherHead, files: null },
    ];
    assert.deepEqual(affectedPullRequests({ changed: [adr0742, "docs/y.md"], pullRequests }), [
      { ...pullRequests[0], reason: "same_path", overlap: [adr0742] },
      { ...pullRequests[2], reason: "files_unknown" },
    ]);
    assert.deepEqual(
      affectedPullRequests({ changed: ["package.json"], pullRequests }).map((pr) => pr.reason),
      ["shared_input", "shared_input", "shared_input"],
    );
    assert.deepEqual(
      affectedPullRequests({ changed: null, pullRequests }).map((pr) => pr.reason),
      ["changes_unknown", "changes_unknown", "changes_unknown"],
    );
    assert.deepEqual(
      affectedPullRequests({ changed: ["docs/y.md"], pullRequests: [pullRequests[0]] }),
      [],
    );
  });
});

describe("a push that changed only list entries (ADR-0889)", () => {
  const fixture = resolve(import.meta.dirname, "fixtures/main-moved-list-pushes.json");
  const ignore = ".prettierignore";
  const baseline = "scripts/quality/function-length-baseline.json";
  const allowlist = "scripts/quality/idle-timer-allowlist.json";
  const reviews = "scripts/code-convention-reviews.json";

  async function replay(
    merged,
    { contents = {}, contentsBefore = {}, extraChanged = [], open } = {},
  ) {
    const { pushes } = JSON.parse(await readFile(fixture, "utf8"));
    const recorded = pushes.find((candidate) => candidate.merged === merged);
    const { before, after } = recorded.push;
    const pullRequests = open ?? recorded.open;
    const routes = holdRoutes({
      before,
      after,
      compare: {
        status: "ahead",
        files: [...recorded.changed, ...extraChanged].map((filename) => ({ filename })),
      },
      open: pullRequests.map(({ number }) => ({
        number,
        head: { sha: String(number).padStart(40, "0") },
      })),
      files: Object.fromEntries(pullRequests.map(({ number, files }) => [number, files])),
    });
    // `lists` is what a pull request's own copy of a list says at its merge base and at its head.
    for (const { number, lists } of pullRequests.filter((pullRequest) => pullRequest.lists)) {
      const head = String(number).padStart(40, "0");
      const mergeBase = String(number).padStart(40, "a");
      routes[`GET repos/${repository}/compare/${after}...${head}`].merge_base_commit = {
        sha: mergeBase,
      };
      for (const [path, [base, own]] of Object.entries(lists)) {
        routes[`GET repos/${repository}/contents/${path}?ref=${mergeBase}`] = recordedText(base);
        routes[`GET repos/${repository}/contents/${path}?ref=${head}`] = recordedText(own);
      }
    }
    for (const [path, texts] of Object.entries(recorded.lists))
      for (const side of ["before", "after"])
        routes[`GET repos/${repository}/contents/${path}?ref=${recorded.push[side]}`] = githubFile(
          texts[side],
        );
    for (const [revision, answers] of [
      [before, contentsBefore],
      [after, contents],
    ])
      for (const [path, answer] of Object.entries(answers))
        routes[`GET repos/${repository}/contents/${path}?ref=${revision}`] = answer;
    const { api, calls } = fakeApi(routes);
    const outcomes = await hold({ api, repository, before, after, runUrl, log: quiet });
    const held = Object.fromEntries(outcomes.map(({ number, reason }) => [number, reason]));
    return { held, calls, lists: recorded.lists };
  }

  it("replays 531b43b47: holds the pull requests that share a path, not every one", async () => {
    const { held } = await replay(2011);
    assert.deepEqual(held, { 2026: "same_path", 2032: "same_path", 2041: "same_path" });
  });

  it("replays 9d2c36f62: #2026, which had passed six shards, keeps its pass", async () => {
    const { held, calls } = await replay(2030);
    assert.deepEqual(held, { 2041: "same_path" });
    assert.equal(calls.filter(({ path }) => path.includes("/check-runs")).length > 0, true);
    assert.deepEqual(writesOf(calls), [
      `POST repos/${repository}/check-runs`,
      `POST repos/${repository}/statuses/${"2041".padStart(40, "0")}`,
    ]);
  });

  it("replays fd9726a80: an idle timer entry holds the one that shares a path, not #2417", async () => {
    const { held } = await replay(2446);
    assert.deepEqual(held, { 2451: "same_path" });
  });

  it("replays 12d6efbe6: reviews of other files do not hold a landing (ADR-1086)", async () => {
    assert.deepEqual((await replay(2808)).held, {});
    const { lists } = await replay(2808);
    const threshold = lists[reviews].after.replace("400", "300");
    const { held } = await replay(2808, { contents: { [reviews]: githubFile(threshold) } });
    assert.deepEqual(held, { 2865: "same_path" });
  });

  it("holds by a path's idle timer entries when only the first or only the last changed", async () => {
    const { lists } = await replay(2446);
    const recorded = JSON.parse(lists[allowlist].after);
    const path = "packages/repository-knowledge-runtime/src/provider-call.ts";
    const twoEntries = (first, last) =>
      githubFile(
        JSON.stringify({
          ...recorded,
          entries: [
            { path, kind: "interval", count: first, reason: "Ends with the call." },
            { path, kind: "rearm", count: last, reason: "Ends with the call." },
          ],
        }),
      );
    const open = [
      { number: 7, files: [path] },
      { number: 8, files: ["docs/other.md"] },
    ];
    for (const [name, after] of Object.entries({ first: [2, 1], last: [1, 2] })) {
      const { held } = await replay(2446, {
        contentsBefore: { [allowlist]: twoEntries(1, 1) },
        contents: { [allowlist]: twoEntries(...after) },
        open,
      });
      assert.deepEqual(held, { 7: "listed_path" }, name);
    }
  });

  it("holds every pull request when the idle timer allowlist changed its scope", async () => {
    const { lists } = await replay(2446);
    const scope = lists[allowlist].after.replace("packages/sync/src", "packages/core/src");
    const { held } = await replay(2446, { contents: { [allowlist]: githubFile(scope) } });
    assert.deepEqual(held, { 2417: "shared_input", 2442: "shared_input", 2451: "shared_input" });
  });

  it("holds a pull request that changed a path only a list entry names, or a file below it", () => {
    const pullRequest = { number: 7, head: otherHead, files: ["docs/a/b.md", "docs/ab.md"] };
    const select = (entry) =>
      affectedPullRequests({
        changed: [ignore],
        listed: new Map([[ignore, [entry]]]),
        pullRequests: [pullRequest],
      });
    const affected = [{ ...pullRequest, reason: "listed_path", overlap: ["docs/a/b.md"] }];
    assert.deepEqual(select("docs/a/b.md"), affected);
    assert.deepEqual(select("docs/a"), affected);
    assert.deepEqual(select("docs/other.md"), []);
    assert.match(holdSummary(affected[0], head1391), /list says about paths.*- `docs\/a\/b\.md`/su);
    // The author reads here how the head goes on, now that no rerun comes by itself (ADR-1047).
    assert.match(holdSummary(affected[0], head1391), /landing\.mjs land` \(ADR-1047\)/u);
  });

  /** The allowlist of push 2446 with one more timer entry for each of `paths`. */
  function allowlistWith(text, ...paths) {
    const list = JSON.parse(text);
    const added = paths.map((path) => ({ path, kind: "interval", count: 1, reason: "Ends." }));
    return githubFile(JSON.stringify({ ...list, entries: [...list.entries, ...added] }));
  }

  it("does not hold a pull request that changed only other entries of the same list", async () => {
    const { lists } = await replay(2446);
    const base = lists[allowlist].before;
    const own = (path) => ({ [allowlist]: [githubFile(base), allowlistWith(base, path)] });
    const pushed = "packages/repository-knowledge-runtime/src/provider-call.ts";
    const free = "packages/zeta/src/own.ts";
    const { held } = await replay(2446, {
      contents: { [allowlist]: allowlistWith(base, pushed) },
      open: [
        { number: 7, files: [allowlist, free], lists: own(free) },
        { number: 8, files: [allowlist], lists: own(pushed) },
      ],
    });
    assert.deepEqual(held, { 8: "same_path" });
  });

  it("holds a pull request whose own list entry names a file the push changed", async () => {
    const { lists } = await replay(2446);
    const base = lists[allowlist].before;
    const changed = "packages/zeta/src/changed.ts";
    const { held } = await replay(2446, {
      extraChanged: [changed],
      open: [
        {
          number: 7,
          files: [allowlist],
          lists: { [allowlist]: [githubFile(base), allowlistWith(base, changed)] },
        },
      ],
    });
    assert.deepEqual(held, { 7: "same_path" });
  });

  it("holds a pull request whose own list changed beyond its entries or cannot be read", async () => {
    const { lists } = await replay(2446);
    const base = lists[allowlist].before;
    const scope = base.replace("packages/sync/src", "packages/core/src");
    const refused = () => {
      throw new GitHubCallError("HTTP 404", 404);
    };
    const open = [
      {
        number: 7,
        files: [allowlist],
        lists: { [allowlist]: [githubFile(base), githubFile(scope)] },
      },
      { number: 8, files: [allowlist], lists: { [allowlist]: [githubFile(base), refused] } },
    ];
    const { held } = await replay(2446, { open });
    assert.deepEqual(held, { 7: "same_path", 8: "same_path" });
    const spent = () => {
      throw new BudgetSpentError("github_budget_spent");
    };
    open[1].lists[allowlist][1] = spent;
    await assert.rejects(replay(2446, { open }), BudgetSpentError);
  });

  it("holds when one side's entry names a folder above the other's", () => {
    const own = (path) => ({
      number: 7,
      head: otherHead,
      files: [ignore],
      entries: new Map([[ignore, [path]]]),
    });
    const select = (path) =>
      affectedPullRequests({
        changed: [ignore],
        listed: new Map([[ignore, ["docs/a/b.md"]]]),
        pullRequests: [own(path)],
      }).map(({ reason }) => reason);
    assert.deepEqual(select("docs/a"), ["same_path"]);
    assert.deepEqual(select("docs/a/b.md/c"), ["same_path"]);
    assert.deepEqual(select("docs/ab.md"), []);
  });

  it("holds every pull request when a list changed beyond its entries or cannot be read", async () => {
    const all = { 2026: "shared_input", 2031: "shared_input", 2032: "shared_input" };
    const every = { ...all, 2041: "shared_input" };
    const { lists } = await replay(2030);
    const cases = {
      "another ignore line": { [ignore]: githubFile(`dist/\n${lists[ignore].after}`) },
      "another limit": { [baseline]: githubFile(lists[baseline].after.replace("150", "140")) },
      "content GitHub leaves out": { [ignore]: { encoding: "none", content: "" } },
      "a refused read": {
        [baseline]: () => {
          throw new GitHubCallError("HTTP 404", 404);
        },
      },
    };
    for (const [name, contents] of Object.entries(cases))
      assert.deepEqual((await replay(2030, { contents })).held, every, name);
  });

  it("reads no list when another shared input changed, and stops on a spent budget", async () => {
    const { held, calls } = await replay(2030, { extraChanged: ["package.json"] });
    assert.deepEqual(new Set(Object.values(held)), new Set(["shared_input"]));
    assert.equal(
      calls.some(({ path }) => path.includes("/contents/")),
      false,
    );
    const spent = () => {
      throw new BudgetSpentError("github_budget_spent");
    };
    await assert.rejects(replay(2030, { contents: { [ignore]: spent } }), BudgetSpentError);
  });
});

describe("a push that is an ADE release (ADR-1086)", () => {
  const fixture = resolve(import.meta.dirname, "fixtures/main-moved-ade-releases.json");
  const lock = "apps/ade/Cargo.lock";

  async function replay(merged, { texts = {}, extraChanged = [], open } = {}) {
    const { pushes } = JSON.parse(await readFile(fixture, "utf8"));
    const recorded = pushes.find((candidate) => candidate.merged === merged);
    const { before, after } = recorded.push;
    const pullRequests = open ?? recorded.open;
    const routes = holdRoutes({
      before,
      after,
      compare: {
        status: "ahead",
        files: [...recorded.changed, ...extraChanged].map((filename) => ({ filename })),
      },
      open: pullRequests.map(({ number }) => ({
        number,
        head: { sha: String(number).padStart(40, "0") },
      })),
      files: Object.fromEntries(pullRequests.map(({ number, files }) => [number, files])),
    });
    for (const [path, recordedTexts] of Object.entries(recorded.texts)) {
      const own = { ...recordedTexts, ...texts[path] };
      for (const [side, revision] of Object.entries(recorded.push))
        routes[`GET repos/${repository}/contents/${path}?ref=${revision}`] =
          typeof own[side] === "function" ? own[side] : githubFile(own[side]);
    }
    const { api, calls } = fakeApi(routes);
    const outcomes = await hold({ api, repository, before, after, runUrl, log: quiet });
    const held = Object.fromEntries(outcomes.map(({ number, reason }) => [number, reason]));
    return { held, calls, texts: recorded.texts };
  }

  it("replays fc7be2b22: #2738, which shares no release file, keeps its pass", async () => {
    assert.deepEqual((await replay(2729)).held, {});
  });

  it("replays c2269c565: #2802 changed Cargo.lock too, so it is still held", async () => {
    assert.deepEqual((await replay(2800)).held, { 2802: "same_path" });
  });

  it("holds the ADE pull requests when the push changed more of the ADE than its version", async () => {
    const ade = { open: [{ number: 7, files: ["apps/ade/src/a.ts"] }] };
    assert.deepEqual((await replay(2729, ade)).held, {});
    const held = { 7: "ade_input" };
    const source = { ...ade, extraChanged: ["apps/ade/src/b.ts"] };
    assert.deepEqual((await replay(2729, source)).held, held);
    const { texts } = await replay(2729);
    const refused = () => {
      throw new GitHubCallError("HTTP 404", 404);
    };
    const cases = {
      "another crate version": texts[lock].after.replace(
        /(name = "serde"\nversion = ")[^"]+/u,
        "$19.9.9",
      ),
      "another line": `${texts[lock].after}\n`,
      "a refused read": refused,
    };
    for (const [name, after] of Object.entries(cases))
      assert.deepEqual(
        (await replay(2729, { ...ade, texts: { [lock]: { after } } })).held,
        held,
        name,
      );
  });

  it("reads no version file when every pull request is held, and stops on a spent budget", async () => {
    const spent = () => {
      throw new BudgetSpentError("github_budget_spent");
    };
    await assert.rejects(replay(2729, { texts: { [lock]: { after: spent } } }), BudgetSpentError);
    const { calls } = await replay(2729, { extraChanged: ["package.json"] });
    assert.equal(
      calls.some(({ path }) => path.includes("/contents/")),
      false,
    );
  });
});

describe("which run verifies a held head", () => {
  it("takes the newest pull request run of that head, never one GitHub holds for approval", () => {
    const runs = [
      prRun({ id: 1, created_at: "2026-12-08T10:00:00Z" }),
      prRun({ id: 2, created_at: "2026-12-08T11:00:00Z" }),
      prRun({ id: 3, created_at: "2026-12-08T12:00:00Z", head_sha: otherHead }),
      prRun({ id: 4, created_at: "2026-12-08T12:00:00Z", event: "push" }),
    ];
    assert.equal(newestPullRequestRun(runs, head1391).id, 2);
    assert.equal(newestPullRequestRun([prRun({ conclusion: "action_required" })], head1391), null);
    assert.equal(newestPullRequestRun([], head1391), null);
  });

  it("knows whether the verification job may already have read the holds", () => {
    assert.equal(verificationMayHaveSettled({ status: "queued" }, []), false);
    const job = (status) => [{ name: REQUIRED_CHECK, status, labels }];
    for (const status of ["queued", "waiting", "requested", "pending"])
      assert.equal(
        verificationMayHaveSettled({ status: "in_progress" }, job(status)),
        false,
        status,
      );
    assert.equal(verificationMayHaveSettled({ status: "in_progress" }, job("in_progress")), true);
    assert.equal(verificationMayHaveSettled({ status: "in_progress" }, []), true);
  });

  it("does not take a hold check run listed among the jobs for the verification job", () => {
    const running = { status: "in_progress" };
    assert.equal(verificationMayHaveSettled(running, heldRunJobs, heldRunJobs.length), false);
    const completedHold = { name: REQUIRED_CHECK, status: "completed", labels: [], steps: [] };
    const queued = { name: REQUIRED_CHECK, status: "queued", labels };
    assert.equal(verificationJob([completedHold, queued]), queued);
    assert.equal(verificationMayHaveSettled(running, [completedHold, queued], 2), false);
    assert.equal(verificationJob([completedHold]), undefined);
  });

  it("counts a missing verification job as started only when the job list may be cut off", () => {
    const running = { status: "in_progress" };
    const others = heldRunJobs.filter(({ name }) => name !== REQUIRED_CHECK);
    assert.equal(verificationMayHaveSettled(running, others, others.length), false);
    assert.equal(verificationMayHaveSettled(running, others, others.length + 1), true);
    assert.equal(verificationMayHaveSettled(running, others), true);
  });

  it("finds the verification job a base-change run calls under the caller's name", () => {
    const called = {
      name: `Verify on the new base / ${REQUIRED_CHECK}`,
      status: "in_progress",
      labels,
    };
    assert.equal(verificationJob([{ name: "Verify on the new base", labels }, called]), called);
    assert.equal(verificationMayHaveSettled({ status: "in_progress" }, [called], 1), true);
    assert.equal(verificationJob([{ name: `x${REQUIRED_CHECK}`, labels }]), undefined);
  });

  it("does not hold a head whose run started from a definition without the settle step", () => {
    const run = prRun({ created_at: "2026-12-08T11:00:00Z" });
    const withSteps = (names) => [
      { name: REQUIRED_CHECK, labels: [], steps: [] },
      { name: REQUIRED_CHECK, labels, steps: names.map((name) => ({ name })) },
    ];
    assert.equal(
      runPredatesSettle({ run, jobs: withSteps(["Set up Node"]), settleSince: since }),
      true,
    );
    assert.equal(
      runPredatesSettle({ run, jobs: withSteps([SETTLE_STEP]), settleSince: since }),
      false,
    );
    assert.equal(runPredatesSettle({ run, jobs: [], settleSince: since }), true);
    assert.equal(
      runPredatesSettle({
        run: prRun({ created_at: "2026-12-08T13:00:00Z" }),
        jobs: [],
        settleSince: since,
      }),
      false,
    );
    assert.equal(runPredatesSettle({ run, jobs: [], settleSince: null }), false);
  });
});

describe("what a verification does with the holds", () => {
  const held = [
    { id: 1, status: "in_progress", external_id: "c".repeat(40) },
    { id: 2, status: "completed", conclusion: "failure", external_id: "d".repeat(40) },
  ];
  const all = (value) => new Map(held.map(({ id }) => [id, value]));

  it("settles every hold the tested base covers with its own verdict", () => {
    assert.deepEqual(settleDecision({ holds: [], covered: new Map(), verification: "success" }), {
      action: "none",
    });
    assert.deepEqual(settleDecision({ holds: held, covered: all(true), verification: "success" }), {
      action: "settle",
      conclusion: "success",
      holds: held,
    });
    // Only the hold whose state differs is written again.
    assert.deepEqual(settleDecision({ holds: held, covered: all(true), verification: "failure" }), {
      action: "settle",
      conclusion: "failure",
      holds: [held[0]],
    });
  });

  // Run 48164090332 attempt 3 on f748c3684 (#1583): a person cancelled it to free runners after its
  // plan passed, and the settle step failed both holds of the approved head (pli_1517b970).
  it("keeps the holds open and names the run again when it was cancelled before a verdict", () => {
    const open = (id, text) => ({
      id,
      status: "in_progress",
      started_at: `2026-12-09T00:0${id}:00Z`,
      external_id: "e".repeat(40),
      output: { title: MAIN_MOVED_HOLD_TITLE, text },
    });
    const holds = [open(1, holdText(48164090332)), open(2, holdText(48164090332)), held[1]];
    const covered = new Map(holds.map(({ id }) => [id, true]));
    // Whatever the base covered or could not read, a cancelled run fails nothing.
    for (const value of [true, false, null])
      for (const untested of [false, true])
        assert.deepEqual(
          settleDecision({
            holds,
            covered: new Map(holds.map(({ id }) => [id, value])),
            verification: "cancelled",
            untested,
          }),
          { action: "cancelled", reopen: holds[1], rerun: true },
          `${value} ${untested}`,
        );
    // A run cancelled again after such a hold reruns nothing, since a job past its time limit also
    // ends cancelled and would rerun forever.
    const again = [...holds, open(3, holdText(48164090332, { cancelled: true }))];
    assert.deepEqual(settleDecision({ holds: again, covered, verification: "cancelled" }), {
      action: "cancelled",
      reopen: again[3],
      rerun: false,
    });
    // A verdict after it settles that hold like any other.
    assert.equal(
      settleDecision({
        holds: again,
        covered: new Map(again.map(({ id }) => [id, true])),
        verification: "success",
      }).action,
      "settle",
    );
    // With every hold already completed there is nothing to keep open.
    assert.deepEqual(settleDecision({ holds: [held[1]], covered, verification: "cancelled" }), {
      action: "none",
    });
    // A run that gave way to a base change still settles nothing.
    assert.equal(
      settleDecision({ holds, covered, verification: "cancelled", superseded: "base_change" })
        .action,
      "superseded",
    );
  });

  it("marks a hold a cancelled run opened, and still names the run to rerun", () => {
    const text = holdText(77, { cancelled: true });
    assert.deepEqual(holdRequest({ output: { text } }), { runId: 77 });
    assert.equal(openedByCancel({ output: { text } }), true);
    assert.equal(openedByCancel({ output: { text: holdText(77) } }), false);
    assert.equal(openedByCancel({ output: {} }), false);
    assert.deepEqual(holdRequest({ output: { text: holdText(null, { cancelled: true }) } }), {
      stays: true,
    });
  });

  it("asks for a rerun when the tested base lacks a hold's main, and leaves unreadable ones open", () => {
    const mixed = new Map([
      [1, true],
      [2, false],
    ]);
    // Each names the newest hold it leaves open, which the job opens again above its own check run.
    assert.deepEqual(settleDecision({ holds: held, covered: mixed, verification: "success" }), {
      action: "rerun",
      reopen: held[1],
    });
    assert.deepEqual(
      settleDecision({ holds: held, covered: new Map([[1, true]]), verification: "success" }),
      { action: "unknown", reopen: held[1] },
    );
    assert.equal(
      settleDecision({ holds: held, covered: all(false), verification: "success" }).reopen,
      held[1],
    );
  });

  it("fails every hold when a failed run tested the head on no main", () => {
    const unread = all(null);
    // Only the open hold is written again; the one already failed keeps its state.
    assert.deepEqual(
      settleDecision({ holds: held, covered: unread, verification: "failure", untested: true }),
      { action: "untested", conclusion: "failure", holds: [held[0]] },
    );
    // A passing run without a base gave no verdict on any main, so the holds stay open; a cancelled
    // one keeps them open too, and names this run for the sweep.
    assert.equal(
      settleDecision({ holds: held, covered: unread, verification: "success", untested: true })
        .action,
      "unknown",
    );
    assert.equal(
      settleDecision({ holds: held, covered: unread, verification: "cancelled", untested: true })
        .action,
      "cancelled",
    );
    // A run that had a base but could not read a hold's main still leaves it open.
    assert.equal(
      settleDecision({ holds: held, covered: unread, verification: "failure" }).action,
      "unknown",
    );
    assert.equal(
      settleDecision({
        holds: held,
        covered: unread,
        verification: "failure",
        untested: true,
        superseded: "base_change",
      }).action,
      "superseded",
    );
  });

  it("settles nothing from a run that gave way without a verdict", () => {
    assert.deepEqual(
      settleDecision({
        holds: held,
        covered: all(true),
        verification: "success",
        superseded: "base_change",
      }),
      { action: "superseded" },
    );
  });

  it("names in a hold the run that settles it, or that nothing reruns it", () => {
    assert.deepEqual(holdRequest({ output: { text: holdText(501) } }), { runId: 501 });
    assert.deepEqual(holdRequest({ output: { text: holdText(null) } }), { stays: true });
    assert.equal(holdText("0"), HOLD_STAYS_TEXT);
    assert.deepEqual(holdRequest({ output: { text: "something else" } }), { stays: true });
    // Holds opened before ADR-0802 carry no text.
    assert.deepEqual(holdRequest({ output: { text: null } }), { legacy: true });
    assert.deepEqual(holdRequest({ output: {} }), { legacy: true });
  });
});

describe("what the sweep does with a head", () => {
  const opened = "2026-12-08T21:12:26Z";
  const hold = (overrides = {}) => ({
    id: 9001,
    status: "in_progress",
    started_at: opened,
    output: { text: holdText(501) },
    ...overrides,
  });
  // Run 48156924365: created 20:43:00Z, its second attempt started 21:12:24Z, two seconds before
  // the hold a push opened right after asking for that attempt.
  const ended = prRun({ run_started_at: "2026-12-08T21:12:24Z" });

  it("reruns a run that ended with a hold newer than its latest attempt", () => {
    const run = prRun({ run_started_at: "2026-12-08T21:00:00Z" });
    assert.equal(sweepDecision({ holds: [hold()], run, headSha: head1391 }), "rerun");
    // Without `run_started_at`, the run's creation counts as its attempt.
    const created = prRun({ created_at: "2026-12-08T21:00:00Z" });
    assert.equal(sweepDecision({ holds: [hold()], run: created, headSha: head1391 }), "rerun");
  });

  it("reruns the attempt a push asked for once more when it ended without settling", () => {
    assert.equal(sweepDecision({ holds: [hold()], run: ended, headSha: head1391 }), "rerun");
  });

  it("leaves open a hold an attempt newer than it did not settle, instead of looping", () => {
    const later = prRun({ run_started_at: "2026-12-08T21:30:00Z" });
    assert.equal(sweepDecision({ holds: [hold()], run: later, headSha: head1391 }), "stays");
  });

  it("does nothing while no hold is open or the run still goes on", () => {
    const done = hold({ status: "completed", started_at: "2026-12-08T23:00:00Z" });
    assert.equal(sweepDecision({ holds: [done], run: ended, headSha: head1391 }), "settled");
    assert.equal(sweepDecision({ holds: [], run: ended, headSha: head1391 }), "settled");
    const running = prRun({ status: "in_progress" });
    assert.equal(sweepDecision({ holds: [hold()], run: running, headSha: head1391 }), "running");
  });

  it("judges the newest open hold, and leaves one that names no run open", () => {
    const older = hold({ id: 1, started_at: "2026-12-08T20:00:00Z" });
    const stays = hold({ id: 2, output: { text: HOLD_STAYS_TEXT } });
    assert.equal(sweepDecision({ holds: [older, stays], run: ended, headSha: head1391 }), "stays");
    assert.equal(sweepDecision({ holds: [stays, older], run: ended, headSha: head1391 }), "stays");
  });

  it("reruns nothing for a missing, foreign, or superseded run", () => {
    assert.equal(sweepDecision({ holds: [hold()], run: null, headSha: head1391 }), "no_run");
    assert.equal(sweepDecision({ holds: [hold()], run: ended, headSha: otherHead }), "no_run");
    const moved = prRun({
      run_started_at: "2026-12-08T21:00:00Z",
      pull_requests: [{ number: 7, head: { sha: otherHead } }],
    });
    assert.equal(sweepDecision({ holds: [hold()], run: moved, headSha: head1391 }), "superseded");
  });

  it("tells its holds apart from the base change's", () => {
    const runs = [
      { id: 1, name: REQUIRED_CHECK, output: { title: MAIN_MOVED_HOLD_TITLE } },
      { id: 2, name: REQUIRED_CHECK, output: { title: "Verification on the new base" } },
      { id: 3, name: REQUIRED_CHECK, output: { title: null } },
    ];
    assert.deepEqual(
      mainMovedHolds(runs).map(({ id }) => id),
      [1],
    );
  });
});

describe("#1391 replayed on the main that took e6831f286", () => {
  // #1409 merged e6831f286 into main as aa6efca09 at 06:26Z on 2026-12-08, adding 126 bytes to
  // ADR-0742. #1391 had passed on a main from 2026-12-07 at 16,372 bytes, merged unchanged at
  // 10:58Z, and its merge 62e52a1ad left ADR-0742 at 16,498 bytes, over the 16,384-byte limit; main
  // run 48045163414 failed. `git merge-tree aa6efca09 4b5c1db74` gives the same 16,498 bytes.
  const fixture = resolve(import.meta.dirname, "fixtures/main-moved-1409-push.json");

  it("holds #1391's head, and its rerun's failure keeps the merge refused", async () => {
    const { push, changed } = JSON.parse(await readFile(fixture, "utf8"));
    assert.ok(changed.includes(adr0742));
    const { api, calls } = fakeApi(
      holdRoutes({
        before: push.before,
        after: push.after,
        compare: { status: "ahead", files: changed.map((filename) => ({ filename })) },
        open: [{ number: 1391, head: { sha: head1391 } }],
      }),
    );
    const outcomes = await hold({
      api,
      repository,
      before: push.before,
      after: push.after,
      runUrl,
      log: quiet,
    });
    // The push also changed eslint.config.js, pnpm-lock.yaml and CI checks, so every pull request
    // is held, and no pull request file list is read.
    assert.deepEqual(outcomes, [{ number: 1391, reason: "shared_input", outcome: "sweep" }]);
    assert.equal(
      calls.some(({ path }) => path.includes(`/compare/${push.after}...`)),
      false,
    );
    const created = calls.find(
      ({ method, path }) => method === "POST" && path.endsWith("/check-runs"),
    );
    assert.deepEqual(
      { ...created.body, output: { title: created.body.output.title } },
      {
        name: REQUIRED_CHECK,
        head_sha: head1391,
        status: "in_progress",
        external_id: push.after,
        details_url: runUrl,
        output: { title: MAIN_MOVED_HOLD_TITLE },
      },
    );
    // The hold and its status are the only writes; the sweep alone starts reruns, a few at a time
    // (ADR-0971).
    assert.deepEqual(writesOf(calls), [
      `POST repos/${repository}/check-runs`,
      `POST repos/${repository}/statuses/${head1391}`,
    ]);
    // The hold names the run the sweep reruns if it ends with the hold still open.
    assert.equal(created.body.output.text, holdText(501));

    // The rerun plans on main at or after aa6efca09; docs:check fails on 16,498 bytes, and the
    // verification job completes the hold as a failure, so the required check stays red.
    const settled = fakeApi({
      [`GET repos/${repository}/commits/${head1391}/check-runs`]: {
        check_runs: [
          {
            id: 9001,
            name: REQUIRED_CHECK,
            status: "in_progress",
            external_id: push.after,
            output: { title: MAIN_MOVED_HOLD_TITLE },
          },
        ],
      },
      [`PATCH repos/${repository}/check-runs/9001`]: {},
      [`POST repos/${repository}/statuses/`]: {},
    });
    const action = await settle({
      api: settled.api,
      repository,
      headSha: head1391,
      testedBase: push.after,
      verification: "failure",
      superseded: "",
      runId: 501,
      runUrl,
      log: quiet,
    });
    assert.equal(action, "settle");
    const patch = settled.calls.find(({ method }) => method === "PATCH");
    assert.equal(patch.body.status, "completed");
    assert.equal(patch.body.conclusion, "failure");
  });

  it("holds #1391 for the shared ADR alone, and leaves a pull request elsewhere unheld", async () => {
    const before = "e".repeat(40);
    const after = "f".repeat(40);
    const { api, calls } = fakeApi(
      holdRoutes({
        before,
        after,
        compare: { status: "ahead", files: [{ filename: adr0742 }] },
        open: [
          { number: 1391, head: { sha: head1391 } },
          { number: 1500, head: { sha: otherHead } },
        ],
        files: { 1391: [adr0742], 1500: ["apps/ade/src/x.ts"] },
      }),
    );
    const outcomes = await hold({ api, repository, before, after, runUrl, log: quiet });
    assert.deepEqual(outcomes, [{ number: 1391, reason: "same_path", outcome: "sweep" }]);
    const created = calls.filter(
      ({ method, path }) => method === "POST" && path.endsWith("/check-runs"),
    );
    assert.equal(created.length, 1);
    assert.match(created[0].body.output.summary, /0742-move-the-ade-design-system/u);
  });
});

describe("#1421 replayed on the mains that took #1464 and #1541 (ADR-0800)", () => {
  // #1421's last ADE run passed at 14:19:59Z on 2026-12-08, on a main at 456c4046b. #1464 merged
  // e7723f730 at 14:20:25Z and #1541 merged 4e15bb3e3 at 14:26:17Z, both adding ADE checks under
  // apps/ade/scripts. #1421 merged unchanged at 15:00:15Z: the ADE workflow was path-filtered, not
  // required, and nothing verified it again, so the checks it broke first ran on main.
  const fixture = resolve(import.meta.dirname, "fixtures/main-moved-1421-ade.json");
  const adeScripts = (paths) => paths.filter((path) => path.startsWith("apps/ade/scripts/"));

  it("holds #1421 on each push, and on the ADE check scripts alone", async () => {
    const { pullRequest, pushes } = JSON.parse(await readFile(fixture, "utf8"));
    for (const push of pushes) {
      for (const [changed, reason] of [
        // Both pushes also changed ade-motion.md, which #1421 changed too.
        [push.changed, "same_path"],
        // A check script shares no file with #1421, and still runs over its stylesheets.
        [adeScripts(push.changed), "ade_input"],
      ]) {
        assert.ok(changed.length > 0, `#${push.pullRequest}`);
        const { api, calls } = fakeApi(
          holdRoutes({
            before: push.before,
            after: push.after,
            compare: { status: "ahead", files: changed.map((filename) => ({ filename })) },
            open: [
              { number: pullRequest.number, head: { sha: pullRequest.head } },
              { number: 1500, head: { sha: otherHead } },
            ],
            files: {
              [pullRequest.number]: pullRequest.files,
              1500: ["packages/core/src/x.ts", "docs/y.md"],
            },
          }),
        );
        const outcomes = await hold({
          api,
          repository,
          before: push.before,
          after: push.after,
          runUrl,
          log: quiet,
        });
        assert.deepEqual(
          outcomes,
          [{ number: pullRequest.number, reason, outcome: "sweep" }],
          `#${push.pullRequest} ${reason}`,
        );
        const created = calls.find(
          ({ method, path }) => method === "POST" && path.endsWith("/check-runs"),
        );
        assert.equal(created.body.head_sha, pullRequest.head);
        assert.equal(created.body.external_id, push.after);
      }
    }
  });

  it("verifies the ADE in the rerun, so a failed ADE job keeps the hold failed", async () => {
    const { pullRequest } = JSON.parse(await readFile(fixture, "utf8"));
    assert.equal(
      adeVerificationRequired({ eventName: "pull_request", paths: pullRequest.files }),
      true,
    );
    const passed = {
      coverage: "full",
      plan: "success",
      quality: "success",
      build: "success",
      tests: "success",
      distribution: "skipped",
      distributionRequired: false,
      ade: "success",
      adeBrowser: "success",
      adeRequired: true,
    };
    assert.equal(aggregateCiVerification(passed), "passed");
    assert.equal(aggregateCiVerification({ ...passed, adeBrowser: "failure" }), "failed");
  });

  it("holds no pull request outside the ADE for an ADE change it shares no file with", () => {
    const pullRequests = [
      { number: 1, head: otherHead, files: ["packages/core/src/x.ts"] },
      { number: 2, head: otherHead, files: ["packages/ui/src/Sheet/Sheet.tsx"] },
      { number: 3, head: otherHead, files: [".changes/ade/relint_x.yaml"] },
    ];
    assert.deepEqual(
      affectedPullRequests({ changed: ["apps/ade/scripts/check-motion.mjs"], pullRequests }).map(
        ({ number, reason }) => [number, reason],
      ),
      [
        [2, "ade_input"],
        [3, "ade_input"],
      ],
    );
    assert.deepEqual(
      affectedPullRequests({
        changed: ["packages/core/src/y.ts"],
        pullRequests: [pullRequests[1]],
      }),
      [],
    );
  });

  it("holds an ADE pull request when main changes only what the ADE reads outside apps/ade", () => {
    // Orin's counterexample on b737fca6d: a pull request adds `/* motion: Sidebar footer notices */`
    // to NoticeLine.tsx, and main renames that row of the motion table, which
    // apps/ade/test/motion.test.ts checks the code against. Each passes alone; merged, they fail.
    const notices = {
      number: 1,
      head: otherHead,
      files: ["apps/ade/src/features/connection/view/NoticeLine/NoticeLine.tsx"],
    };
    for (const changed of [
      "docs/specifications/execution/product-surfaces/ade-motion.md",
      "docs/specifications/execution/product-surfaces/ade-design-system.md",
      "scripts/distribution/mark-build-output.mjs",
    ]) {
      assert.deepEqual(
        affectedPullRequests({ changed: [changed], pullRequests: [notices] }).map(
          ({ number, reason }) => [number, reason],
        ),
        [[1, "ade_input"]],
        changed,
      );
      assert.equal(adeVerificationRequired({ eventName: "push", paths: [changed] }), true, changed);
    }
    for (const changed of [
      "docs/specifications/execution/terminal-hooks.md",
      "scripts/distribution/check-built-cli.mjs",
    ])
      assert.deepEqual(
        affectedPullRequests({ changed: [changed], pullRequests: [notices] }),
        [],
        changed,
      );
  });
});

describe("holding on a push", () => {
  const before = "e".repeat(40);
  const after = "f".repeat(40);
  const base = {
    before,
    after,
    compare: { status: "ahead", files: [{ filename: "package.json" }] },
    open: [{ number: 7, head: { sha: head1391 } }],
  };

  async function holdWith(overrides) {
    const { api, calls } = fakeApi({
      ...holdRoutes({ ...base, ...overrides }),
      ...overrides.routes,
    });
    const logged = [];
    const outcomes = await hold({
      api,
      repository,
      before,
      after,
      runUrl,
      sleep: async () => {},
      log: (line) => logged.push(line),
    });
    return {
      outcomes,
      calls,
      logged,
      posted: (suffix) =>
        calls.filter(({ method, path }) => method === "POST" && path.endsWith(suffix)),
    };
  }

  it("leaves a running run whose verification has not started to settle the hold itself", async () => {
    const run = prRun({ status: "in_progress" });
    const { outcomes, posted } = await holdWith({
      run,
      jobs: { jobs: [{ name: REQUIRED_CHECK, status: "queued", labels, steps: [] }] },
    });
    assert.equal(outcomes[0].outcome, "pending");
    assert.equal(posted("/check-runs").length, 1);
    assert.equal(posted("/dispatches").length, 0);
    assert.equal(posted("/rerun").length, 0);
  });

  it("leaves a run to settle the hold while its job list shows only an earlier hold", async () => {
    // Every hold of a running run used to start a wait that held a runner until the run ended:
    // the hold's own check run looked like a started verification job.
    const run = prRun({ status: "in_progress" });
    const { outcomes, posted } = await holdWith({
      run,
      jobs: { total_count: heldRunJobs.length, jobs: heldRunJobs },
    });
    assert.equal(outcomes[0].outcome, "pending");
    assert.equal(posted("/dispatches").length, 0);
    const cutOff = await holdWith({
      run,
      jobs: { total_count: heldRunJobs.length + 1, jobs: heldRunJobs },
    });
    assert.equal(cutOff.outcomes[0].outcome, "sweep");
  });

  it("leaves a run whose verification already started to the sweep, holding no runner", async () => {
    // Each of these started a wait that held a runner for up to 70 minutes; 61 waits held about
    // 933 runner minutes in the 12 hours after 2026-12-08T12:00Z.
    const run = prRun({ status: "in_progress" });
    const { outcomes, posted } = await holdWith({
      run,
      jobs: {
        jobs: [
          { name: REQUIRED_CHECK, status: "in_progress", labels, steps: [{ name: SETTLE_STEP }] },
        ],
      },
    });
    assert.equal(outcomes[0].outcome, "sweep");
    assert.equal(posted("/dispatches").length, 0);
    assert.equal(posted("/rerun").length, 0);
    assert.equal(posted("/check-runs")[0].body.output.text, holdText(501));
  });

  it("leaves an ended run to the sweep, whatever else verifies the head, and reads no other run", async () => {
    // Reading the head's other runs here once lost the push's holds to one HTTP 502 (Orin, #2092).
    const { outcomes, posted } = await holdWith({
      run: prRun({ id: 51143073043, conclusion: "cancelled" }),
      routes: {
        [`GET repos/${repository}/actions/workflows/code-quality-base-change.yml/runs`]: () => {
          throw new GitHubCallError("HTTP 502", 502);
        },
      },
    });
    assert.equal(outcomes[0].outcome, "sweep");
    assert.deepEqual(posted("/rerun"), []);
    assert.equal(posted("/check-runs")[0].body.output.text, holdText(51143073043));
  });

  it("leaves a run that ended before its verification job started to the sweep", async () => {
    const { outcomes } = await holdWith({
      run: prRun({ conclusion: "cancelled" }),
      jobs: { jobs: [{ name: REQUIRED_CHECK, status: "queued", labels, steps: [] }] },
    });
    assert.equal(outcomes[0].outcome, "sweep");
  });

  const twoHeads = [
    { number: 7, head: { sha: head1391 } },
    { number: 8, head: { sha: otherHead } },
  ];
  const runList = `GET repos/${repository}/actions/workflows/code-quality.yml/runs`;
  const holdWrite = `POST repos/${repository}/check-runs`;

  /** Routes for `twoHeads`, #7 with run 501 and #8 with run 502; `fail` runs before #7's `call`. */
  function failingFirstHead(call, fail) {
    const routes = {
      [runList]: ({ path }) => {
        const first = path.includes(head1391);
        if (first && call === "run list") fail();
        return {
          workflow_runs: [prRun({ id: first ? 501 : 502, head_sha: first ? head1391 : otherHead })],
        };
      },
      [`GET repos/${repository}/actions/runs/501/jobs`]: () => {
        if (call === "jobs") fail();
        return settledJobs;
      },
      [`GET repos/${repository}/actions/runs/502/jobs`]: settledJobs,
      [holdWrite]: ({ body }) => {
        if (body.head_sha === head1391 && call === "hold") fail();
        return { id: 9001 };
      },
      [`POST repos/${repository}/statuses/${head1391}`]: () => {
        if (call === "status") fail();
        return {};
      },
    };
    return { open: twoHeads, routes };
  }

  it("holds the other heads and names the one whose call keeps failing (Orin, #2092)", async () => {
    for (const call of ["run list", "jobs", "hold", "status"]) {
      const { outcomes, posted, logged } = await holdWith(
        failingFirstHead(call, () => {
          throw new GitHubCallError("HTTP 502", 502);
        }),
      );
      assert.deepEqual(
        outcomes.map(({ number, outcome }) => [number, outcome]),
        [
          [7, "error"],
          [8, "sweep"],
        ],
        call,
      );
      assert.ok(
        posted("/check-runs").some(({ body }) => body.head_sha === otherHead),
        call,
      );
      const named = logged.filter((line) => line.startsWith("::error::"));
      assert.equal(named.length, 1, call);
      assert.match(
        named[0],
        new RegExp(
          `^::error::ci_main_moved_head_unheld: #7: ${head1391} .*HTTP 502.* Run this job again`,
          "u",
        ),
      );
    }
  });

  it("holds a head whose call failed once", async () => {
    for (const call of ["run list", "jobs", "hold", "status"]) {
      let failures = 1;
      const { outcomes, posted } = await holdWith(
        failingFirstHead(call, () => {
          if (failures-- > 0) throw new GitHubCallError("HTTP 502", 502);
        }),
      );
      assert.deepEqual(
        outcomes.map(({ outcome }) => outcome),
        ["sweep", "sweep"],
        call,
      );
      assert.deepEqual(
        new Set(posted("/check-runs").map(({ body }) => body.head_sha)),
        new Set([head1391, otherHead]),
      );
    }
  });

  it("reads the open pull requests again after a transient failure", async () => {
    let failures = 1;
    const { outcomes } = await holdWith({
      routes: {
        [`GET repos/${repository}/pulls?state=open&base=main`]: () => {
          if (failures-- > 0) throw new GitHubCallError("HTTP 502", 502);
          return base.open;
        },
      },
    });
    assert.equal(outcomes[0].outcome, "sweep");
  });

  it("names every head a spent budget leaves unheld, wherever it ends", async () => {
    // A real budget stays spent, so no later head can be held either (ADR-0718).
    let stoppedWhileHolding = 0;
    for (let limit = 1; ; limit += 1) {
      const { api: unlimited, calls } = fakeApi({
        ...holdRoutes({ ...base, open: twoHeads }),
        ...failingFirstHead(null, null).routes,
      });
      let spent = 0;
      const api = async (...call) => {
        if (spent >= limit) throw new BudgetSpentError("github_budget_spent");
        spent += 1;
        return unlimited(...call);
      };
      const logged = [];
      const log = (line) => logged.push(line);
      const stopped = await hold({ api, repository, before, after, runUrl, log }).then(
        () => false,
        (error) => {
          assert.ok(error instanceof BudgetSpentError);
          return true;
        },
      );
      // A head is held once its status is pending too: the hold alone may stop counting (ADR-1000).
      const heldHeads = calls
        .filter(({ method, path }) => method === "POST" && path.includes("/statuses/"))
        .map(({ path }) => path.split("/").at(-1));
      const named = logged.filter((line) => line.startsWith("::error::")).join("\n");
      const listed = logged.some((line) => line.includes("affected by"));
      if (listed)
        for (const sha of [head1391, otherHead])
          assert.equal(named.includes(sha), !heldHeads.includes(sha), `${sha} at ${limit} calls`);
      if (named) stoppedWhileHolding += 1;
      if (!stopped) break;
    }
    assert.ok(stoppedWhileHolding > 5);
  });

  it("sweeps every open head after holding, held or not", async () => {
    const { calls } = await holdWith({
      compare: { status: "ahead", files: [{ filename: "docs/z.md" }] },
      open: [
        { number: 7, head: { sha: head1391 } },
        { number: 8, head: { sha: otherHead } },
      ],
      files: { 7: ["docs/a.md"], 8: ["docs/b.md"] },
    });
    assert.deepEqual(writesOf(calls), []);
    assert.deepEqual(
      calls.filter(({ path }) => path.includes("/commits/")).map(({ path }) => path.split("/")[4]),
      [head1391, otherHead],
    );
  });

  it("holds every affected head before the sweep reruns any, two at once (ADR-0971)", async () => {
    // Until ADR-0971 each of these pushes reran every affected head at once: up to 12 reruns stood
    // before the 20 runners on 2026-12-25.
    const heads = ["1", "2", "3"].map((digit) => digit.repeat(40));
    const routes = {
      [holdWrite]: ({ body }) => {
        opened.set(body.head_sha, { id: 1, ...body, started_at: "2026-12-25T15:00:00Z" });
        return { id: 1 };
      },
      [runList]: ({ path }) => {
        const index = heads.findIndex((sha) => path.includes(sha));
        return { workflow_runs: [prRun({ id: 501 + index, head_sha: heads[index] })] };
      },
    };
    const opened = new Map();
    for (const [index, sha] of heads.entries()) {
      const run = prRun({ id: 501 + index, head_sha: sha });
      const path = `repos/${repository}/actions/runs/${501 + index}`;
      routes[`GET ${path}`] = { ...run, path: ".github/workflows/code-quality.yml" };
      routes[`GET ${path}/jobs`] = settledJobs;
      routes[`POST ${path}/rerun`] = null;
      routes[`GET repos/${repository}/commits/${sha}/check-runs`] = () => ({
        check_runs: opened.has(sha) ? [opened.get(sha)] : [],
      });
    }
    const { outcomes, calls } = await holdWith({
      open: heads.map((sha, index) => ({ number: 7 + index, head: { sha } })),
      routes,
    });
    assert.deepEqual(
      outcomes.map(({ outcome }) => outcome),
      ["sweep", "sweep", "sweep"],
    );
    assert.deepEqual(
      writesOf(calls).map((call) => call.split("/").slice(-2).join("/")),
      [
        ...heads.flatMap((sha) => ["lervo/check-runs", `statuses/${sha}`]),
        "501/rerun",
        "502/rerun",
      ],
    );
  });

  it("holds nothing on a head without a run or with a run that cannot settle", async () => {
    const none = await holdWith({
      routes: {
        [`GET repos/${repository}/actions/workflows/code-quality.yml/runs`]: { workflow_runs: [] },
      },
    });
    assert.equal(none.outcomes[0].outcome, "unheld");
    assert.equal(none.posted("/check-runs").length, 0);
    const old = await holdWith({
      jobs: {
        jobs: [
          { name: REQUIRED_CHECK, status: "completed", labels, steps: [{ name: "Set up Node" }] },
        ],
      },
    });
    assert.equal(old.outcomes[0].outcome, "predates");
    assert.equal(old.posted("/check-runs").length, 0);
  });

  it("neither reruns nor holds a head its pull request left after it was listed (Orin, #1577)", async () => {
    // The list showed #7 at head1391; a push then moved #7 to otherHead before its runs were read.
    // A rerun of head1391's run would join #7's Code quality group and cancel otherHead's run.
    const moved = await holdWith({
      run: prRun({ pull_requests: [{ number: 7, head: { sha: otherHead } }] }),
    });
    assert.equal(moved.outcomes[0].outcome, "superseded");
    assert.deepEqual(writesOf(moved.calls), []);
    const current = await holdWith({
      run: prRun({ pull_requests: [{ number: 7, head: { sha: head1391 } }] }),
    });
    assert.equal(current.outcomes[0].outcome, "sweep");
    assert.equal(current.posted("/check-runs").length, 1);
  });

  it("holds every pull request when the push's changes cannot be read", async () => {
    const { outcomes } = await holdWith({
      routes: {
        [`GET repos/${repository}/compare/${before}...${after}`]: () => {
          throw new GitHubCallError("HTTP 404", 404);
        },
      },
    });
    assert.equal(outcomes[0].reason, "changes_unknown");
  });

  it("holds by what the head changes, not by GitHub's list against the recorded base", async () => {
    // On 2026-12-23 the push 3a8728cb0 held #2029, whose list named 83 files. Its branch had merged
    // main, so 41 of them were main's own changes; the compare with main lists the other 42.
    const main = "docs/changed-on-main.md";
    const { outcomes, calls } = await holdWith({
      compare: { status: "ahead", files: [{ filename: main }] },
      files: { 7: ["docs/a.md"] },
      routes: {
        [`GET repos/${repository}/pulls/7/files`]: [{ filename: "docs/a.md" }, { filename: main }],
      },
    });
    assert.deepEqual(outcomes, []);
    assert.deepEqual(writesOf(calls), []);
  });

  it("holds a head that renamed a file away from a path the push changed", async () => {
    const { outcomes } = await holdWith({
      compare: { status: "ahead", files: [{ filename: "docs/old.md" }] },
      routes: {
        [`GET repos/${repository}/compare/${after}...${head1391}`]: {
          status: "diverged",
          files: [{ filename: "docs/new.md", previous_filename: "docs/old.md" }],
        },
      },
    });
    assert.equal(outcomes[0].reason, "same_path");
  });

  it("holds a pull request whose comparison lists no files, and logs why", async () => {
    const { outcomes, logged } = await holdWith({
      compare: { status: "ahead", files: [{ filename: "docs/z.md" }] },
      routes: {
        [`GET repos/${repository}/compare/${after}...${head1391}`]: { status: "diverged" },
      },
    });
    assert.equal(outcomes[0].reason, "files_unknown");
    assert.equal(
      logged.some((line) => line.includes("compare_files_missing")),
      true,
    );
  });

  it("holds every pull request when the push is no forward move of main", async () => {
    const { outcomes, logged } = await holdWith({ compare: { status: "diverged", files: [] } });
    assert.equal(outcomes[0].reason, "changes_unknown");
    assert.equal(
      logged.some((line) => line.includes("push_not_ahead: diverged")),
      true,
    );
  });

  describe("a comparison GitHub cut off at its file limit", () => {
    const mergeBase = "e".repeat(40);
    const small = { status: "ahead", files: [{ filename: "docs/z.md" }] };
    // One file more than a comparison lists, so the last one shows only in the trees.
    const large = Array.from({ length: COMPARE_FILE_LIMIT + 1 }, (_, index) => `docs/${index}.md`);
    const unlisted = large.at(-1);
    const cutOff = (status) => ({
      status,
      merge_base_commit: { sha: mergeBase },
      files: large.slice(0, COMPARE_FILE_LIMIT).map((filename) => ({ filename })),
    });
    const treeRoutes = (head, truncated = false) => ({
      [`GET repos/${repository}/git/trees/${mergeBase}?recursive=1`]: gitTree(["docs/z.md"]),
      [`GET repos/${repository}/git/trees/${head}?recursive=1`]: {
        ...gitTree(["docs/z.md", ...large]),
        truncated,
      },
    });
    const largeHead = (truncated) => ({
      [`GET repos/${repository}/compare/${after}...${head1391}`]: cutOff("diverged"),
      ...treeRoutes(head1391, truncated),
    });

    it("leaves a large pull request alone when the push reaches none of its files", async () => {
      const { outcomes, calls } = await holdWith({ compare: small, routes: largeHead() });
      assert.deepEqual(outcomes, []);
      assert.deepEqual(writesOf(calls), []);
    });

    it("holds a large pull request for a shared path the comparison left out", async () => {
      const { outcomes } = await holdWith({
        compare: { status: "ahead", files: [{ filename: unlisted }] },
        routes: largeHead(),
      });
      assert.equal(outcomes[0].reason, "same_path");
    });

    it("holds a large pull request whose tree GitHub cut off too, and logs why", async () => {
      const { outcomes, logged } = await holdWith({ compare: small, routes: largeHead(true) });
      assert.equal(outcomes[0].reason, "files_unknown");
      assert.equal(
        logged.some((line) => line.includes(`git_tree_incomplete: ${head1391}`)),
        true,
      );
    });

    it("selects by path after a large push, as a landing of several pull requests is", async () => {
      const push = (files) =>
        holdWith({ compare: cutOff("ahead"), files: { 7: files }, routes: treeRoutes(after) });
      assert.deepEqual((await push(["docs/other.md"])).outcomes, []);
      assert.equal((await push([unlisted])).outcomes[0].reason, "same_path");
    });

    it("holds every pull request after a large push whose tree GitHub cut off", async () => {
      const { outcomes } = await holdWith({
        compare: cutOff("ahead"),
        files: { 7: ["docs/other.md"] },
        routes: treeRoutes(after, true),
      });
      assert.equal(outcomes[0].reason, "changes_unknown");
    });
  });

  it("holds a pull request whose files cannot be read, and stops at the release reserve", async () => {
    const shared = { status: "ahead", files: [{ filename: "docs/z.md" }] };
    const unreadable = await holdWith({
      compare: shared,
      routes: {
        [`GET repos/${repository}/compare/${after}...${head1391}`]: () => {
          throw new GitHubCallError("HTTP 500", 500);
        },
      },
    });
    assert.equal(unreadable.outcomes[0].reason, "files_unknown");
    await assert.rejects(
      holdWith({
        compare: shared,
        routes: {
          [`GET repos/${repository}/compare/${after}...${head1391}`]: () => {
            throw new BudgetSpentError("spent");
          },
        },
      }),
      BudgetSpentError,
    );
  });

  it("refuses an invalid main commit", async () => {
    await assert.rejects(
      hold({ api: fakeApi({}).api, repository, before, after: "main", runUrl, log: quiet }),
      /ci_main_moved_after_invalid/u,
    );
  });
});

describe("a base change no event reported (pli_57ba1bc5)", () => {
  // #1753 merged as fde09179b at 2026-12-17T21:42:53Z, and GitHub moved #1765 from
  // `juno/work-ledger-upgrade-fold` to `main` at 21:42:55Z, its head ec7bea56c. No
  // code-quality-base-change.yml run started. Run 50160102641 had tested that head on the old base
  // at 21:19:02Z.
  const head1765 = "ec7bea56c59d9f825e075ac771117c61befcf6fb";
  const main1753 = "fde09179b5a70ab580eea7f34c59fcbf7b22d1d9";
  const changedAt = "2026-12-17T21:42:55Z";
  // GitHub records the move as an AutomaticBaseChangeSucceededEvent, not a BaseRefChangedEvent:
  // each of the 9 base changes among the newest 100 pull requests on 2026-12-18 was one. A comment
  // came after it.
  const pr1765 = {
    number: 1765,
    headRefOid: head1765,
    baseRefOid: main1753,
    timeline: [
      { __typename: "PullRequestCommit", commit: { oid: head1765 } },
      {
        __typename: "AutomaticBaseChangeSucceededEvent",
        createdAt: changedAt,
        oldBase: "juno/work-ledger-upgrade-fold",
        newBase: "main",
      },
      { __typename: "IssueComment", createdAt: "2026-12-17T22:05:00Z" },
    ],
  };
  // A pull request stacked on #1765, into its branch; its own base changed, but not to `main`.
  const stackedOn1765 = {
    number: 1766,
    baseRefName: "juno/work-ledger-upgrade-fold-next",
    headRefOid: otherHead,
    baseRefOid: main1753,
    timeline: [
      {
        __typename: "BaseRefChangedEvent",
        createdAt: "2026-12-17T21:30:00Z",
        previousRefName: "main",
        currentRefName: "juno/work-ledger-upgrade-fold-next",
      },
    ],
  };
  const run1765 = prRun({ id: 50160102641, created_at: "2026-12-17T21:19:02Z" });
  const before = "e".repeat(40);
  const after = "f".repeat(40);

  describe("whether something verified the head since its base changed", () => {
    const run = (overrides) => ({
      head_sha: head1765,
      event: "pull_request",
      conclusion: "success",
      created_at: "2026-12-17T22:00:00Z",
      ...overrides,
    });
    const verified = (evidence) =>
      verifiedSinceBaseChange({ headSha: head1765, changedAt, ...evidence });

    it("counts a run or a hold that started at or after the change", () => {
      assert.equal(verified({ runs: [run()] }), true);
      assert.equal(verified({ runs: [run({ created_at: changedAt })] }), true);
      // A rerun keeps its creation time; it starts again, and its plan reads the base it has now.
      assert.equal(
        verified({
          runs: [
            run({ created_at: "2026-12-17T21:19:02Z", run_started_at: "2026-12-18T00:20:20Z" }),
          ],
        }),
        true,
      );
      assert.equal(verified({ holds: [{ started_at: "2026-12-17T23:00:00Z" }] }), true);
    });

    it("counts nothing from before the change, another head, a push, or a skipped edit run", () => {
      assert.equal(verified({ runs: [run({ created_at: "2026-12-17T21:19:02Z" })] }), false);
      assert.equal(verified({ runs: [run({ head_sha: otherHead })] }), false);
      assert.equal(verified({ runs: [run({ event: "push" })] }), false);
      // An edit of the title alone ends code-quality-base-change.yml as skipped.
      assert.equal(verified({ runs: [run({ conclusion: "skipped" })] }), false);
      assert.equal(verified({ holds: [{ started_at: "2026-12-17T21:00:00Z" }] }), false);
      assert.equal(verified({ runs: [], holds: [] }), false);
    });

    it("verifies nothing when the change's time is unknown", () => {
      assert.equal(
        verifiedSinceBaseChange({ headSha: head1765, changedAt: undefined, runs: [run()] }),
        false,
      );
      assert.equal(
        verifiedSinceBaseChange({ headSha: head1765, changedAt: "soon", runs: [run()] }),
        false,
      );
    });
  });

  describe("reading the base changes", () => {
    it("reads the newest base change of each open pull request into main, on every page", async () => {
      // Moved by hand twice: from `main` to a parent branch, then back to `main`.
      const movedTwice = {
        number: 1501,
        headRefOid: head1391,
        baseRefOid: main1753,
        timeline: [
          {
            __typename: "BaseRefChangedEvent",
            createdAt: "2026-12-07T10:00:00Z",
            previousRefName: "main",
            currentRefName: "lervo/parent",
          },
          {
            __typename: "BaseRefChangedEvent",
            createdAt: "2026-12-08T04:13:47Z",
            previousRefName: "lervo/parent",
            currentRefName: "main",
          },
        ],
      };
      const closed = { ...movedTwice, number: 1400, state: "CLOSED" };
      const unchanged = Array.from({ length: 150 }, (_, index) => ({
        number: 2000 + index,
        headRefOid: head1391,
        baseRefOid: main1753,
        timeline: [{ __typename: "IssueComment", createdAt: "2026-12-10T00:00:00Z" }],
      }));
      const { api, calls } = fakeApi({
        "POST graphql": pullRequestTimelines([
          movedTwice,
          closed,
          stackedOn1765,
          ...unchanged,
          pr1765,
        ]),
      });
      assert.deepEqual(await baseChanges(api, repository), [
        {
          number: 1501,
          head: head1391,
          base: main1753,
          changedAt: "2026-12-08T04:13:47Z",
          from: "lervo/parent",
        },
        {
          number: 1765,
          head: head1765,
          base: main1753,
          changedAt,
          from: "juno/work-ledger-upgrade-fold",
        },
      ]);
      assert.deepEqual(
        calls.map(({ body }) => body.variables),
        [
          { owner: "kimjh96", name: "lervo", base: "main", after: null },
          { owner: "kimjh96", name: "lervo", base: "main", after: "cursor:100" },
        ],
      );
    });

    it("fails on an answer with errors, without its list, or past the page limit", async () => {
      await assert.rejects(
        baseChanges(
          fakeApi({ "POST graphql": { errors: [{ message: "timeout" }] } }).api,
          repository,
        ),
        /^Error: ci_main_moved_base_changes_unread: timeout$/u,
      );
      await assert.rejects(
        baseChanges(fakeApi({ "POST graphql": { data: { repository: null } } }).api, repository),
        /ci_main_moved_base_changes_unread: no pull request list/u,
      );
      const endless = fakeApi({
        "POST graphql": baseChangePage([], { hasNextPage: true, endCursor: "next" }),
      });
      await assert.rejects(
        baseChanges(endless.api, repository),
        /ci_main_moved_base_changes_unread: more than 1000 open pull requests/u,
      );
      assert.equal(endless.calls.length, 10);
    });
  });

  describe("holding on a push to main", () => {
    // A later push to `main` changed only a document #1765 does not touch.
    async function holdAfterChange(overrides = {}) {
      const { routes, ...rest } = overrides;
      const lines = [];
      const { api, calls } = fakeApi({
        ...holdRoutes({
          before,
          after,
          compare: { status: "ahead", files: [{ filename: "README.md" }] },
          open: [{ number: 1765, head: { sha: head1765 } }],
          files: { 1765: ["packages/core/src/work-ledger.ts"] },
          run: run1765,
          pullRequests: [pr1765, stackedOn1765],
          ...rest,
        }),
        ...routes,
      });
      const outcomes = await hold({
        api,
        repository,
        before,
        after,
        runUrl,
        log: (line) => lines.push(line),
      });
      const holds = calls.filter(
        ({ method, path }) => method === "POST" && path.endsWith("/check-runs"),
      );
      return { outcomes, calls, holds, lines };
    }

    it("holds #1765's head, naming its run, on the main its base moved to", async () => {
      const { outcomes, calls, holds } = await holdAfterChange();
      assert.deepEqual(outcomes, [{ number: 1765, reason: "base_change", outcome: "sweep" }]);
      assert.equal(holds.length, 1);
      assert.equal(holds[0].body.head_sha, head1765);
      assert.equal(holds[0].body.external_id, main1753);
      assert.equal(holds[0].body.output.text, holdText(50160102641));
      assert.equal(
        holds[0].body.output.summary,
        "GitHub changed this pull request's base from `juno/work-ledger-upgrade-fold` to `main` at 2026-12-17T21:42:55Z, and no Code quality run started on the new base.\n\nCode quality verifies this head again on `main` at fde09179b5a70ab580eea7f34c59fcbf7b22d1d9 (ADR-0828).",
      );
      assert.deepEqual(writesOf(calls), [
        `POST repos/${repository}/check-runs`,
        `POST repos/${repository}/statuses/${head1765}`,
      ]);
    });

    it("holds a head whose only run since the change is a skipped edit run", async () => {
      const { outcomes } = await holdAfterChange({
        baseChangeRuns: [
          {
            head_sha: head1765,
            event: "pull_request",
            status: "completed",
            conclusion: "skipped",
            created_at: "2026-12-17T22:10:00Z",
          },
        ],
      });
      assert.deepEqual(outcomes, [{ number: 1765, reason: "base_change", outcome: "sweep" }]);
    });

    it("holds nothing a run or a hold already verified since the change", async () => {
      const covered = [
        // A push after the change started a Code quality run on the new base.
        { run: prRun({ id: 50160102641, created_at: "2026-12-17T22:00:00Z" }) },
        // The edit event came, and code-quality-base-change.yml verified the head.
        {
          baseChangeRuns: [
            {
              head_sha: head1765,
              event: "pull_request",
              conclusion: "success",
              created_at: "2026-12-17T21:43:10Z",
            },
          ],
        },
        // An earlier sweep held it already.
        {
          routes: {
            [`GET repos/${repository}/commits/${head1765}/check-runs`]: {
              check_runs: [
                {
                  id: 9002,
                  name: REQUIRED_CHECK,
                  status: "completed",
                  conclusion: "success",
                  started_at: "2026-12-17T21:50:00Z",
                  external_id: main1753,
                  output: { title: MAIN_MOVED_HOLD_TITLE },
                },
              ],
            },
          },
        },
      ];
      for (const overrides of covered) {
        const { outcomes, holds } = await holdAfterChange(overrides);
        assert.deepEqual(outcomes, [], JSON.stringify(overrides));
        assert.equal(holds.length, 0, JSON.stringify(overrides));
      }
    });

    it("holds nothing on a base that is not a commit", async () => {
      const { outcomes, holds } = await holdAfterChange({
        pullRequests: [{ ...pr1765, baseRefOid: null }],
      });
      assert.deepEqual(outcomes, []);
      assert.equal(holds.length, 0);
    });

    it("holds a pull request this push already held only once", async () => {
      const { outcomes, holds } = await holdAfterChange({
        compare: { status: "ahead", files: [{ filename: "packages/core/src/work-ledger.ts" }] },
      });
      assert.deepEqual(outcomes, [{ number: 1765, reason: "same_path", outcome: "sweep" }]);
      assert.equal(holds.length, 1);
    });

    it("reports base changes it could not read, and keeps the push's own holds", async () => {
      const { outcomes, lines } = await holdAfterChange({
        compare: { status: "ahead", files: [{ filename: "packages/core/src/work-ledger.ts" }] },
        routes: { "POST graphql": { errors: [{ message: "timeout" }] } },
      });
      assert.deepEqual(outcomes, [
        { number: 1765, reason: "same_path", outcome: "sweep" },
        { number: "every", reason: "base_change", outcome: "error" },
      ]);
      assert.ok(
        lines.some((line) => line.startsWith("::warning::ci_main_moved_base_changes_unheld: ")),
      );
    });

    it("reports a head it could not check and holds the others", async () => {
      const pr1428 = {
        ...pr1765,
        number: 1428,
        headRefOid: otherHead,
        timeline: [
          {
            __typename: "AutomaticBaseChangeSucceededEvent",
            createdAt: changedAt,
            oldBase: "lervo/parent",
          },
        ],
      };
      const { outcomes } = await holdAfterChange({
        open: [
          { number: 1765, head: { sha: head1765 } },
          { number: 1428, head: { sha: otherHead } },
        ],
        files: { 1765: ["a.ts"], 1428: ["b.ts"] },
        pullRequests: [pr1765, pr1428],
        routes: {
          [`GET repos/${repository}/actions/workflows/code-quality-base-change.yml/runs`]: ({
            path,
          }) => {
            if (path.includes(head1765))
              throw new GitHubCallError("github_call_failed: HTTP 502", 502);
            return { workflow_runs: [] };
          },
        },
      });
      assert.deepEqual(outcomes, [
        { number: 1765, reason: "base_change", outcome: "error" },
        { number: 1428, reason: "base_change", outcome: "sweep" },
      ]);
    });
  });
});

describe("settling in the verification job", () => {
  const mainSha = "c".repeat(40);
  const testedBase = "d".repeat(40);
  const holdRun = {
    id: 31,
    name: REQUIRED_CHECK,
    status: "in_progress",
    external_id: mainSha,
    output: { title: MAIN_MOVED_HOLD_TITLE },
  };

  async function settleWith(routes, overrides = {}) {
    const { api, calls } = fakeApi({
      [`GET repos/${repository}/commits/${head1391}/check-runs`]: { check_runs: [holdRun] },
      [`PATCH repos/${repository}/check-runs/31`]: {},
      [`POST repos/${repository}/check-runs`]: { id: 33 },
      [`POST repos/${repository}/statuses/`]: {},
      [`POST repos/${repository}/actions/workflows/code-quality-main-moved.yml/dispatches`]: null,
      ...routes,
    });
    const logs = [];
    const action = await settle({
      api,
      repository,
      headSha: head1391,
      testedBase,
      verification: "success",
      superseded: "",
      runId: 77,
      runUrl,
      sleep: async () => {},
      log: (line) => logs.push(line),
      ...overrides,
    });
    return { action, calls, logs };
  }

  it("settles a hold the tested base contains", async () => {
    for (const status of ["ahead", "identical"]) {
      const { action, calls } = await settleWith({
        [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: { status },
      });
      assert.equal(action, "settle", status);
      assert.equal(calls.find(({ method }) => method === "PATCH").body.conclusion, "success");
      // The verdict makes room, so the next held head starts now, not at the next schedule.
      assert.match(calls.at(-1).path, /code-quality-main-moved\.yml\/dispatches$/u);
    }
  });

  describe("beside a base change's hold its own job settled (ADR-1000)", () => {
    const settledHold = {
      ...holdRun,
      status: "completed",
      conclusion: "success",
      output: { title: BASE_CHANGE_HOLD_TITLE },
    };
    const routes = {
      [`GET repos/${repository}/commits/${head1391}/check-runs`]: { check_runs: [settledHold] },
    };
    const isStatus = ({ path }) => path.includes("/statuses/");

    it("writes a verdict to the status, and nothing for a run that gave none", async () => {
      for (const [overrides, written] of [
        [{}, ["success"]],
        [{ superseded: "78" }, []],
        [{ verification: "cancelled" }, []],
      ]) {
        const { action, calls } = await settleWith(routes, overrides);
        assert.equal(action, "none");
        assert.deepEqual(
          calls.filter(isStatus).map(({ body }) => body.state),
          written,
        );
      }
    });

    it("asks for a sweep when GitHub refuses the status", async () => {
      const { calls } = await settleWith({
        ...routes,
        [`POST repos/${repository}/statuses/`]: () => {
          throw new GitHubCallError("HTTP 403", 403);
        },
      });
      assert.match(calls.at(-1).path, /code-quality-main-moved\.yml\/dispatches$/u);
    });
  });

  it("keeps a verdict it settled when asking for the next head's sweep fails", async () => {
    const { action, logs } = await settleWith({
      [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: { status: "ahead" },
      [`POST repos/${repository}/actions/workflows/code-quality-main-moved.yml/dispatches`]: () => {
        throw new GitHubCallError("HTTP 502", 502);
      },
    });
    assert.equal(action, "settle");
    assert.ok(
      logs.some((line) => line.startsWith("::warning::ci_main_moved_sweep_undispatched: ")),
    );
  });

  it("asks for this run again when the tested base predates the hold", async () => {
    const { action, calls } = await settleWith({
      [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: { status: "behind" },
    });
    assert.equal(action, "rerun");
    assert.equal(
      calls.some(({ method }) => method === "PATCH"),
      false,
    );
    // The hold opens again before the sweep is asked for, newer than this job's own check run,
    // and names this run, so the sweep reruns it once it ends.
    const [reopened, dispatched] = calls.filter(({ method }) => method === "POST");
    assert.equal(reopened.path, `repos/${repository}/check-runs`);
    assert.deepEqual(
      [
        reopened.body.status,
        reopened.body.external_id,
        reopened.body.output.title,
        reopened.body.output.text,
      ],
      ["in_progress", mainSha, MAIN_MOVED_HOLD_TITLE, holdText(77)],
    );
    assert.deepEqual(dispatched.body, { ref: "main" });
  });

  it("keeps the merge refused when its job was queued after a hold its base lacks", async () => {
    // Live run 48052782213: plan done 11:45:12Z, verification job not yet listed at 11:52:04Z, so
    // a hold opened then is older than the job's own check run (Orin, pli_0b5e34dd). GitHub admits
    // a merge on the newest check run of the name (ADR-0783).
    const checkRuns = [holdRun, { id: 32, name: REQUIRED_CHECK, status: "in_progress" }];
    await settleWith({
      [`GET repos/${repository}/commits/${head1391}/check-runs`]: { check_runs: checkRuns },
      [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: { status: "behind" },
      [`POST repos/${repository}/check-runs`]: ({ body }) => {
        checkRuns.push({ id: 33, name: body.name, status: body.status });
        return { id: 33 };
      },
    });
    Object.assign(checkRuns[1], { status: "completed", conclusion: "success" }); // the job ends
    assert.deepEqual(checkRuns.at(-1), { id: 33, name: REQUIRED_CHECK, status: "in_progress" });
  });

  // Orin R1 and R2 (pli_8fa8c151): one HTTP 502 on either call left the job's own passing check
  // run the newest of the name, which admits the merge.
  it("keeps the merge refused when opening the hold again fails", async () => {
    for (const failures of [1, 3]) {
      const checkRuns = [holdRun, { id: 32, name: REQUIRED_CHECK, status: "in_progress" }];
      let posts = 0;
      const { action, logs } = await settleWith({
        [`GET repos/${repository}/commits/${head1391}/check-runs`]: { check_runs: checkRuns },
        [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: { status: "behind" },
        [`POST repos/${repository}/check-runs`]: ({ body }) => {
          posts += 1;
          if (posts <= failures) throw new GitHubCallError("HTTP 502", 502);
          checkRuns.push({ id: 33, name: body.name, status: body.status });
          return { id: 33 };
        },
      });
      if (failures === 1) {
        // A retry opens it, newer than the job's own check run.
        assert.equal(action, "rerun");
        assert.equal(checkRuns.at(-1).id, 33);
      } else {
        // Every try failed: the step fails, so the job's own check run fails too.
        assert.equal(action, "failed");
        assert.equal(posts, 3);
        assert.equal(checkRuns.at(-1).id, 32);
        assert.match(
          logs.at(-1),
          /^::error::ci_main_moved_holds_unsettled: .* Run the failed jobs of this run again/u,
        );
      }
    }
  });

  it("keeps the merge refused when reading the holds fails", async () => {
    for (const failures of [1, 3]) {
      let reads = 0;
      const { action, calls } = await settleWith({
        [`GET repos/${repository}/commits/${head1391}/check-runs`]: () => {
          reads += 1;
          if (reads <= failures) throw new GitHubCallError("HTTP 502", 502);
          return { check_runs: [holdRun] };
        },
        [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: { status: "behind" },
        [`POST repos/${repository}/check-runs`]: { id: 33 },
      });
      assert.equal(action, failures === 1 ? "rerun" : "failed");
      assert.equal(
        calls.some(({ method }) => method === "POST"),
        failures === 1,
      );
    }
  });

  // Orin F2 and F3 (pli_8fa8c151): ADR-0786 decision 4 tries again on the network or HTTP 5xx,
  // waiting 2 s and then 4 s.
  it("tries a network failure or any HTTP 5xx again, after 2 s and then 4 s", async () => {
    for (const status of [0, 500, 502]) {
      let reads = 0;
      const { action } = await settleWith({
        [`GET repos/${repository}/commits/${head1391}/check-runs`]: () => {
          reads += 1;
          if (reads === 1) throw new GitHubCallError(`status ${status}`, status);
          return { check_runs: [holdRun] };
        },
        [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: { status: "behind" },
      });
      assert.equal(action, "rerun", `status ${status}`);
    }
    const waits = [];
    const { action } = await settleWith(
      {
        [`GET repos/${repository}/commits/${head1391}/check-runs`]: () => {
          throw new GitHubCallError("HTTP 503", 503);
        },
      },
      { sleep: async (ms) => waits.push(ms) },
    );
    assert.equal(action, "failed");
    assert.deepEqual(waits, [2_000, 4_000]);
  });

  // Orin F4 (pli_8fa8c151): a reopened hold that nothing reruns would stay open. Since ADR-0802 the
  // hold itself names this run, so the scheduled sweep reruns it when no dispatch arrived; a failed
  // dispatch only delays the rerun, and the open hold keeps the merge refused meanwhile.
  it("only warns when asking for a sweep keeps failing, since the hold names the run", async () => {
    for (const failures of [1, 3]) {
      let dispatches = 0;
      const { action, calls, logs } = await settleWith({
        [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: { status: "behind" },
        [`POST repos/${repository}/actions/workflows/code-quality-main-moved.yml/dispatches`]:
          () => {
            dispatches += 1;
            if (dispatches <= failures) throw new GitHubCallError("HTTP 502", 502);
            return null;
          },
      });
      assert.equal(action, "rerun");
      assert.equal(dispatches, failures === 1 ? 2 : 3);
      const reopened = calls.find(({ path }) => path.endsWith("/check-runs"));
      assert.equal(reopened.body.output.text, holdText(77));
      assert.equal(
        logs.some((line) => line.startsWith("::warning::ci_main_moved_sweep_undispatched: ")),
        failures === 3,
      );
    }
  });

  it("fails the step and never throws when it cannot read or write", async () => {
    const unreadable = await settleWith({
      [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: () => {
        throw new GitHubCallError("HTTP 502", 502);
      },
    });
    assert.equal(unreadable.action, "unknown");
    assert.equal(
      unreadable.calls.some(({ method }) => method === "PATCH"),
      false,
    );
    // An unreadable base opens the hold again too, and asks for no rerun that could loop: the hold
    // names no run, so the sweep leaves it open as well.
    const unreadablePosts = unreadable.calls.filter(({ method }) => method === "POST");
    assert.deepEqual(
      unreadablePosts.map(({ path }) => path),
      [`repos/${repository}/check-runs`],
    );
    assert.equal(unreadablePosts[0].body.output.text, HOLD_STAYS_TEXT);
    const refused = await settleWith({
      [`GET repos/${repository}/commits/${head1391}/check-runs`]: () => {
        throw new GitHubCallError("HTTP 403", 403);
      },
    });
    assert.equal(refused.action, "failed");
    // A refusal is not tried again.
    assert.equal(refused.calls.length, 1);
    assert.match(
      refused.logs.at(-1),
      /^::error::ci_main_moved_holds_unsettled: .* Run the failed jobs of this run again/u,
    );
    const invalid = await settleWith({}, { headSha: "" });
    assert.equal(invalid.action, "failed");
  });

  // #1553 31dcc616b on 899f78f65: run 48105603891 attempt 3 failed its plan with
  // ci_current_merge_conflict, and the hold reopened as "Whether `main` at  contains" and stayed open.
  it("fails the holds of a run whose plan chose no base", async () => {
    const { action, calls, logs } = await settleWith(
      {},
      { testedBase: "", verification: "failure" },
    );
    assert.equal(action, "untested");
    assert.deepEqual(
      calls.map(({ method, path }) => `${method} ${path.split("?")[0]}`),
      [
        `GET repos/${repository}/commits/${head1391}/check-runs`,
        `PATCH repos/${repository}/check-runs/31`,
        `POST repos/${repository}/statuses/${head1391}`,
        // The verdict makes room for the next held head (ADR-0971).
        `POST repos/${repository}/actions/workflows/code-quality-main-moved.yml/dispatches`,
      ],
    );
    assert.equal(calls.at(-2).body.state, "failure");
    const { body } = calls.at(-3);
    assert.equal(body.conclusion, "failure");
    assert.equal(body.details_url, runUrl);
    assert.match(body.output.summary, new RegExp(`for \`main\` at ${mainSha} fails`, "u"));
    assert.match(body.output.summary, /does not merge cleanly into `main`/u);
    assert.ok(logs.some((line) => /^Failed 1 of 1 holds/u.test(line)));
    // A passing one reopens the hold and names that it tested no main, not an empty base.
    const passed = await settleWith({}, { testedBase: "" });
    assert.equal(passed.action, "unknown");
    const summary = passed.calls.find(({ method }) => method === "POST").body.output.summary;
    assert.match(summary, /^This run \(success\) tested this head on no `main`/u);
    assert.doesNotMatch(summary, /at {2}/u);
  });

  it("keeps the holds of a run cancelled before its verdict open, and names this run", async () => {
    for (const testedBase of ["d".repeat(40), ""]) {
      const { action, calls, logs } = await settleWith(
        { [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: { status: "ahead" } },
        { testedBase, verification: "cancelled" },
      );
      assert.equal(action, "cancelled", testedBase);
      // Nothing fails, and no sweep is asked for: whoever cancelled may want the runners free.
      assert.deepEqual(
        calls
          .filter(({ method }) => method !== "GET")
          .map(({ method, path }) => `${method} ${path}`),
        [`POST repos/${repository}/check-runs`],
      );
      const { body } = calls.at(-1);
      assert.deepEqual(
        [body.status, body.external_id, body.details_url, body.output.text],
        ["in_progress", mainSha, runUrl, holdText(77, { cancelled: true })],
      );
      assert.match(body.output.summary, /cancelled before it gave a verdict/u);
      assert.match(body.output.summary, /the sweep runs this run again/u);
      assert.match(logs.at(-1), /the sweep reruns this run$/u);
    }
    // Cancelled again after such a hold: it stays open and names no run.
    const reopened = {
      ...holdRun,
      output: { title: MAIN_MOVED_HOLD_TITLE, text: holdText(77, { cancelled: true }) },
    };
    const { action, calls } = await settleWith(
      {
        [`GET repos/${repository}/commits/${head1391}/check-runs`]: { check_runs: [reopened] },
        [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: { status: "ahead" },
      },
      { verification: "cancelled" },
    );
    assert.equal(action, "cancelled");
    const { body } = calls.at(-1);
    assert.equal(body.output.text, holdText(null, { cancelled: true }));
    assert.match(body.output.summary, /nothing reruns this hold on its own/u);
  });

  it("settles nothing for a run that gave way to a base change", async () => {
    const { action, calls } = await settleWith(
      { [`GET repos/${repository}/compare/${mainSha}...${testedBase}`]: { status: "ahead" } },
      { superseded: "base_change" },
    );
    assert.equal(action, "superseded");
    assert.equal(
      calls.some(({ method }) => method !== "GET"),
      false,
    );
  });
});

describe("sweeping the open heads", () => {
  const openHold = {
    id: 1,
    name: REQUIRED_CHECK,
    status: "in_progress",
    started_at: "2026-12-08T21:12:26Z",
    output: { title: MAIN_MOVED_HOLD_TITLE, text: holdText(501) },
  };
  const endedRun = (overrides = {}) =>
    prRun({ run_started_at: "2026-12-08T21:00:00Z", ...overrides });

  function sweepWith({ runs = [endedRun()], holds = [openHold], routes = {}, open } = {}) {
    let index = 0;
    const listed = open ?? [{ number: 7, head: { sha: head1391 } }];
    const { api, calls } = fakeApi({
      [`GET repos/${repository}/pulls?state=open&base=main`]: listed,
      [`GET repos/${repository}/actions/runs/501/jobs`]: settledJobs,
      [`GET repos/${repository}/actions/runs/501`]: () => runs[Math.min(index++, runs.length - 1)],
      [`GET repos/${repository}/commits/${head1391}/check-runs`]: { check_runs: holds },
      [`POST repos/${repository}/actions/runs/501/rerun`]: null,
      [`GET repos/${repository}/actions/workflows/code-quality.yml/runs`]: { workflow_runs: [] },
      [`GET repos/${repository}/actions/workflows/code-quality-base-change.yml/runs`]: {
        workflow_runs: [],
      },
      [`POST repos/${repository}/statuses/`]: {},
      // Opening a hold left each head's status pending (ADR-1000).
      "POST graphql": pullRequestTimelines(
        listed.map(({ number, head }) => ({
          number,
          headRefOid: head.sha,
          statuses: { [REQUIRED_CHECK]: "PENDING" },
        })),
      ),
      ...routes,
    });
    const sleeps = [];
    const logs = [];
    return {
      calls,
      sleeps,
      logs,
      run: () =>
        sweep({
          api,
          repository,
          sleep: async (ms) => sleeps.push(ms),
          log: (line) => logs.push(line),
        }),
    };
  }
  const posts = (calls) =>
    calls.filter(({ method, path }) => method !== "GET" && path !== "graphql");

  it("reruns the run a hold names once it ended with that hold open", async () => {
    const swept = sweepWith();
    assert.deepEqual(await swept.run(), [{ number: 7, outcome: "rerun" }]);
    assert.deepEqual(
      posts(swept.calls).map(({ path }) => path),
      [`repos/${repository}/actions/runs/501/rerun`],
    );
    assert.deepEqual(swept.sleeps, []);
  });

  it("leaves a settled head and a running run alone, waiting for no run", async () => {
    const settled = sweepWith({ holds: [{ ...openHold, status: "completed" }] });
    assert.deepEqual(await settled.run(), [{ number: 7, outcome: "settled" }]);
    // No open hold: the run is not even read.
    assert.equal(
      settled.calls.some(({ path }) => path.includes("/actions/runs/")),
      false,
    );
    const running = sweepWith({
      runs: [endedRun({ status: "in_progress" })],
      routes: {
        [`GET repos/${repository}/actions/runs/501/jobs`]: {
          jobs: [{ name: REQUIRED_CHECK, status: "queued", labels, steps: [] }],
        },
      },
    });
    assert.deepEqual(await running.run(), [{ number: 7, outcome: "running" }]);
    assert.deepEqual(posts(running.calls), []);
    assert.deepEqual(running.sleeps, []);
  });

  it("writes the status a settled head still owes, and reports a refused one (ADR-1000)", async () => {
    const holds = [{ ...openHold, status: "completed", conclusion: "success" }];
    const owed = sweepWith({ holds });
    assert.deepEqual(await owed.run(), [{ number: 7, outcome: "settled" }]);
    assert.deepEqual(
      posts(owed.calls).map(({ path, body }) => [path, body.state]),
      [[`repos/${repository}/statuses/${head1391}`, "success"]],
    );
    const refused = sweepWith({
      holds,
      routes: {
        [`POST repos/${repository}/statuses/`]: () => {
          throw new GitHubCallError("HTTP 403", 403);
        },
      },
    });
    assert.deepEqual(await refused.run(), [{ number: 7, outcome: "error" }]);
  });

  it("looks again for a bounded time at a run in its last job, then leaves it", async () => {
    const finishing = endedRun({ status: "in_progress" });
    const ends = sweepWith({ runs: [finishing, finishing, endedRun()] });
    assert.deepEqual(await ends.run(), [{ number: 7, outcome: "rerun" }]);
    assert.deepEqual(ends.sleeps, [20_000, 20_000]);
    const never = sweepWith({ runs: [finishing] });
    assert.deepEqual(await never.run(), [{ number: 7, outcome: "running" }]);
    assert.equal(never.sleeps.length, 6);
  });

  it("reruns a base-change run its settle step named, but no other workflow's run", async () => {
    const baseChange = sweepWith({
      runs: [endedRun({ path: ".github/workflows/code-quality-base-change.yml" })],
    });
    assert.deepEqual(await baseChange.run(), [{ number: 7, outcome: "rerun" }]);
    const release = sweepWith({ runs: [endedRun({ path: ".github/workflows/release.yml" })] });
    assert.deepEqual(await release.run(), [{ number: 7, outcome: "no_run" }]);
    assert.deepEqual(posts(release.calls), []);
    const gone = sweepWith({
      routes: {
        [`GET repos/${repository}/actions/runs/501`]: () => {
          throw new GitHubCallError("HTTP 404", 404);
        },
      },
    });
    assert.deepEqual(await gone.run(), [{ number: 7, outcome: "no_run" }]);
  });

  it("does not rerun a named run while the head's other verification goes on (#2069)", async () => {
    // 2026-12-22T21:07:19Z: a sweep reran 51157959794 while 51143073043 ran on the same head, and
    // the shared concurrency group cancelled 51143073043 before its verdict.
    const workflows = ["code-quality.yml", "code-quality-base-change.yml"];
    for (const [index, active] of workflows.entries()) {
      const beside = (run) =>
        sweepWith({
          runs: [endedRun({ path: `.github/workflows/${workflows[1 - index]}` })],
          routes: {
            [`GET repos/${repository}/actions/workflows/${active}/runs`]: { workflow_runs: [run] },
          },
        });
      for (const status of ["queued", "in_progress"]) {
        const waits = beside(prRun({ id: 502, status, conclusion: null }));
        assert.deepEqual(await waits.run(), [{ number: 7, outcome: "running" }]);
        assert.deepEqual(posts(waits.calls), []);
        assert.deepEqual(waits.sleeps, []);
      }
      const ended = beside(prRun({ id: 502, conclusion: "cancelled" }));
      assert.deepEqual(await ended.run(), [{ number: 7, outcome: "rerun" }]);
    }
  });

  it("finds the run of a hold opened before holds named their run", async () => {
    const legacy = sweepWith({
      holds: [{ ...openHold, output: { title: MAIN_MOVED_HOLD_TITLE } }],
      routes: {
        [`GET repos/${repository}/actions/workflows/code-quality.yml/runs`]: {
          workflow_runs: [endedRun()],
        },
      },
    });
    assert.deepEqual(await legacy.run(), [{ number: 7, outcome: "rerun" }]);
  });

  it("does not rerun a run whose pull request a push moved to another head (#1564)", async () => {
    // 2026-12-08: a push moved #1564 from caedbc89a to 7b83c1dd3 at 19:47:27Z. The wait for
    // caedbc89a's run 48143295890 reran it at 19:49:15Z with its hold still open, and the rerun
    // took #1564's Code quality group and cancelled 7b83c1dd3's run 48145932604 at 19:49:18Z.
    const moved = sweepWith({
      runs: [endedRun({ pull_requests: [{ number: 7, head: { sha: otherHead } }] })],
    });
    assert.deepEqual(await moved.run(), [{ number: 7, outcome: "superseded" }]);
    assert.deepEqual(posts(moved.calls), []);
  });

  it("reads a head again before its rerun, since the sweep waited for others (Orin)", async () => {
    const moved = endedRun({ pull_requests: [{ number: 7, head: { sha: otherHead } }] });
    const pushed = sweepWith({ runs: [endedRun(), moved] });
    assert.deepEqual(await pushed.run(), [{ number: 7, outcome: "superseded" }]);
    assert.deepEqual(posts(pushed.calls), []);
  });

  it("leaves open, with a warning, a hold an attempt after it did not settle", async () => {
    const later = sweepWith({ runs: [endedRun({ run_started_at: "2026-12-08T22:00:00Z" })] });
    assert.deepEqual(await later.run(), [{ number: 7, outcome: "stays" }]);
    assert.deepEqual(posts(later.calls), []);
    assert.ok(later.logs.some((line) => line.startsWith("::warning::ci_main_moved_hold_stays: ")));
  });

  it("fails the holds of a run GitHub will not run again, so they wait for a push", async () => {
    // A run older than GitHub's rerun window is refused; an open hold would block forever (Orin).
    const refused = sweepWith({
      routes: {
        [`POST repos/${repository}/actions/runs/501/rerun`]: () => {
          throw new GitHubCallError("HTTP 403", 403);
        },
        [`PATCH repos/${repository}/check-runs/1`]: {},
      },
    });
    assert.deepEqual(await refused.run(), [{ number: 7, outcome: "refused" }]);
    const [patched] = refused.calls.filter(({ method }) => method === "PATCH");
    assert.deepEqual(
      [patched.body.status, patched.body.conclusion, patched.body.output.title],
      ["completed", "failure", MAIN_MOVED_HOLD_TITLE],
    );
    assert.match(patched.body.output.summary, /Push to this pull request/u);
  });

  it("leaves a run another rerun already started to settle the holds", async () => {
    const elsewhere = sweepWith({
      // Read twice as ended, then refused because a rerun started in between.
      runs: [endedRun(), endedRun(), endedRun({ status: "queued" })],
      routes: {
        [`POST repos/${repository}/actions/runs/501/rerun`]: () => {
          throw new GitHubCallError("HTTP 403", 403);
        },
      },
    });
    assert.deepEqual(await elsewhere.run(), [{ number: 7, outcome: "running" }]);
    assert.equal(
      elsewhere.calls.some(({ method }) => method === "PATCH"),
      false,
    );
  });

  it("goes on past a head it cannot read, and stops at the release reserve", async () => {
    const unread = sweepWith({
      open: [
        { number: 6, head: { sha: otherHead } },
        { number: 7, head: { sha: head1391 } },
      ],
    });
    assert.deepEqual(await unread.run(), [
      { number: 6, outcome: "error" },
      { number: 7, outcome: "rerun" },
    ]);
    const spent = sweepWith({
      routes: {
        [`POST repos/${repository}/actions/runs/501/rerun`]: () => {
          throw new BudgetSpentError("spent");
        },
      },
    });
    await assert.rejects(spent.run(), BudgetSpentError);
    assert.equal(
      spent.calls.some(({ method }) => method === "PATCH"),
      false,
    );
  });

  describe("a few reruns at once (ADR-0971)", () => {
    const earlierPass = {
      id: 900,
      name: REQUIRED_CHECK,
      status: "completed",
      conclusion: "success",
      started_at: "2026-12-08T20:00:00Z",
      completed_at: "2026-12-08T20:02:00Z",
      output: { title: null },
    };

    /** Sweeps `heads`: each has a run attempt, its start and status, and whether it is a draft. */
    async function sweepHeads(heads, routes = {}) {
      const listed = heads.map((head, index) => ({
        number: 11 + index,
        sha: String(index + 1).repeat(40),
        run: 601 + index,
        attempt: 1,
        status: "completed",
        started: "2026-12-08T21:00:00Z",
        passed: false,
        ref: "noel/change",
        ...head,
      }));
      const all = { ...routes };
      for (const { sha, run, attempt, status, started, passed } of listed) {
        const path = `repos/${repository}/actions/runs/${run}`;
        all[`GET ${path}`] ??= endedRun({
          id: run,
          head_sha: sha,
          run_attempt: attempt,
          run_started_at: started,
          status,
        });
        all[`GET ${path}/jobs`] ??= {
          jobs: [{ name: REQUIRED_CHECK, status: "queued", labels, steps: [] }],
        };
        all[`POST ${path}/rerun`] ??= null;
        all[`GET repos/${repository}/commits/${sha}/check-runs`] ??= {
          check_runs: [
            {
              ...openHold,
              output: { title: MAIN_MOVED_HOLD_TITLE, text: holdText(run) },
            },
            ...(passed ? [earlierPass] : []),
          ],
        };
      }
      const swept = sweepWith({
        open: listed.map(({ number, sha, ref, draft }) => ({ number, head: { sha, ref }, draft })),
        routes: all,
      });
      const outcomes = await swept.run();
      return {
        outcomes: outcomes.map(({ outcome }) => outcome),
        reran: posts(swept.calls).map(({ path }) => Number(path.split("/").at(-2))),
        logs: swept.logs,
      };
    }

    it("reruns the two heads whose last attempt is oldest, and names the ones that wait", async () => {
      const { outcomes, reran, logs } = await sweepHeads([
        { started: "2026-12-08T21:09:00Z" },
        { started: "2026-12-08T21:02:00Z" },
        { started: "2026-12-08T21:01:00Z" },
      ]);
      assert.deepEqual(reran, [603, 602]);
      assert.deepEqual(outcomes, ["waits", "rerun", "rerun"]);
      assert.match(logs.at(-1), /#11 waits/u);
    });

    it("counts the held heads that already verify again, and not a first run", async () => {
      for (const status of ["queued", "in_progress"]) {
        const one = await sweepHeads([{ attempt: 2, status }, {}, {}]);
        assert.deepEqual(one.outcomes, ["running", "rerun", "waits"]);
        const two = await sweepHeads([{ attempt: 2, status }, { attempt: 3, status }, {}]);
        assert.deepEqual(two.outcomes, ["running", "running", "waits"]);
        const first = await sweepHeads([{ status }, {}, {}]);
        assert.deepEqual(first.outcomes, ["running", "rerun", "rerun"]);
      }
    });

    it("gives a head its turn however often it ran before (Orin)", async () => {
      // Ordered by attempt count, a head on attempt 26 got no rerun in 48 simulated hours.
      const { reran } = await sweepHeads([
        { started: "2026-12-08T21:05:00Z" },
        { attempt: 26, started: "2026-12-08T20:40:00Z" },
        { attempt: 2, started: "2026-12-08T21:01:00Z" },
      ]);
      assert.deepEqual(reran, [602, 603]);
    });

    it("counts a head someone else reran since the first reading", async () => {
      const path = `repos/${repository}/actions/runs/601`;
      const run = { id: 601, head_sha: "1".repeat(40), run_started_at: "2026-12-08T20:59:00Z" };
      let reads = 0;
      const { outcomes } = await sweepHeads([{}, {}, {}], {
        [`GET ${path}`]: () =>
          endedRun(reads++ === 0 ? run : { ...run, run_attempt: 2, status: "queued" }),
      });
      assert.deepEqual(outcomes, ["running", "rerun", "waits"]);
    });

    it("keeps a draft's hold open and gives its place to the next head", async () => {
      // #2046 waited for a person's verdict and was verified 26 times.
      const { outcomes, reran } = await sweepHeads([{ draft: true }, {}, {}]);
      assert.deepEqual(outcomes, ["draft", "rerun", "rerun"]);
      assert.deepEqual(reran, [602, 603]);
    });

    it("reruns no head that passed before, however many wait (ADR-1047)", async () => {
      const passed = Array.from({ length: 8 }, () => ({ passed: true }));
      const { outcomes, reran } = await sweepHeads([...passed, {}]);
      assert.deepEqual(outcomes, [...passed.map(() => "awaits_landing"), "rerun"]);
      assert.deepEqual(reran, [609]);
    });

    it("still reruns the passed heads that merge themselves, a landing first (ADR-1047)", async () => {
      const { outcomes, reran } = await sweepHeads([
        { passed: true, ref: "lervo/release-cli", started: "2026-12-08T20:30:00Z" },
        { passed: true, ref: "lervo/main-guard/revert-0123456789ab" },
        { passed: true, ref: "landing/11-abc", started: "2026-12-08T21:09:00Z" },
        // Agents name branches this way too, so the prefix alone says nothing.
        { passed: true, ref: "lervo/noel-crash-leftovers" },
      ]);
      assert.deepEqual(outcomes, ["rerun", "waits", "rerun", "awaits_landing"]);
      assert.deepEqual(reran, [603, 601]);
    });

    it("gives the place of a head GitHub does not rerun to the next one", async () => {
      const { outcomes } = await sweepHeads([{}, {}, {}], {
        [`POST repos/${repository}/actions/runs/601/rerun`]: () => {
          throw new GitHubCallError("HTTP 403", 403);
        },
        [`PATCH repos/${repository}/check-runs/1`]: {},
      });
      assert.deepEqual(outcomes, ["refused", "rerun", "rerun"]);
    });
  });
});

describe("GitHub calls", () => {
  it("sends the method and body, reports a refusal, and stops at its limit", async () => {
    const seen = [];
    const server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        seen.push({
          method: request.method,
          url: request.url,
          body,
          auth: request.headers.authorization,
        });
        if (request.url.startsWith("/refused")) response.writeHead(403).end("{}");
        else if (request.method === "POST") response.writeHead(204).end();
        else response.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
      });
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    try {
      const api = githubApi({
        token: "t",
        baseUrl: `http://127.0.0.1:${server.address().port}`,
        limit: 3,
      });
      assert.deepEqual(await api("read"), { ok: true });
      assert.equal(await api("write", { method: "POST", body: { a: 1 } }), null);
      await assert.rejects(
        api("refused"),
        (error) => error instanceof GitHubCallError && error.status === 403,
      );
      await assert.rejects(api("more"), BudgetSpentError);
      assert.deepEqual(
        seen.map(({ method, url, body, auth }) => [method, url, body, auth]),
        [
          ["GET", "/read", "", "Bearer t"],
          ["POST", "/write", '{"a":1}', "Bearer t"],
          ["GET", "/refused", "", "Bearer t"],
        ],
      );
    } finally {
      await new Promise((done) => server.close(done));
    }
  });

  it("makes the sweep stop at the release reserve", async () => {
    // A sweep runs every 15 minutes; at the reserve it spends nothing but the budget read (Orin).
    const seen = [];
    const server = createServer((request, response) => {
      seen.push(request.url);
      response.setHeader("content-type", "application/json");
      if (request.url.endsWith("/rate_limit"))
        response.end(JSON.stringify({ resources: { core: { remaining: 250, limit: 1000 } } }));
      else response.end(JSON.stringify(prRun({ status: "in_progress" })));
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    let child;
    try {
      const script = resolve(import.meta.dirname, "../ci-main-moved.mjs");
      child = spawn(process.execPath, [script, "sweep"], {
        env: {
          ...process.env,
          GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
          GITHUB_REPOSITORY: repository,
          GH_TOKEN: "t",
        },
        stdio: "ignore",
      });
      // A sweep that ignores the reserve reads on; it must have ended long before 10 seconds.
      const code = await new Promise((done) => {
        child.on("exit", done);
        setTimeout(() => done("running"), 10_000).unref();
      });
      assert.equal(code, 1, `sweep made ${seen.length} calls: ${seen.join(", ")}`);
      assert.deepEqual(seen, ["/rate_limit"]);
    } finally {
      child?.kill();
      await new Promise((done) => server.close(done));
    }
  });

  // The sweep job's check run shows a head it could not read only through the exit code.
  it("fails the sweep's process only when a head could not be read", async () => {
    async function sweepProcess(holdsStatus, baseChangesStatus = 200) {
      const server = createServer((request, response) => {
        const reply = (status, body) =>
          response.writeHead(status, { "content-type": "application/json" }).end(body);
        if (request.url.endsWith("/rate_limit"))
          reply(200, JSON.stringify({ resources: { core: { remaining: 5000, limit: 5000 } } }));
        else if (request.method === "POST" && request.url === "/graphql")
          reply(baseChangesStatus, JSON.stringify(baseChangePage([])));
        else if (request.url.includes("/pulls?"))
          reply(200, JSON.stringify([{ number: 7, head: { sha: head1391 } }]));
        else if (request.url.includes("/check-runs?"))
          reply(holdsStatus, JSON.stringify({ check_runs: [] }));
        else reply(404, "{}");
      });
      await new Promise((done) => server.listen(0, "127.0.0.1", done));
      let child;
      try {
        child = spawn(
          process.execPath,
          [resolve(import.meta.dirname, "../ci-main-moved.mjs"), "sweep"],
          {
            env: {
              ...process.env,
              GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
              GITHUB_REPOSITORY: repository,
              GH_TOKEN: "t",
              GITHUB_STEP_SUMMARY: "",
            },
            stdio: "ignore",
          },
        );
        return await new Promise((done) => {
          child.on("exit", done);
          setTimeout(() => done("running"), 10_000).unref();
        });
      } finally {
        child?.kill();
        await new Promise((done) => server.close(done));
      }
    }
    assert.equal(await sweepProcess(200), 0);
    assert.equal(await sweepProcess(403), 1);
    // Base changes that could not be read may hide a head nothing verified (pli_57ba1bc5).
    assert.equal(await sweepProcess(200, 422), 1);
  });

  // The hold job's run shows base changes or a head it could not read only through the exit code.
  it("fails the hold's process only when base changes or a head could not be read", async () => {
    async function holdProcess(baseChangesStatus, runsStatus = 200) {
      const server = createServer((request, response) => {
        const reply = (status, body) =>
          response.writeHead(status, { "content-type": "application/json" }).end(body);
        if (request.url.endsWith("/rate_limit"))
          reply(200, JSON.stringify({ resources: { core: { remaining: 5000, limit: 5000 } } }));
        else if (request.url.includes("/compare/"))
          reply(200, JSON.stringify({ status: "ahead", files: [{ filename: "README.md" }] }));
        else if (request.url.includes("/pulls?"))
          reply(200, JSON.stringify([{ number: 7, head: { sha: head1391 } }]));
        else if (request.url.includes("/code-quality.yml/runs?"))
          reply(runsStatus, JSON.stringify({ workflow_runs: [] }));
        else if (request.url.includes("/check-runs?"))
          reply(200, JSON.stringify({ check_runs: [] }));
        else if (request.method === "POST" && request.url === "/graphql")
          reply(baseChangesStatus, JSON.stringify(baseChangePage([])));
        else reply(404, "{}");
      });
      await new Promise((done) => server.listen(0, "127.0.0.1", done));
      let child;
      try {
        child = spawn(
          process.execPath,
          [resolve(import.meta.dirname, "../ci-main-moved.mjs"), "hold"],
          {
            env: {
              ...process.env,
              GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
              GITHUB_REPOSITORY: repository,
              GH_TOKEN: "t",
              GITHUB_STEP_SUMMARY: "",
              BEFORE: "e".repeat(40),
              AFTER: "f".repeat(40),
            },
            stdio: "ignore",
          },
        );
        return await new Promise((done) => {
          child.on("exit", done);
          setTimeout(() => done("running"), 10_000).unref();
        });
      } finally {
        child?.kill();
        await new Promise((done) => server.close(done));
      }
    }
    assert.equal(await holdProcess(200), 0);
    assert.equal(await holdProcess(422), 1);
    // A head left on its older check admits its merge, so the failed job shows it (ADR-0899).
    assert.equal(await holdProcess(200, 403), 1);
  });

  // Orin F1 (pli_8fa8c151): only the process exit code fails the job's own check run, so the
  // settle step is run as the workflow runs it, not only through settle().
  // A base-change run publishes the job's verdict output as the required check, so the step also
  // reports a hold it left open: a pass published over it would be newest and admit the merge.
  it("fails the settle step's process only when the holds cannot be settled", async () => {
    async function settleProcess(
      holdsStatus,
      {
        holds = [],
        compare = "ahead",
        testedBase = "d".repeat(40),
        verification = "success",
        statusesStatus = 201,
      } = {},
    ) {
      const seen = [];
      const server = createServer((request, response) => {
        const route = `${request.method} ${request.url.split("?")[0]}`;
        seen.push(route);
        const reply = (status, body) =>
          response.writeHead(status, { "content-type": "application/json" }).end(body);
        if (request.url.includes("/check-runs?"))
          reply(holdsStatus, JSON.stringify({ check_runs: holds }));
        else if (route.startsWith("GET ") && route.includes("/compare/"))
          reply(200, JSON.stringify({ status: compare }));
        else if (route.startsWith("POST ") && route.endsWith("/check-runs")) reply(201, "{}");
        else if (route.startsWith("PATCH ") && route.includes("/check-runs/")) reply(200, "{}");
        else if (route.startsWith("POST ") && route.includes("/statuses/"))
          reply(statusesStatus, "{}");
        else if (route.endsWith("/dispatches")) response.writeHead(204).end();
        else reply(404, "{}");
      });
      await new Promise((done) => server.listen(0, "127.0.0.1", done));
      const directory = await mkdtemp(join(tmpdir(), "settle-output-"));
      const outputFile = join(directory, "output");
      let child;
      try {
        child = spawn(
          process.execPath,
          [resolve(import.meta.dirname, "../ci-main-moved.mjs"), "settle"],
          {
            env: {
              ...process.env,
              GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
              GITHUB_REPOSITORY: repository,
              GITHUB_RUN_ID: "77",
              GITHUB_RUN_ATTEMPT: "2",
              GH_TOKEN: "t",
              HEAD_SHA: head1391,
              TESTED_BASE: testedBase,
              VERIFICATION: verification,
              SUPERSEDED: "",
              RUN_URL: runUrl,
              GITHUB_OUTPUT: outputFile,
            },
            stdio: ["ignore", "pipe", "ignore"],
          },
        );
        let stdout = "";
        child.stdout.on("data", (chunk) => (stdout += chunk));
        const code = await new Promise((done) => {
          child.on("close", done);
          setTimeout(() => done("running"), 10_000).unref();
        });
        const output = await readFile(outputFile, "utf8").catch(() => "");
        return { code, seen, stdout, output };
      } finally {
        child?.kill();
        await new Promise((done) => server.close(done));
        await rm(directory, { recursive: true, force: true });
      }
    }
    const holdsPath = `GET /repos/${repository}/commits/${head1391}/check-runs`;
    const dispatchPath = `POST /repos/${repository}/actions/workflows/code-quality-main-moved.yml/dispatches`;
    const openHoldPath = `POST /repos/${repository}/check-runs`;
    const statusPath = `POST /repos/${repository}/statuses/${head1391}`;
    const hold = (externalId) => ({
      id: 31,
      name: REQUIRED_CHECK,
      status: "in_progress",
      external_id: externalId,
      output: { title: MAIN_MOVED_HOLD_TITLE },
    });
    const mainSha = "c".repeat(40);
    const comparePath = `GET /repos/${repository}/compare/${mainSha}...${"d".repeat(40)}`;
    // A refusal is not tried again, so the step fails at once and names why.
    const refused = await settleProcess(403);
    assert.equal(refused.code, 1);
    assert.deepEqual(refused.seen, [holdsPath]);
    assert.match(
      refused.stdout,
      /^::error::ci_main_moved_holds_unsettled: The holds on [0-9a-f]{40} were not settled/mu,
    );
    // A head with no hold passes, and settle spends no call on the budget.
    const unheld = await settleProcess(200);
    assert.equal(unheld.code, 0, unheld.stdout);
    assert.deepEqual(unheld.seen, [holdsPath]);
    assert.equal(unheld.output, "");
    // A hold the tested base covers is settled and leaves nothing open.
    const settled = await settleProcess(200, { holds: [hold(mainSha)] });
    assert.equal(settled.code, 0, settled.stdout);
    // The double still lists the hold as open when it is read again, as one opened meanwhile would
    // be, so the pass it wrote is taken back (ADR-1000).
    assert.deepEqual(settled.seen, [
      holdsPath,
      comparePath,
      `PATCH /repos/${repository}/check-runs/31`,
      statusPath,
      holdsPath,
      statusPath,
      dispatchPath,
    ]);
    assert.equal(settled.output, "");
    // A run from before ADR-1000 may not write statuses. The pending one still refuses the merge,
    // so its verdict stands and a sweep writes the status.
    const unwritten = await settleProcess(200, { holds: [hold(mainSha)], statusesStatus: 403 });
    assert.equal(unwritten.code, 0, unwritten.stdout);
    assert.deepEqual(unwritten.seen.slice(-2), [statusPath, dispatchPath]);
    assert.match(unwritten.stdout, /^::warning::ci_main_moved_status_unwritten: [0-9a-f]{40}: /mu);
    // A hold for a main the base lacks is opened again and the run asked to rerun: it stays open.
    const behind = await settleProcess(200, { holds: [hold(mainSha)], compare: "behind" });
    assert.equal(behind.code, 0, behind.stdout);
    assert.deepEqual(behind.seen, [holdsPath, comparePath, openHoldPath, dispatchPath]);
    assert.equal(behind.output, "hold-open=true\n");
    // A hold whose main commit is unreadable is opened again too, and nothing reruns it.
    const unknown = await settleProcess(200, { holds: [hold("not-a-commit")] });
    assert.equal(unknown.code, 0, unknown.stdout);
    assert.deepEqual(unknown.seen, [holdsPath, openHoldPath]);
    assert.equal(unknown.output, "hold-open=true\n");
    // A failed run whose plan chose no base (#1553: ci_current_merge_conflict) fails its hold and
    // leaves nothing open; the job's own check run fails with the run.
    const conflict = await settleProcess(200, {
      holds: [hold(mainSha)],
      testedBase: "",
      verification: "failure",
    });
    assert.equal(conflict.code, 0, conflict.stdout);
    assert.deepEqual(conflict.seen, [
      holdsPath,
      `PATCH /repos/${repository}/check-runs/31`,
      statusPath,
      dispatchPath,
    ]);
    assert.equal(conflict.output, "");
    // A cancelled run without a base gave no verdict: the hold opens again for a later run.
    const cancelled = await settleProcess(200, {
      holds: [hold(mainSha)],
      testedBase: "",
      verification: "cancelled",
    });
    assert.equal(cancelled.code, 0, cancelled.stdout);
    assert.deepEqual(cancelled.seen, [holdsPath, openHoldPath]);
    assert.equal(cancelled.output, "hold-open=true\n");
    // So does one cancelled with a base that covers the hold (run 48164090332, pli_1517b970): the
    // hold is never failed, and the base-change caller hears it held.
    const cancelledOnBase = await settleProcess(200, {
      holds: [hold(mainSha)],
      verification: "cancelled",
    });
    assert.equal(cancelledOnBase.code, 0, cancelledOnBase.stdout);
    assert.deepEqual(cancelledOnBase.seen, [holdsPath, comparePath, openHoldPath]);
    assert.equal(cancelledOnBase.output, "hold-open=true\n");
    // Nor may the caller hear a pass for a run the sweep cancelled as stale (ADR-0997).
    const named = hold(mainSha);
    named.output.text = gaveWayText(named, attemptName(77, 2));
    const gaveWay = await settleProcess(200, { holds: [named], verification: "cancelled" });
    assert.equal(gaveWay.code, 0, gaveWay.stdout);
    assert.deepEqual(gaveWay.seen, [holdsPath, comparePath, openHoldPath, dispatchPath]);
    assert.equal(gaveWay.output, "hold-open=true\n");
  });
});

describe("workflow wiring", () => {
  const read = async (name) =>
    parse(await readFile(resolve(repositoryRoot, ".github/workflows", name), "utf8"));

  it("holds on every push to main and sweeps on a schedule or request, waiting on no run", async () => {
    const workflow = await read("code-quality-main-moved.yml");
    assert.deepEqual(workflow.on.push, { branches: ["main"] });
    assert.deepEqual(workflow.on.schedule, [{ cron: "*/15 * * * *" }]);
    // Runs from before ADR-0802 still dispatch with a run id, so the input stays, unread.
    assert.equal(workflow.on.workflow_dispatch.inputs.run_id.required, false);
    // Each push holds what its own change touches, so no push cancels another.
    assert.equal(workflow.concurrency, undefined);
    assert.deepEqual(workflow.permissions, { contents: "read" });
    assert.deepEqual(Object.keys(workflow.jobs), ["hold", "sweep"]);
    const { hold: holdJob, sweep: sweepJob } = workflow.jobs;
    // The landing step dispatches the hold for its own merge (ADR-1192).
    assert.equal(holdJob.if, "github.event_name == 'push' || inputs.before != ''");
    assert.deepEqual(holdJob.permissions, {
      contents: "read",
      actions: "write",
      checks: "write",
      statuses: "write",
      "pull-requests": "read",
    });
    const holdStep = holdJob.steps.at(-1);
    assert.equal(holdStep.run, "node scripts/quality/ci-main-moved.mjs hold");
    assert.deepEqual(holdStep.env, {
      GH_TOKEN: "${{ github.token }}",
      BEFORE: "${{ github.event.before || inputs.before }}",
      AFTER: "${{ github.sha }}",
    });
    assert.equal(sweepJob.if, "github.event_name != 'push' && inputs.before == ''");
    assert.deepEqual(sweepJob.concurrency, {
      group: "main-moved-sweep",
      "cancel-in-progress": false,
    });
    // A refused rerun fails the hold, so the sweep writes check runs.
    assert.deepEqual(sweepJob.permissions, holdJob.permissions);
    assert.equal(sweepJob.steps.at(-1).run, "node scripts/quality/ci-main-moved.mjs sweep");
    assert.deepEqual(sweepJob.steps.at(-1).env, { GH_TOKEN: "${{ github.token }}" });
    // A sweep reads and asks; it never sits on a runner for a run to end.
    assert.ok(sweepJob["timeout-minutes"] <= 10);
    for (const job of [holdJob, sweepJob])
      assert.equal(job.steps[0].with["persist-credentials"], false);
  });

  it("settles in the verification job after its verdict, with what the plan tested", async () => {
    const { verification } = (await read("code-quality.yml")).jobs;
    assert.deepEqual(verification.permissions, {
      contents: "read",
      actions: "write",
      checks: "write",
      statuses: "write",
    });
    const step = verification.steps.find(({ name }) => name === SETTLE_STEP);
    assert.equal(step.if, "always() && github.event_name == 'pull_request'");
    assert.equal(step.run, "node scripts/quality/ci-main-moved.mjs settle");
    assert.equal(step["continue-on-error"], undefined);
    assert.deepEqual(
      [step.env.HEAD_SHA, step.env.TESTED_BASE, step.env.VERIFICATION, step.env.SUPERSEDED],
      [
        "${{ github.event.pull_request.head.sha }}",
        "${{ needs.plan.outputs.testedBase }}",
        // A run cancelled before any job failed fails its job, but settles as no verdict.
        "${{ steps.disposition.outputs.cancelled == 'true' && 'cancelled' || steps.outcome.outputs.result }}",
        "${{ steps.disposition.outputs.superseded-by }}",
      ],
    );
    const index = (test) => verification.steps.findIndex(test);
    assert.ok(index(({ id }) => id === "outcome") < index(({ name }) => name === SETTLE_STEP));
    // The base-change caller publishes this output as the required check: a settle step that
    // failed or left a hold open must not reach it as a pass.
    assert.equal(step.id, "settle");
    assert.equal(
      verification.outputs.result,
      "${{ (steps.settle.outcome == 'failure' && 'failure') || (steps.settle.outputs.hold-open == 'true' && 'held') || steps.outcome.outputs.result }}",
    );
  });
});
