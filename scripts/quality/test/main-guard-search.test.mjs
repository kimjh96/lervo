import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

import { decideMainGuard } from "../lib/main-guard.mjs";
import { awaitGuardedRun } from "../lib/main-guard-dispatch.mjs";
import { fullPass, pushVerdict, runMainGuard } from "../lib/main-guard-run.mjs";
import { continueSearch, startSearchBelow } from "../lib/main-guard-search-run.mjs";
import {
  decideSearch,
  MAXIMUM_PENDING,
  PROBE_LIMIT_MS,
  probeBranch,
  probedEntry,
  startSearch,
  validSearch,
} from "../lib/main-guard-search.mjs";
import { gitPort, readMainRed, writeMainRed } from "../lib/main-red-marker.mjs";

/** ADR-0741, decisions 2 and 3: a superseded run is no verdict, and the guard's search. */

const roots = [];
afterEach(async () =>
  Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))),
);

const MINUTE = 60 * 1000;
const START = Date.parse("2026-12-06T10:00:00Z");
const SHARD = [
  {
    name: "Tests (shard 2/4)",
    conclusion: "failure",
    steps: [{ name: "Run tests", conclusion: "failure" }],
  },
];
/** The jobs of a run that ran every test, and of a push that took its landing's pass. */
const WHOLE = [1, 2, 3, 4].map((shard) => ({
  name: `Tests (shard ${shard}/4)`,
  conclusion: "success",
}));
const LANDED = [
  { name: "Tests (shard ${{ matrix.shard }}/4)", conclusion: "skipped" },
  { name: "CI verification (lervo-ci-v1)", conclusion: "success" },
];
const sha = (digit) => digit.repeat(40);

/**
 * A bare remote and a clone whose `main` has a base commit and then one pull request merge per
 * entry, each changing its own file in apps/cli and any `files` it names. `subject` names the
 * merged branch's commit.
 */
async function mainline(merges) {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-main-guard-search-"));
  roots.push(root);
  const remote = resolve(root, "remote.git");
  const work = resolve(root, "work");
  const git = (...args) => execFileSync("git", args, { cwd: work, encoding: "utf8" }).trim();
  execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch", "main", remote]);
  execFileSync("git", ["clone", "--quiet", remote, work]);
  git("config", "user.name", "CI Fixture");
  git("config", "user.email", "ci@lervo.invalid");
  const write = async (path, content) => {
    await mkdir(dirname(resolve(work, path)), { recursive: true });
    await writeFile(resolve(work, path), content);
  };
  await write("apps/cli/package.json", JSON.stringify({ name: "@lervo/cli" }));
  await write("apps/ade/package.json", JSON.stringify({ name: "@lervo/ade" }));
  await write("apps/cli/src/base.ts", "export const base = 1;\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "feat: base");
  git("push", "--quiet", "origin", "HEAD:main");
  const commits = [git("rev-parse", "HEAD")];
  for (const { number, subject, files = {} } of merges) {
    git("switch", "--quiet", "-c", `f${number}`);
    await write(`apps/cli/src/m${number}.ts`, `export const m = ${number};\n`);
    for (const [path, content] of Object.entries(files)) await write(path, content);
    git("add", ".");
    git("commit", "--quiet", "-m", subject ?? `fix(cli): change ${number}`);
    git("switch", "--quiet", "main");
    git(
      "merge",
      "--quiet",
      "--no-ff",
      "-m",
      `Merge pull request #${number} from o/f${number}`,
      `f${number}`,
    );
    commits.push(git("rev-parse", "HEAD"));
  }
  git("push", "--quiet", "origin", "HEAD:main");
  return { work, git, commits };
}

const completed = (conclusion) => ({ status: "completed", conclusion });
/** A push that passed on the word of the landing that made it. */
const landed = () => ({ ...completed("success"), jobs: LANDED });
/** A push whose every shard passed, without the files that older passes prove (ADR-1211). */
const withoutProven = () => ({
  ...completed("success"),
  jobs: ["Tests without a proof (shard 1/2)", "Tests without a proof (shard 2/2)"].map((name) => ({
    name,
    conclusion: "success",
  })),
});

const FIRST_PUSH_RUN = 5000;
const onMain = (run) => ({ event: "push", head_branch: "main", ...run });

/**
 * GitHub as the guard sees it: push runs by commit, dispatched probe runs that a dispatch adds
 * unless `deferRuns` holds them back, jobs and ledgers by run, and every call made.
 */
function github(pushRuns) {
  const state = {
    clock: START,
    nextId: 900,
    runs: [],
    deferred: [],
    deferRuns: false,
    dispatchFails: false,
    cancelFails: false,
    jobs: {},
    ledgers: {},
    calls: [],
  };
  const dispatch = (args) => {
    if (state.dispatchFails) throw new Error("main_guard_gh_failed: gh workflow run");
    const branch = args[args.indexOf("--ref") + 1];
    const commit = args.find((arg) => arg.startsWith("expected_sha=")).slice(13);
    if (!branch.startsWith("lervo/main-guard/probe-")) return "";
    const run = {
      id: state.nextId++,
      path: ".github/workflows/code-quality.yml",
      event: "workflow_dispatch",
      head_branch: branch,
      head_sha: commit,
      head_repository: { full_name: "o/r" },
      status: "queued",
      conclusion: null,
      run_attempt: 1,
      created_at: new Date(state.clock).toISOString(),
    };
    (state.deferRuns ? state.deferred : state.runs).push(run);
    return "";
  };
  const api = (path) => {
    const url = new URL(path, "https://api.invalid/");
    const query = url.searchParams;
    if (url.pathname.endsWith("/workflows/code-quality.yml/runs")) {
      if (query.get("branch") === "main")
        return JSON.stringify({
          workflow_runs: state.newestPush ? [onMain(state.newestPush)] : [],
        });
      if (query.get("head_sha") && !query.get("event")) {
        const commit = query.get("head_sha");
        if (!pushRuns[commit]) return JSON.stringify({ workflow_runs: [] });
        const id = FIRST_PUSH_RUN + Object.keys(pushRuns).indexOf(commit);
        state.jobs[id] = pushRuns[commit].jobs ?? WHOLE;
        return JSON.stringify({
          workflow_runs: [onMain({ id, run_attempt: 1, ...pushRuns[commit] })],
        });
      }
      const runs = state.runs.filter(
        (run) =>
          (!query.get("head_sha") || run.head_sha === query.get("head_sha")) &&
          (!query.get("branch") || run.head_branch === query.get("branch")),
      );
      return JSON.stringify({ workflow_runs: [...runs].reverse() });
    }
    const jobs = /\/actions\/runs\/(\d+)\/attempts\/\d+\/jobs$/u.exec(url.pathname);
    if (jobs) return JSON.stringify({ jobs: state.jobs[jobs[1]] ?? SHARD });
    const single = /\/actions\/runs\/(\d+)$/u.exec(url.pathname);
    const run = single && state.runs.find((each) => each.id === Number(single[1]));
    if (!run) throw new Error("main_guard_gh_failed: gh api");
    return JSON.stringify(run);
  };
  const download = (args) => {
    const files = state.ledgers[args[2]] ?? [];
    if (files.length === 0) throw new Error("no artifacts");
    const directory = resolve(args[args.indexOf("--dir") + 1], "lervo-ci-test-ledger-2");
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      resolve(directory, "ledger.json"),
      JSON.stringify({ files: files.map((file) => ({ file, result: "failed" })) }),
    );
    return "";
  };
  const gh = (args) => {
    state.calls.push(args);
    if (args[0] === "workflow" && args[2] === "code-quality.yml") return dispatch(args);
    if (args[0] === "api" && args[1] === "--method") {
      if (state.cancelFails) throw new Error("main_guard_gh_failed: gh api");
      return "";
    }
    if (args[0] === "api") return api(args[1]);
    if (args[0] === "run" && args[1] === "download") return download(args);
    if (args[0] === "pr" && args[1] === "create") return "https://github.com/o/r/pull/1300\n";
    if (args[0] === "pr" && args[1] === "view") return JSON.stringify({ state: "OPEN" });
    return "";
  };
  const finish = (id, conclusion, jobs) => {
    Object.assign(
      state.runs.find((run) => run.id === id),
      completed(conclusion),
    );
    if (jobs) state.jobs[id] = jobs;
  };
  const release = () => state.runs.push(...state.deferred.splice(0));
  const probes = (commit) =>
    state.calls.filter(
      (args) =>
        args[0] === "workflow" &&
        args[2] === "code-quality.yml" &&
        args.includes(`expected_sha=${commit}`),
    );
  const cancels = () =>
    state.calls.filter(([command, method]) => command === "api" && method === "--method");
  return { state, gh, finish, release, probes, cancels };
}

function context(work, hub) {
  return {
    git: gitPort(work),
    gh: hub.gh,
    repository: "o/r",
    repositoryRoot: work,
    ledgerDirectory: mkdtempSync(resolve(work, "..", "ledgers-")),
    now: new Date(hub.state.clock),
  };
}

/** The guard of the red head's second failure, which marks it and starts the search below it. */
function markHead(work, hub, head) {
  hub.state.ledgers["7"] = ["apps/cli/test/head.test.ts"];
  const action = runMainGuard({
    ...context(work, hub),
    environment: {
      GITHUB_REPOSITORY: "o/r",
      RUN_ID: "7",
      HEAD_SHA: head,
      CONCLUSION: "failure",
      RUN_ATTEMPT: "2",
    },
  });
  return { action, started: action.search ? startSearchBelow(context(work, hub), head) : null };
}

const marker = (work) => readMainRed(gitPort(work)).marker;
const remoteBranch = (git, commit) =>
  git("ls-remote", "origin", `refs/heads/${probeBranch(commit)}`).split("\t")[0];
const madeNoChange = (hub) =>
  hub.state.calls.every((args) => !(args[0] === "run" && args[1] === "rerun") && args[0] !== "pr");

describe("superseded runs (ADR-0741, decision 2)", () => {
  it("reads a cancelled push run on main as superseded, and never as the parent's pass", () => {
    const hub = github({
      [sha("1")]: completed("cancelled"),
      [sha("2")]: completed("success"),
      [sha("3")]: completed("failure"),
      [sha("4")]: { status: "in_progress", conclusion: null },
      [sha("6")]: landed(),
      [sha("7")]: withoutProven(),
    });
    // Nor does one that left the proven files out: only every test clears a red main.
    expect(pushVerdict(hub.gh, "o/r", sha("7"))).toBe("partial");
    // A pass that ran no test of its own says nothing about them (ADR-1187).
    expect(pushVerdict(hub.gh, "o/r", sha("6"))).toBe("partial");
    expect(fullPass(hub.gh, "o/r", sha("6"))).toBe(false);
    expect(pushVerdict(hub.gh, "o/r", sha("1"))).toBe("superseded");
    expect(pushVerdict(hub.gh, "o/r", sha("2"))).toBe("passed");
    expect(pushVerdict(hub.gh, "o/r", sha("3"))).toBe("other");
    expect(pushVerdict(hub.gh, "o/r", sha("4"))).toBe("other");
    expect(pushVerdict(hub.gh, "o/r", sha("5"))).toBe("other");
    expect(fullPass(hub.gh, "o/r", sha("1"))).toBe(false);
  });

  it("neither reruns, marks, nor clears for a superseded run", async () => {
    const { work, commits } = await mainline([{ number: 1201 }]);
    const [, red] = commits;
    for (const attempt of [1, 2])
      expect(
        decideMainGuard({
          conclusion: "cancelled",
          attempt,
          marker: { redCommit: red },
          containsLastRed: true,
          kind: null,
        }).action,
      ).toBe("none");
    const git = gitPort(work);
    const before = writeMainRed(
      git,
      {
        schemaVersion: 1,
        redCommit: red,
        lastRedCommit: red,
        failedFiles: [],
        failedJobs: [],
        selectFull: true,
      },
      null,
    );
    const hub = github({});
    const action = runMainGuard({
      ...context(work, hub),
      environment: {
        GITHUB_REPOSITORY: "o/r",
        RUN_ID: "7",
        HEAD_SHA: red,
        CONCLUSION: "cancelled",
        RUN_ATTEMPT: "1",
      },
    });
    expect(action.action).toBe("none");
    expect(readMainRed(git).commit).toBe(before);
    expect(madeNoChange(hub)).toBe(true);
  });

  it("reruns the dropped run only while no newer push run exists (ADR-1044)", async () => {
    const { work, commits } = await mainline([{ number: 1201 }]);
    const guard = (newestPush, attempt = "1") => {
      const hub = github({});
      hub.state.newestPush = newestPush;
      const { action } = runMainGuard({
        ...context(work, hub),
        environment: {
          GITHUB_REPOSITORY: "o/r",
          RUN_ID: "7",
          HEAD_SHA: commits[1],
          CONCLUSION: "cancelled",
          RUN_ATTEMPT: attempt,
        },
      });
      return [action, hub.state.calls.filter((args) => args[0] === "run")];
    };
    expect(guard({ id: 7 })).toEqual(["rerun_all", [["run", "rerun", "7", "--repo", "o/r"]]]);
    expect(guard({ id: 8 })).toEqual(["none", []]);
    expect(guard({ id: 7 }, "2")).toEqual(["none", []]);
  });

  it("does not take a probe's pass, which ran only what had failed, for the parent's", async () => {
    const { work, commits } = await mainline([{ number: 1201 }, { number: 1202 }]);
    const [base, parent, head] = commits;
    const hub = github({
      [base]: completed("success"),
      [parent]: completed("cancelled"),
      [head]: completed("failure"),
    });
    hub.state.runs.push({
      id: 800,
      event: "workflow_dispatch",
      head_branch: probeBranch(parent),
      head_sha: parent,
      ...completed("success"),
    });
    expect(fullPass(hub.gh, "o/r", parent)).toBe(false);
    const { action, started } = markHead(work, hub, head);
    expect(action.revert).toBeUndefined();
    expect(started).toEqual({ action: "claim", commit: parent });
  });

  it("keeps a mark that came after the plan of a push with a landing's pass", async () => {
    const { work, commits } = await mainline([{ number: 1201 }, { number: 1202 }]);
    const [, red, next] = commits;
    const hub = github({});
    markHead(work, hub, red);
    const pass = (jobs) => {
      hub.state.jobs["8"] = jobs;
      const environment = {
        GITHUB_REPOSITORY: "o/r",
        RUN_ID: "8",
        HEAD_SHA: next,
        CONCLUSION: "success",
        RUN_ATTEMPT: "1",
      };
      return runMainGuard({ ...context(work, hub), environment }).action;
    };
    expect(pass(LANDED)).toBe("none");
    expect(marker(work)).toMatchObject({ redCommit: red });
    expect(pass(WHOLE)).toBe("clear");
    expect(readMainRed(gitPort(work)).status).toBe("none");
  });
});

describe("the guard's search decisions (ADR-0741, decision 3)", () => {
  const at = (minutes) => new Date(START + minutes * MINUTE);
  const searching = (head, rest = []) => ({
    redCommit: sha("f"),
    search: { pending: [head, ...rest], passed: [sha("0")] },
  });

  it("searches only the superseded commits above the newest pass, and at most 32 of them", () => {
    const now = at(0);
    expect(
      startSearch(
        [
          { commit: sha("2"), verdict: "superseded" },
          { commit: sha("1"), verdict: "superseded" },
          { commit: sha("0"), verdict: "passed" },
        ],
        now,
      ),
    ).toEqual({
      pending: [
        { commit: sha("1"), runId: null, dispatchedAt: now.toISOString(), failures: [] },
        { commit: sha("2"), runId: null, dispatchedAt: null, failures: [] },
      ],
      passed: [sha("0")],
    });
    // A parent that passed, failed, or still runs leaves nothing to search.
    expect(startSearch([{ commit: sha("0"), verdict: "passed" }], now)).toBeNull();
    expect(
      startSearch(
        [
          { commit: sha("2"), verdict: "superseded" },
          { commit: sha("1"), verdict: "other" },
        ],
        now,
      ),
    ).toBeNull();
    const long = Array.from({ length: MAXIMUM_PENDING + 1 }, (_, index) => ({
      commit: index.toString(16).padStart(40, "0"),
      verdict: "superseded",
    }));
    expect(startSearch([...long, { commit: sha("f"), verdict: "passed" }], now)).toBeNull();
  });

  it.each([1, 2, 3, 4, 7, 15, 32])(
    "names each of %i pending commits, or the head above them, in as few probes as halving takes",
    (count) => {
      const commits = Array.from({ length: count + 1 }, (_, index) =>
        (index + 1).toString(16).padStart(40, "0"),
      );
      const head = commits.at(-1);
      const stretch = [
        ...commits
          .slice(0, -1)
          .reverse()
          .map((commit, index) => ({ commit, verdict: index % 2 ? "superseded" : "partial" })),
        { commit: sha("f"), verdict: "passed" },
      ];
      for (const red of commits) {
        let search = startSearch(stretch, at(0));
        const probed = new Set();
        let decision;
        for (let runId = 1; ; runId += 1) {
          const { commit } = probedEntry(search);
          probed.add(commit);
          const conclusion = commit < red ? "success" : "failure";
          const probe = { runId, attempt: 1, status: "completed", conclusion, inTests: true };
          const marked = (value) => ({ redCommit: head, search: value });
          const filled = decideSearch({ marker: marked(search), probe, now: at(runId) });
          expect(filled.action).toBe("fill");
          expect(validSearch(filled.search)).toBe(true);
          decision = decideSearch({ marker: marked(filled.search), probe, now: at(runId) });
          if (decision.action === "name") break;
          expect(decision.action).toBe("claim");
          expect(validSearch(decision.search)).toBe(true);
          expect(probedEntry(decision.search).commit).toBe(decision.dispatch);
          search = decision.search;
        }
        expect(decision.commit).toBe(red);
        // The head failed in its own run, so no probe stands for it.
        expect(decision.probe === null).toBe(red === head);
        expect(probed.size).toBeLessThanOrEqual(Math.ceil(Math.log2(count + 1)));
      }
    },
  );

  it("does not end a second probe dispatched 30 minutes ago after a first that took 80", () => {
    const head = {
      commit: sha("1"),
      runId: 902,
      dispatchedAt: at(80).toISOString(),
      failures: [{ runId: 901, runAttempt: 1 }],
    };
    const probe = { runId: 902, attempt: 1, status: "in_progress", conclusion: null, jobs: [] };
    expect(decideSearch({ marker: searching(head), probe, now: at(110) })).toEqual({
      action: "none",
    });
    expect(
      decideSearch({ marker: searching(head), probe, now: at(80 + PROBE_LIMIT_MS / MINUTE + 1) }),
    ).toEqual({ action: "unattributed" });
  });

  it("names no commit for a counted failure read again after the claim", () => {
    const head = {
      commit: sha("1"),
      runId: null,
      dispatchedAt: at(0).toISOString(),
      failures: [{ runId: 901, runAttempt: 1 }],
    };
    const counted = {
      runId: 901,
      attempt: 1,
      status: "completed",
      conclusion: "failure",
      jobs: SHARD,
      inTests: true,
    };
    expect(decideSearch({ marker: searching(head), probe: counted, now: at(5) })).toEqual({
      action: "none",
    });
    expect(
      decideSearch({ marker: searching({ ...head, runId: 901 }), probe: counted, now: at(5) }),
    ).toEqual({ action: "none" });
  });
});

describe("the guard's search effects (ADR-0741, decision 3)", () => {
  /** base passed; 1201 and 1202 were superseded; the head, 1203, failed twice. */
  async function redHead(merges = [{ number: 1201 }, { number: 1202 }, { number: 1203 }]) {
    const repo = await mainline(merges);
    const pushRuns = { [repo.commits[0]]: completed("success") };
    for (const commit of repo.commits.slice(1, -1)) pushRuns[commit] = completed("cancelled");
    pushRuns[repo.commits.at(-1)] = completed("failure");
    return { ...repo, hub: github(pushRuns) };
  }

  it("marks the head without a revert and probes the oldest superseded commit on its branch", async () => {
    const { work, git, commits, hub } = await redHead();
    const [base, first, second, head] = commits;
    const { action, started } = markHead(work, hub, head);
    expect(action).toMatchObject({ action: "mark", search: { commit: head } });
    expect(action.revert).toBeUndefined();
    expect(started).toEqual({ action: "claim", commit: first });
    expect(marker(work)).toMatchObject({
      redCommit: head,
      pullRequest: 1203,
      revertPullRequest: null,
      search: {
        pending: [
          {
            commit: first,
            runId: null,
            dispatchedAt: new Date(START).toISOString(),
            failures: [],
          },
          { commit: second, runId: null, dispatchedAt: null, failures: [] },
        ],
        passed: [base],
      },
    });
    // The probe's `expected_sha` is its branch's head, so its plan verifies the probed commit.
    expect(remoteBranch(git, first)).toBe(first);
    expect(hub.probes(first)).toEqual([
      [
        "workflow",
        "run",
        "code-quality.yml",
        "--repo",
        "o/r",
        "--ref",
        probeBranch(first),
        "-f",
        `expected_sha=${first}`,
      ],
    ]);
    expect(hub.state.calls.some(([command]) => command === "pr")).toBe(false);
  });

  it("carries pending across guard runs, moves on after a pass, and names a twice-failing commit", async () => {
    const { work, git, commits, hub } = await redHead();
    const [base, first, second, head] = commits;
    markHead(work, hub, head);
    // A later push check of the red head keeps the search it carries.
    const searched = marker(work).search;
    hub.state.ledgers["7"] = ["apps/cli/test/head.test.ts"];
    runMainGuard({
      ...context(work, hub),
      environment: {
        GITHUB_REPOSITORY: "o/r",
        RUN_ID: "7",
        HEAD_SHA: head,
        CONCLUSION: "failure",
        RUN_ATTEMPT: "3",
      },
    });
    expect(marker(work).search).toEqual(searched);

    // The next guard run records the probe's run and waits for it.
    expect(continueSearch(context(work, hub))).toEqual({ action: "none" });
    expect(marker(work).search.pending[0].runId).toBe(900);
    hub.finish(900, "success");
    hub.state.clock += 40 * MINUTE;
    expect(continueSearch(context(work, hub))).toEqual({ action: "claim", commit: second });
    expect(marker(work).search).toEqual({
      pending: [
        {
          commit: second,
          runId: null,
          dispatchedAt: new Date(hub.state.clock).toISOString(),
          failures: [],
        },
      ],
      passed: [base, first],
    });
    expect(remoteBranch(git, first)).toBe("");
    expect(remoteBranch(git, second)).toBe(second);

    // A first failure in the tests dispatches the same commit again rather than rerunning it.
    expect(continueSearch(context(work, hub))).toEqual({ action: "none" });
    hub.finish(901, "failure");
    expect(continueSearch(context(work, hub))).toEqual({ action: "claim", commit: second });
    expect(marker(work).search.pending[0]).toMatchObject({
      commit: second,
      runId: null,
      failures: [{ runId: 901, runAttempt: 1 }],
    });
    expect(hub.probes(second)).toHaveLength(2);
    expect(hub.state.calls.some(([command, sub]) => command === "run" && sub === "rerun")).toBe(
      false,
    );

    // A second failure of a different probe run names the commit and reverts it.
    expect(continueSearch(context(work, hub))).toEqual({ action: "none" });
    hub.state.ledgers["902"] = ["apps/cli/test/m1202.test.ts"];
    hub.finish(902, "failure");
    expect(continueSearch(context(work, hub))).toEqual({
      action: "name",
      commit: second,
      revert: "opened",
    });
    expect(marker(work)).toMatchObject({
      redCommit: second,
      lastRedCommit: head,
      run: 902,
      attempt: 1,
      pullRequest: 1202,
      revertPullRequest: 1300,
      failedFiles: ["apps/cli/test/head.test.ts", "apps/cli/test/m1202.test.ts"],
      failedJobs: ["Tests (shard 2/4)"],
      cause: "combined",
    });
    expect(marker(work).search).toBeUndefined();
    expect(remoteBranch(git, second)).toBe("");
    const revert = `lervo/main-guard/revert-${second.slice(0, 12)}`;
    git("fetch", "--quiet", "origin", revert);
    expect(git("log", "-1", "--format=%s", "FETCH_HEAD")).toBe(
      "revert: undo #1202, which turned main red",
    );
    // Nothing is left to continue.
    const calls = hub.state.calls.length;
    expect(continueSearch(context(work, hub))).toEqual({ action: "none" });
    expect(hub.state.calls).toHaveLength(calls);
  });

  it("judges a named merge's selection on its own workspace, not on the checked-out head", async () => {
    // The head adds an apps/ade test that loads apps/cli, so the head's workspace would select
    // apps/ade for a change in apps/cli; the named merge's own workspace did not.
    const { work, git, commits, hub } = await redHead([
      { number: 1201 },
      { number: 1202 },
      { number: 1203, files: { "apps/ade/test/cli.test.ts": 'import { m } from "@lervo/cli";\n' } },
    ]);
    const [, , second, head] = commits;
    markHead(work, hub, head);
    continueSearch(context(work, hub));
    hub.finish(900, "success");
    expect(continueSearch(context(work, hub))).toEqual({ action: "claim", commit: second });
    for (const run of [901, 902]) {
      continueSearch(context(work, hub));
      hub.state.ledgers[String(run)] = ["apps/ade/test/ade.test.ts"];
      hub.finish(run, "failure");
    }
    // 901's failure dispatched the commit again, and 902's names it.
    expect(continueSearch(context(work, hub))).toMatchObject({ action: "name", commit: second });
    expect(marker(work)).toMatchObject({ redCommit: second, cause: "selection_miss" });
    // The named commit's workspace was a worktree of its own, removed once read.
    expect(git("worktree", "list", "--porcelain").match(/^worktree /gmu)).toHaveLength(1);
  });

  it("names the head itself, on a passing parent, when every superseded commit passes", async () => {
    const { work, commits, hub } = await redHead([{ number: 1201 }, { number: 1202 }]);
    const [, , head] = commits;
    markHead(work, hub, head);
    continueSearch(context(work, hub));
    hub.finish(900, "success");
    expect(continueSearch(context(work, hub))).toEqual({
      action: "name",
      commit: head,
      revert: "opened",
    });
    expect(marker(work)).toMatchObject({
      redCommit: head,
      run: 7,
      attempt: 2,
      pullRequest: 1202,
      revertPullRequest: 1300,
    });
    expect(marker(work).search).toBeUndefined();
  });

  it("names a commit that failed before the ones below it passed, with its own run", async () => {
    const { work, git, commits, hub } = await redHead([
      { number: 1201 },
      { number: 1202 },
      { number: 1203 },
      { number: 1204 },
    ]);
    const [, first, second, , head] = commits;
    expect(markHead(work, hub, head).started).toEqual({ action: "claim", commit: second });
    hub.state.ledgers["901"] = ["apps/cli/test/m1202.test.ts"];
    for (const id of [900, 901]) {
      continueSearch(context(work, hub));
      hub.finish(id, "failure");
      if (id === 900) continueSearch(context(work, hub));
    }
    expect(continueSearch(context(work, hub))).toEqual({ action: "claim", commit: first });
    expect(remoteBranch(git, second)).toBe("");
    continueSearch(context(work, hub));
    hub.finish(902, "success");
    expect(continueSearch(context(work, hub))).toEqual({
      action: "name",
      commit: second,
      revert: "opened",
    });
    expect(marker(work)).toMatchObject({
      redCommit: second,
      run: 901,
      pullRequest: 1202,
      failedFiles: ["apps/cli/test/head.test.ts", "apps/cli/test/m1202.test.ts"],
    });
    expect(remoteBranch(git, first)).toBe("");
  });

  it("only moves the marker to a named merge that brings a release preparation", async () => {
    const { work, commits, hub } = await redHead([
      { number: 1201, subject: "chore(ade): prepare release" },
      { number: 1202 },
    ]);
    const [, release, head] = commits;
    markHead(work, hub, head);
    for (const id of [900, 901]) {
      continueSearch(context(work, hub));
      hub.finish(id, "failure");
      continueSearch(context(work, hub));
    }
    expect(marker(work)).toMatchObject({
      redCommit: release,
      pullRequest: 1201,
      revertPullRequest: null,
    });
    expect(hub.state.calls.some(([command]) => command === "pr")).toBe(false);
  });

  it("refuses a marker another guard already wrote, though Git calls that push up to date", async () => {
    const { work, commits } = await mainline([{ number: 1201 }]);
    const git = gitPort(work);
    const red = {
      schemaVersion: 1,
      redCommit: commits[1],
      lastRedCommit: commits[1],
      failedFiles: [],
      failedJobs: [],
      selectFull: true,
    };
    const first = writeMainRed(git, red, null);
    const next = { ...red, cause: "unattributed" };
    // Both guards read `first` and decide the same marker; the commit is the same within a second.
    const second = writeMainRed(git, next, first);
    expect(second).not.toBe(first);
    expect(() => writeMainRed(git, next, first)).toThrow("main_guard_marker_push_rejected");
    // A guard that rewrites the marker it read, unchanged, lost no race.
    expect(() => writeMainRed(git, next, second)).not.toThrow();
  });

  it("lets one of two guards that read the same finished probe claim it, and counts it once", async () => {
    const { work, commits, hub } = await redHead([{ number: 1201 }, { number: 1202 }]);
    const [, first, head] = commits;
    markHead(work, hub, head);
    continueSearch(context(work, hub));
    hub.finish(900, "failure");
    // The second probe is dispatched but not listed yet when the losing guard reads again.
    hub.state.deferRuns = true;
    let raced = null;
    const loser = {
      ...context(work, hub),
      gh: (args) => {
        if (raced === null && args[0] === "api" && args[1].endsWith("/actions/runs/900"))
          raced = continueSearch(context(work, hub));
        return hub.gh(args);
      },
    };
    // Both decide the same claim in the same second, so both write the same marker commit.
    expect(continueSearch(loser)).toEqual({ action: "none" });
    expect(raced).toEqual({ action: "claim", commit: first });
    expect(hub.probes(first)).toHaveLength(2);
    expect(marker(work).search.pending[0]).toMatchObject({
      commit: first,
      runId: null,
      failures: [{ runId: 900, runAttempt: 1 }],
    });
    expect(marker(work).redCommit).toBe(head);
    expect(hub.state.calls.some(([command]) => command === "pr")).toBe(false);
  });

  it("continues a probe that never wakes the guard at the next scheduled guard run only", async () => {
    const { work, commits, hub } = await redHead([{ number: 1201 }, { number: 1202 }]);
    const [, , head] = commits;
    markHead(work, hub, head);
    const before = hub.state.calls.length;
    // No guard ran when the probe ended; the schedule's run reads its outcome later.
    hub.finish(900, "success");
    hub.state.clock += 15 * MINUTE;
    expect(continueSearch(context(work, hub)).action).toBe("name");
    expect(marker(work).redCommit).toBe(head);
    const later = hub.state.calls.slice(before);
    expect(later.some(([command, sub]) => command === "run" && sub === "rerun")).toBe(false);
  });

  it("does nothing without a pending search", async () => {
    const { work, commits } = await mainline([{ number: 1201 }]);
    const hub = github({});
    expect(continueSearch(context(work, hub))).toEqual({ action: "none" });
    writeMainRed(
      gitPort(work),
      {
        schemaVersion: 1,
        redCommit: commits[1],
        lastRedCommit: commits[1],
        failedFiles: [],
        failedJobs: [],
        selectFull: true,
      },
      null,
    );
    expect(continueSearch(context(work, hub))).toEqual({ action: "none" });
    expect(hub.state.calls).toEqual([]);
  });

  const pastLimit = (hub) => {
    hub.state.clock += PROBE_LIMIT_MS + MINUTE;
  };
  const cancelled = [["api", "--method", "POST", "repos/o/r/actions/runs/900/cancel"]];
  // Each with the cancellations it asks for: only a probe still running is cancelled.
  const unattributedCases = [
    ["a cancelled probe", (hub) => hub.finish(900, "cancelled"), []],
    [
      "a probe whose plan fails",
      (hub) =>
        hub.finish(900, "failure", [
          { name: "Plan", conclusion: "failure", steps: [{ name: "Plan", conclusion: "failure" }] },
        ]),
      [],
    ],
    ["a probe not finished 90 minutes after its dispatch", pastLimit, cancelled],
  ];
  for (const [label, end, cancels] of unattributedCases)
    it(`marks the head unattributed, with the full suite and no revert, after ${label}`, async () => {
      const { work, git, commits, hub } = await redHead([{ number: 1201 }, { number: 1202 }]);
      const [, first, head] = commits;
      markHead(work, hub, head);
      continueSearch(context(work, hub));
      end(hub);
      expect(continueSearch(context(work, hub))).toEqual({ action: "unattributed" });
      expect(marker(work)).toMatchObject({
        redCommit: head,
        selectFull: true,
        cause: "unattributed",
        revertPullRequest: null,
      });
      expect(marker(work).search).toBeUndefined();
      expect(remoteBranch(git, first)).toBe("");
      expect(hub.state.calls.some(([command]) => command === "pr")).toBe(false);
      expect(hub.cancels()).toEqual(cancels);
    });

  it("keeps the search ended unattributed when the overdue probe cannot be cancelled", async () => {
    const { work, commits, hub } = await redHead([{ number: 1201 }, { number: 1202 }]);
    const [, , head] = commits;
    markHead(work, hub, head);
    continueSearch(context(work, hub));
    pastLimit(hub);
    hub.state.cancelFails = true;
    expect(continueSearch(context(work, hub))).toEqual({ action: "unattributed" });
    expect(hub.cancels()).toEqual(cancelled);
    expect(marker(work)).toMatchObject({ redCommit: head, cause: "unattributed" });
    expect(marker(work).search).toBeUndefined();
    // The next guard run finds nothing left, and asks for nothing more.
    expect(continueSearch(context(work, hub))).toEqual({ action: "none" });
    expect(hub.cancels()).toHaveLength(1);
  });

  it("marks the head unattributed when the probe cannot be dispatched", async () => {
    const { work, commits, hub } = await redHead([{ number: 1201 }, { number: 1202 }]);
    const [, , head] = commits;
    hub.state.dispatchFails = true;
    expect(markHead(work, hub, head).started).toEqual({ action: "unattributed" });
    expect(marker(work)).toMatchObject({
      redCommit: head,
      cause: "unattributed",
      selectFull: true,
    });
    expect(marker(work).search).toBeUndefined();
  });

  it("deletes a pending search's probe branch when a passing commit clears the mark", async () => {
    const { work, git, commits, hub } = await redHead([{ number: 1201 }, { number: 1202 }]);
    const [, first, head] = commits;
    markHead(work, hub, head);
    expect(remoteBranch(git, first)).toBe(first);
    hub.state.jobs["8"] = WHOLE;
    const action = runMainGuard({
      ...context(work, hub),
      environment: {
        GITHUB_REPOSITORY: "o/r",
        RUN_ID: "8",
        HEAD_SHA: head,
        CONCLUSION: "success",
        RUN_ATTEMPT: "1",
      },
    });
    expect(action.action).toBe("clear");
    expect(remoteBranch(git, first)).toBe("");
  });
});

describe("the guard's probe wake-up (ADR-0741, decision 3)", () => {
  const probeRun = (overrides) => ({
    path: ".github/workflows/code-quality.yml",
    event: "workflow_dispatch",
    head_branch: probeBranch(sha("1")),
    head_sha: sha("1"),
    head_repository: { full_name: "o/r" },
    status: "completed",
    conclusion: "failure",
    run_attempt: 1,
    ...overrides,
  });
  const awaited = (run, probeCommit = sha("1")) =>
    awaitGuardedRun({
      gh: () => JSON.stringify(run),
      repository: "o/r",
      runId: 900,
      probeCommit,
      sleep: async () => {},
    });

  it("accepts a dispatched run on the head pending commit's probe branch, and nothing else", async () => {
    expect(await awaited(probeRun({}))).toEqual({ probe: true });
    expect(await awaited(probeRun({ head_branch: "lervo/main-guard/probe-other" }))).toBeNull();
    expect(await awaited(probeRun({ head_sha: sha("2") }))).toBeNull();
    expect(await awaited(probeRun({ head_branch: "feature" }))).toBeNull();
    expect(await awaited(probeRun({}), null)).toBeNull();
    expect(await awaited(probeRun({}), sha("2"))).toBeNull();
  });

  it("waits for the probe run to end before the guard continues", async () => {
    const states = ["in_progress", "completed"];
    let polls = 0;
    expect(
      await awaitGuardedRun({
        gh: () => JSON.stringify(probeRun({ status: states.shift() ?? "completed" })),
        repository: "o/r",
        runId: 900,
        probeCommit: sha("1"),
        sleep: async () => void polls++,
      }),
    ).toEqual({ probe: true });
    expect(polls).toBe(1);
  });
});

describe("the guard's workflows (ADR-0741, decision 3)", () => {
  const workflow = async (name) =>
    parse(
      await readFile(resolve(import.meta.dirname, `../../../.github/workflows/${name}`), "utf8"),
    );

  it("runs the guard on a 15-minute schedule as well as after main checks", async () => {
    const guard = await workflow("main-guard.yml");
    expect(guard.on.schedule).toEqual([{ cron: "*/15 * * * *" }]);
    expect(guard.jobs.guard.if).toContain("github.event_name == 'schedule'");
    expect(guard.concurrency).toBeUndefined();
  });

  it("ends a scheduled guard before its checkout when no marker is there, and no other", async () => {
    const [look, ...rest] = (await workflow("main-guard.yml")).jobs.guard.steps;
    // Only the schedule looks; any other event leaves `absent` unset and runs every step.
    expect(look).toMatchObject({ id: "marker", if: "github.event_name == 'schedule'" });
    expect(rest.map((step) => step.name)).toEqual([
      "Check out the finished commit",
      "Set up Node",
      "Rerun, mark, revert, clear, or search",
    ]);
    for (const step of rest) expect(step.if).toBe("steps.marker.outputs.absent != 'true'");
    // The step's script, with a `git` whose ls-remote exits as given: 2 is Git's "no such ref".
    const root = await mkdtemp(resolve(tmpdir(), "lervo-main-guard-look-"));
    roots.push(root);
    await writeFile(resolve(root, "git"), '#!/bin/sh\nexit "$LS_REMOTE_EXIT"\n', { mode: 0o755 });
    const looked = async (exit) => {
      const output = resolve(root, `output-${exit}`);
      await writeFile(output, "");
      execFileSync("bash", ["-e", "-c", look.run], {
        env: {
          PATH: `${root}:${process.env.PATH}`,
          LS_REMOTE_EXIT: String(exit),
          GITHUB_OUTPUT: output,
          REPOSITORY: "o/r",
        },
      });
      return readFile(output, "utf8");
    };
    expect(await looked(2)).toBe("absent=true\n");
    expect(await looked(0)).toBe("");
    // A failed look guards as if the marker were there.
    expect(await looked(128)).toBe("");
  });

  it("wakes the guard from a probe run whatever its outcome, and only on a probe branch", async () => {
    const quality = await workflow("code-quality.yml");
    const wake = quality.jobs["wake-guard"];
    expect(wake.if).toBe(
      "${{ always() && github.event_name == 'workflow_dispatch' && startsWith(github.ref, 'refs/heads/lervo/main-guard/probe-') }}",
    );
    expect(wake.permissions).toEqual({ actions: "write" });
    expect(wake.steps.map(({ run }) => run)).toEqual([
      'gh workflow run main-guard.yml --repo "${GITHUB_REPOSITORY}" -f "run_id=${GITHUB_RUN_ID}"',
    ]);
    // It ends the run, so the guard it starts finds the run all but finished.
    expect(wake.needs).toEqual(["verification", "dispatched-status", "release-matrix"]);
    // Every job that can write Actions state is named; any other keeps the workflow's read.
    expect(quality.permissions.actions).toBe("read");
    const writers = Object.entries(quality.jobs)
      .filter(([, job]) => job.permissions?.actions === "write")
      .map(([name]) => name)
      .sort();
    // ADR-0786: the verification job, whose settle
    // step dispatches the main-moved sweep when its tested base lacks a hold's `main` commit.
    // ADR-1193: at the end of a dispatched check of `main` or of a landing it starts the landing step.
    // ADR-1033: the plan job, which cancels the older runs its run replaces.
    expect(writers).toEqual([
      "native-runtime-quarantine",
      "plan",
      "release-matrix",
      "verification",
      "wake-guard",
    ]);
    // A probe is no release verification, so it never starts the release matrix.
    expect(quality.jobs["release-matrix"].if).toContain(
      "!startsWith(github.ref, 'refs/heads/lervo/main-guard/probe-')",
    );
  });
});
