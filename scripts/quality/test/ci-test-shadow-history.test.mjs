import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  countCiTestShadowRuns,
  downloadCiTestHistoryArtifacts,
  retryCiTestHistory,
} from "../lib/ci-test-shadow-history-github.mjs";
import {
  classifyCiTestHistoryRun,
  loadCiTestShadowHistory,
} from "../lib/ci-test-shadow-history.mjs";
import { CI_TEST_SHARD_COUNT } from "../lib/ci-test-shard-jobs.mjs";
import { GITHUB_API_RELEASE_RESERVE } from "../lib/github-api-budget.mjs";
import { fullBudget, repository, runOf, shardJobs } from "./fixtures/ci-test-shadow-github.mjs";

const outOfBudget = [{ run: null, code: "ci_test_history_api_budget" }];
/** The run list and the store lookup, which every shadow pays once. */
const isLookup = (path) => path.includes("/workflows/") || path.includes("/actions/artifacts?");
/**
 * One `request` per shadow of `count`, whose first read of a run waits until every shadow got that
 * far: opening the store writes files, which would otherwise let one shadow finish before the rest.
 */
function startTogether(count, request) {
  let arrived = 0;
  let release;
  const all = new Promise((done) => (release = done));
  return Array.from({ length: count }, () => {
    let waiting = null;
    return async (path) => {
      if (!isLookup(path)) {
        if (waiting === null && (arrived += 1) === count) release();
        await (waiting ??= all);
      }
      return request(path);
    };
  });
}
/** Jobs, artifacts, the download's own listing, one ledger per shard and the index. */
const requestsPerRun = CI_TEST_SHARD_COUNT + 4;
/** Runs each shadow here reads at once. */
const concurrency = 8;

describe("history trust", () => {
  it.each([
    [
      "a push to main that succeeded",
      runOf(1, { event: "push", head_branch: "main", conclusion: "success" }),
      shardJobs(),
      { use: true, trusted: true },
    ],
    [
      "the daily audit of main that succeeded",
      runOf(1, { event: "schedule", head_branch: "main", conclusion: "success" }),
      shardJobs(),
      { use: true, trusted: true },
    ],
    [
      "a dispatched check of main that succeeded (ADR-1192)",
      runOf(1, { event: "workflow_dispatch", head_branch: "main", conclusion: "success" }),
      shardJobs(),
      { use: true, trusted: true },
    ],
    [
      "a release candidate's own run",
      runOf(1, {
        event: "workflow_dispatch",
        head_branch: "lervo/release-cli",
        conclusion: "success",
      }),
      shardJobs(),
      { use: true, trusted: false },
    ],
    // A1: a superseded main run is cancelled with partial ledgers; a failed shard is no proof.
    [
      "a cancelled push to main",
      runOf(1, { event: "push", head_branch: "main", conclusion: "cancelled" }),
      shardJobs("cancelled"),
      { use: true, trusted: false },
    ],
    [
      "a push to main with a failed shard",
      runOf(1, { event: "push", head_branch: "main", conclusion: "failure" }),
      shardJobs("failure"),
      { use: true, trusted: false },
    ],
    [
      "a successful push to main whose shard jobs are missing",
      runOf(1, { event: "push", head_branch: "main", conclusion: "success" }),
      [],
      { use: true, trusted: false },
    ],
    ["a pull request whose shards all passed", runOf(1), shardJobs(), { use: true, trusted: true }],
    // The window holds runs from before a shard count change; each is judged by its own matrix.
    [
      "a push to main from the four-shard matrix that succeeded",
      runOf(1, { event: "push", head_branch: "main", conclusion: "success" }),
      shardJobs("success", [], 4),
      { use: true, trusted: true },
    ],
    [
      "a pull request whose shards name two matrices",
      runOf(1),
      [...shardJobs("success", [], 4), ...shardJobs()],
      { use: true, trusted: false },
    ],
    [
      "a pull request missing its last shard",
      runOf(1),
      shardJobs().slice(0, -1),
      { use: true, trusted: false },
    ],
    [
      "a pull request with a failed shard",
      runOf(1),
      shardJobs("failure"),
      { use: true, trusted: false },
    ],
    [
      "a dispatched candidate",
      runOf(1, { event: "workflow_dispatch", head_branch: "lervo/release-cli" }),
      shardJobs(),
      { use: true, trusted: false },
    ],
    [
      "a fork pull request",
      runOf(1, { head_repository: { full_name: "fork/lervo" } }),
      shardJobs(),
      { use: false },
    ],
    [
      "another workflow",
      runOf(1, { path: ".github/workflows/other.yml" }),
      shardJobs(),
      { use: false },
    ],
    ["an unfinished run", runOf(1, { status: "in_progress" }), shardJobs(), { use: false }],
  ])("classifies %s", (_name, run, jobs, expected) => {
    expect(classifyCiTestHistoryRun({ run, jobs, repository })).toEqual(expected);
  });
});

describe("history loading", () => {
  let root;
  let loads = 0;
  beforeEach(async () => {
    root = await mkdtemp(resolve(tmpdir(), "lervo-ci-shadow-history-"));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const load = (request, options = {}) =>
    loadCiTestShadowHistory({
      repository,
      currentRunId: "9",
      event: "pull_request",
      branch: "feature",
      since: 0,
      directory: resolve(root, `history-${(loads += 1)}`),
      request,
      download: () => {},
      budget: fullBudget,
      running: () => 1,
      concurrency,
      ...options,
    });

  it("leaves the release reserve unspent and says the history is incomplete", async () => {
    const requested = [];
    const request = (path) => {
      requested.push(path);
      if (path.includes("/workflows/"))
        return { workflow_runs: Array.from({ length: 80 }, (_, index) => runOf(100 + index)) };
      if (path.includes("/artifacts")) return { artifacts: [] };
      return { jobs: shardJobs() };
    };
    // Unreadable, or nothing left above the reserve: not even the run list is read.
    for (const reading of [
      null,
      { remaining: GITHUB_API_RELEASE_RESERVE + 5, limit: 1000, reset: 0 },
    ])
      expect(await load(request, { budget: () => reading })).toEqual({
        complete: false,
        entries: [],
        problems: outOfBudget,
        reads: { listed: null, store: null, stored: 0, read: 0, deferred: null, requests: 0 },
      });
    expect(requested).toEqual([]);
    // One request short of all 80 runs above the reserve: the last one waits for a later shadow.
    const remaining = GITHUB_API_RELEASE_RESERVE + 80 * requestsPerRun - 1;
    expect(
      await load(request, { budget: () => ({ remaining, limit: 1000, reset: 0 }) }),
    ).toMatchObject({
      complete: false,
      problems: outOfBudget,
      reads: { listed: 80, read: 79, deferred: 1 },
    });
    // One more request of headroom loads them all.
    const enough = () => ({ remaining: remaining + 1, limit: 1000, reset: 0 });
    expect(await load(request, { budget: enough })).toMatchObject({
      complete: true,
      problems: [],
      reads: { listed: 80, read: 80, deferred: 0 },
    });
  });

  // Ten pages of runs, the runs in progress, the store lookup and the store's download cost 14.
  it("reads no run list when finding the runs and the store could reach the reserve", async () => {
    const lookup = async (spare) => {
      let requests = 0;
      const request = (path) => {
        requests += 1;
        return path.includes("/workflows/") ? { workflow_runs: [] } : { artifacts: [] };
      };
      const remaining = GITHUB_API_RELEASE_RESERVE + spare;
      await load(request, { budget: () => ({ remaining, limit: 1000, reset: 0 }) });
      return requests;
    };
    expect(await lookup(13)).toBe(0);
    expect(await lookup(14)).toBeGreaterThan(0);
  });

  // pli_f8c11f90: on 2026-12-06 two shadows passed the gate with one reading from 16:33Z, and
  // together spent the token to its limit by 16:39Z.
  it("stops shadows that started together before they spend the release reserve", async () => {
    // One token; inspecting a run here costs its whole worst case, half of it per request.
    const runs = 80;
    const gate = runs * requestsPerRun;
    let remaining = GITHUB_API_RELEASE_RESERVE + gate + 4;
    const request = (path) => {
      remaining -= isLookup(path) ? 1 : requestsPerRun / 2;
      if (path.includes("/workflows/"))
        return { workflow_runs: Array.from({ length: runs }, (_, index) => runOf(100 + index)) };
      return path.includes("/artifacts") ? { artifacts: [] } : { jobs: shardJobs() };
    };
    const budget = () => ({ remaining, limit: 1000, reset: 0 });
    const results = await Promise.all(
      startTogether(2, request).map((shadow) => load(shadow, { budget })),
    );
    for (const result of results)
      expect(result).toMatchObject({ complete: false, problems: outOfBudget });
    // The gate alone let each spend 640. Each now stops while what is left still pays for three
    // batches at what the token lost per run it finished, which counts both shadows, so the reserve
    // stays whole and no more than that margin goes unused.
    const batch = concurrency * requestsPerRun;
    expect(remaining).toBeGreaterThanOrEqual(GITHUB_API_RELEASE_RESERVE);
    expect(remaining).toBeLessThan(GITHUB_API_RELEASE_RESERVE + 3 * 2 * batch);
  });

  it("loads shadows that count each other only when the token pays for every one of them", async () => {
    const runs = 80;
    const shadows = 4;
    const gate = runs * requestsPerRun;
    // Loading also keeps back what the recheck needs: this shadow's next batch twice, and twice
    // what all four spend in one batch each.
    const batch = concurrency * requestsPerRun;
    const recheck = 2 * batch + 2 * shadows * batch;
    for (const [funded, complete] of [
      [(shadows - 1) * gate + recheck, false],
      [shadows * gate + recheck, true],
    ]) {
      let remaining = GITHUB_API_RELEASE_RESERVE + funded + 2 * shadows;
      const request = async (path) => {
        await null;
        remaining -= isLookup(path) ? 1 : requestsPerRun / 2;
        if (path.includes("/workflows/"))
          return { workflow_runs: Array.from({ length: runs }, (_, index) => runOf(100 + index)) };
        return path.includes("/artifacts") ? { artifacts: [] } : { jobs: shardJobs() };
      };
      // Every shadow reads the count from before any of them started.
      const start = remaining;
      const budget = () => ({
        remaining: Math.min(remaining + 3 * shadows, start),
        limit: 5000,
        reset: 0,
      });
      const results = await Promise.all(
        startTogether(shadows, request).map((shadow) =>
          load(shadow, { budget, running: () => shadows }),
        ),
      );
      expect(results.map((result) => result.complete)).toEqual(Array(shadows).fill(complete));
      expect(remaining).toBeGreaterThanOrEqual(GITHUB_API_RELEASE_RESERVE);
    }
  });

  it("counts the runs in progress that can load a history, or says the count is unknown", async () => {
    const count = (runs) =>
      countCiTestShadowRuns({ repository, request: () => ({ workflow_runs: runs }) });
    expect(
      await count([
        runOf(1),
        runOf(2, { path: ".github/workflows/code-quality-base-change.yml" }),
        runOf(3, { path: ".github/workflows/ade.yml" }),
      ]),
    ).toBe(2);
    expect(await count(Array.from({ length: 100 }, (_, index) => runOf(index)))).toBeNull();
    await expect(count(undefined)).rejects.toThrow("ci_test_history_unavailable");
    expect(
      await load(() => ({ workflow_runs: [runOf(4)], artifacts: [] }), {
        running: async () => null,
      }),
    ).toMatchObject({
      complete: false,
      problems: [{ code: "ci_test_history_api_budget" }],
    });
  });

  // Bora on #1342: `gh api rate_limit` takes hundreds of milliseconds while other jobs keep
  // spending, so a shadow acts on a count that is already old. Here four shadows share one token,
  // none counted the others, and each reading is as old as one batch of every shadow. A reading
  // that paid for one batch instead of three would spend into the reserve at every spare below.
  it.each([2, 50, 120, 200, 300])(
    "keeps the reserve when four shadows act on a count one batch old, %i to spare",
    async (spare) => {
      const runs = 80;
      const shadows = 4;
      const lag = shadows * concurrency * requestsPerRun;
      let remaining = GITHUB_API_RELEASE_RESERVE + runs * requestsPerRun + spare;
      const counts = [remaining];
      const request = async (path) => {
        await null;
        remaining -= isLookup(path) ? 1 : requestsPerRun / 2;
        counts.push(remaining);
        if (path.includes("/workflows/"))
          return { workflow_runs: Array.from({ length: runs }, (_, index) => runOf(100 + index)) };
        return path.includes("/artifacts") ? { artifacts: [] } : { jobs: shardJobs() };
      };
      const budget = () => ({
        remaining: counts.find((count) => count - remaining <= lag),
        limit: 5000,
        reset: 0,
      });
      const results = await Promise.all(
        startTogether(shadows, request).map((shadow) => load(shadow, { budget })),
      );
      for (const result of results) expect(result.problems).toEqual(outOfBudget);
      expect(remaining).toBeGreaterThanOrEqual(GITHUB_API_RELEASE_RESERVE);
    },
  );

  // A batch whose first run answers at once is read again before the others spend. Estimating what
  // other work spends from that short interval let the last batch of 16 runs spend up to 80
  // below the reserve while other work spent at half the shadow's pace.
  it.each([
    [1, 32],
    [2, 39],
    [2, 66],
    [4, 53],
    [4, 132],
  ])(
    "keeps the reserve when a batch's first run answers first and other work spends %i per request, %i to spare",
    async (other, spare) => {
      const runs = 16;
      let remaining = GITHUB_API_RELEASE_RESERVE + runs * requestsPerRun + spare;
      let first;
      const request = async (path) => {
        const run = /runs\/(\d+)\//u.exec(path)?.[1];
        first ??= run;
        for (let tick = run && run !== first ? 20 : 1; tick > 0; tick -= 1) await null;
        remaining -= (run ? requestsPerRun / 2 : 1) + other;
        if (path.includes("/workflows/"))
          return { workflow_runs: Array.from({ length: runs }, (_, index) => runOf(100 + index)) };
        return path.includes("/artifacts") ? { artifacts: [] } : { jobs: shardJobs() };
      };
      const budget = () => ({ remaining, limit: 5000, reset: 0 });
      const result = await load(request, { budget });
      if (!result.complete) expect(result.problems).toEqual(outOfBudget);
      expect(remaining).toBeGreaterThanOrEqual(GITHUB_API_RELEASE_RESERVE);
    },
  );

  // Two shadows that miss each other in the count, and other work besides, spend one and a half
  // times one shadow's pace. A reading then pays for three batches at what the token lost per
  // finished run: with two, or with nothing paid before any run finished, up to 64 below the reserve.
  it.each([
    [1, 4],
    [1, 35],
    [2, 6],
    [2, 40],
    [2, 69],
  ])(
    "keeps the reserve when a shadow the count missed and other work spending %i per request share the token, %i to spare",
    async (other, spare) => {
      const runs = 16;
      let remaining = GITHUB_API_RELEASE_RESERVE + runs * requestsPerRun + spare;
      const request = async (path) => {
        await null;
        const run = /runs\/\d+\//u.test(path);
        remaining -= (run ? requestsPerRun / 2 : 1) + other;
        if (path.includes("/workflows/"))
          return { workflow_runs: Array.from({ length: runs }, (_, index) => runOf(100 + index)) };
        return path.includes("/artifacts") ? { artifacts: [] } : { jobs: shardJobs() };
      };
      const budget = () => ({ remaining, limit: 5000, reset: 0 });
      await Promise.all(startTogether(2, request).map((shadow) => load(shadow, { budget })));
      expect(remaining).toBeGreaterThanOrEqual(GITHUB_API_RELEASE_RESERVE);
    },
  );

  it("stops downloading when other work spends the token meanwhile", async () => {
    let remaining = GITHUB_API_RELEASE_RESERVE + 1000;
    const request = (path) => {
      remaining -= 1;
      if (path.includes("/workflows/"))
        return { workflow_runs: Array.from({ length: 40 }, (_, index) => runOf(100 + index)) };
      return path.includes("/artifacts")
        ? { artifacts: [{ name: "lervo-ci-test-ledger-1", expired: false }] }
        : { jobs: shardJobs() };
    };
    let downloads = 0;
    // Each download comes with 100 requests of other workflows on the same token.
    const download = () => {
      downloads += 1;
      remaining -= 100;
    };
    // The hour resets right after the refusal. The runs skipped meanwhile stay missing, so loading
    // must not resume and call the history complete.
    const budget = () => {
      const reading = { remaining, limit: 1000, reset: 0 };
      if (remaining < GITHUB_API_RELEASE_RESERVE + 128)
        remaining = GITHUB_API_RELEASE_RESERVE + 1000;
      return reading;
    };
    const result = await load(request, { budget, download });
    expect(result.problems[0]).toEqual(outOfBudget[0]);
    expect(result).toMatchObject({
      complete: false,
      reads: { listed: 40, read: concurrency, deferred: 40 - concurrency },
    });
    // The first batch of 8 leaves 119 above the reserve, less than 16 runs in flight could cost.
    expect(downloads).toBe(concurrency);
  });

  // The reading decides, not a limit assumed for the token: the 249 Code quality runs of
  // 2026-12-04's window need 2,490 requests, which a reading of 1,000 cannot pay and a reading of
  // 4,010, like the one on 2026-12-06 at 16:33Z, can. A second run in progress doubles the need.
  it.each([
    [1000, 1, false],
    [4010, 1, true],
    [4010, 2, false],
  ])(
    "with %i left and %i run in progress, loads 2026-12-04's window: %s",
    async (left, running, loads) => {
      const pages = [];
      const request = (path) => {
        if (!path.includes("/workflows/")) return { artifacts: [], jobs: shardJobs() };
        pages.push(path);
        const page = Number(new URL(`https://x/${path}`).searchParams.get("page"));
        const runs = Array.from({ length: 249 }, (_, index) => runOf(1000 + index));
        return { workflow_runs: runs.slice((page - 1) * 100, page * 100) };
      };
      const budget = () => ({ remaining: left, limit: 5000, reset: 0 });
      const result = await load(request, { budget, running: () => running });
      expect(pages).toHaveLength(3);
      expect(result.complete).toBe(loads);
      if (!loads) expect(result.problems).toEqual(outOfBudget);
    },
  );

  it("fails closed when the run list cannot be read or has more pages than allowed", async () => {
    expect(
      await load(() => {
        throw new Error("rate limited");
      }),
    ).toMatchObject({
      complete: false,
      entries: [],
      problems: [{ run: null, code: "ci_test_history_unavailable" }],
    });
    const full = Array.from({ length: 100 }, (_, index) => runOf(1000 + index, { path: "other" }));
    expect(await load(() => ({ workflow_runs: full }), { maximumPages: 2 })).toMatchObject({
      complete: false,
      problems: [{ code: "ci_test_history_too_many_runs" }],
    });
  });

  it("skips forks and runs that executed no tests, and stays complete", async () => {
    const request = (path) => {
      if (path.includes("/workflows/"))
        return {
          workflow_runs: [runOf(5, { head_repository: { full_name: "fork/lervo" } }), runOf(4)],
        };
      if (path.includes("/artifacts")) return { artifacts: [] };
      return { jobs: shardJobs() };
    };
    expect(await load(request)).toMatchObject({ complete: true, entries: [], problems: [] });
  });
});

describe("history fetching", () => {
  it("retries a server error or rate limit, but not other failures", async () => {
    const waits = [];
    const wait = async (milliseconds) => waits.push(milliseconds);
    const failing = (messages) => {
      let calls = 0;
      return async () => {
        calls += 1;
        if (calls <= messages.length)
          throw Object.assign(new Error("gh"), { stderr: messages[calls - 1] });
        return calls;
      };
    };
    expect(
      await retryCiTestHistory(failing(["gh: Server Error (HTTP 502)", "HTTP 429"]), {
        delays: [1, 2],
        wait,
      }),
    ).toBe(3);
    expect(waits).toEqual([1, 2]);
    await expect(
      retryCiTestHistory(failing(["gh: Not Found (HTTP 404)"]), { delays: [1], wait }),
    ).rejects.toThrow("gh");
    await expect(
      retryCiTestHistory(failing(["HTTP 503", "HTTP 503"]), { delays: [1], wait }),
    ).rejects.toThrow("gh");
  });

  // `gh run download` refuses to overwrite, so a retry must not see a partial earlier attempt.
  it("starts each download attempt from an empty directory", async () => {
    const directory = await mkdtemp(resolve(tmpdir(), "lervo-ci-shadow-download-"));
    const seen = [];
    let attempts = 0;
    const exec = async (_command, args) => {
      attempts += 1;
      const target = args[args.indexOf("-D") + 1];
      await mkdir(target, { recursive: true });
      seen.push((await readdir(target)).sort());
      await writeFile(resolve(target, `partial-${attempts}`), "x");
      if (attempts === 1) throw Object.assign(new Error("gh"), { stderr: "HTTP 502" });
    };
    try {
      await downloadCiTestHistoryArtifacts({
        repository,
        runId: 8,
        names: ["lervo-ci-test-ledger-1"],
        directory,
        exec,
        retry: { delays: [1], wait: async () => {} },
      });
      expect(seen).toEqual([[], []]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
