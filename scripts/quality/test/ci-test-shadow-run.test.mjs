import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  CI_TEST_HISTORY_REQUESTS_PER_RUN,
  classifyCiTestHistoryRun,
  countCiTestShadowRuns,
  downloadCiTestHistoryArtifacts,
  loadCiTestShadowHistory,
  mapBounded,
  retryCiTestHistory,
} from "../lib/ci-test-shadow-history.mjs";
import { createCiTestInputIndex } from "../lib/ci-test-shadow-index.mjs";
import { createCiTestInputSnapshot } from "../lib/ci-test-shadow-inputs.mjs";
import { readCiTestLedgerFiles } from "../lib/ci-test-ledger-read.mjs";
import { runCiTestShadow } from "../lib/ci-test-shadow-run.mjs";
import { CI_TEST_SHARD_COUNT, ciTestShardJobName } from "../lib/ci-test-shard-jobs.mjs";
import { GITHUB_API_RELEASE_RESERVE } from "../lib/github-api-budget.mjs";
import {
  SHADOW_TOOLCHAIN,
  shadowLedger,
  writeShadowLedger,
} from "./fixtures/ci-test-shadow-ledgers.mjs";

const repository = "owner/lervo";
/**
 * Shard jobs of a matrix of `count`; the last one ends with `conclusion`. `ran` lists the shards
 * whose `Run tests` step ran and so must have a ledger.
 */
const shardJobs = (conclusion = "success", ran = [], count = CI_TEST_SHARD_COUNT) =>
  Array.from({ length: count }, (_, index) => index + 1).map((shard) => ({
    name: ciTestShardJobName(shard, count),
    conclusion: shard === count ? conclusion : "success",
    started_at: "2026-11-15T11:00:00Z",
    completed_at: "2026-11-15T11:10:00Z",
    steps: ran.includes(shard) ? [{ name: "Run tests", conclusion: "success" }] : [],
  }));
const runOf = (id, overrides = {}) => ({
  id,
  path: ".github/workflows/code-quality.yml",
  status: "completed",
  event: "pull_request",
  head_branch: "feature",
  repository: { full_name: repository },
  head_repository: { full_name: repository },
  created_at: `2026-11-15T0${id % 10}:00:00Z`,
  updated_at: "2026-11-15T10:00:00Z",
  ...overrides,
});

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

// A token with every request of its hour left.
const fullBudget = () => ({ remaining: 1000, limit: 1000, reset: 0 });

describe("history loading", () => {
  const load = (request, options = {}) =>
    loadCiTestShadowHistory({
      repository,
      currentRunId: "9",
      since: 0,
      directory: tmpdir(),
      request,
      download: () => {},
      budget: fullBudget,
      running: () => 1,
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
    const incomplete = {
      complete: false,
      entries: [],
      problems: [{ run: null, code: "ci_test_history_api_budget" }],
    };
    // Unreadable, or nothing left above the reserve: not even the run list is read.
    expect(await load(request, { budget: () => null })).toEqual(incomplete);
    expect(
      await load(request, {
        budget: () => ({ remaining: GITHUB_API_RELEASE_RESERVE + 5, limit: 1000, reset: 0 }),
      }),
    ).toEqual(incomplete);
    expect(requested).toEqual([]);
    // Enough to list, not enough to load all 80 runs above the reserve.
    const remaining = GITHUB_API_RELEASE_RESERVE + 80 * CI_TEST_HISTORY_REQUESTS_PER_RUN - 1;
    expect(await load(request, { budget: () => ({ remaining, limit: 1000, reset: 0 }) })).toEqual(
      incomplete,
    );
    expect(requested).toHaveLength(1);
    // One more request of headroom loads them all.
    const enough = () => ({ remaining: remaining + 1, limit: 1000, reset: 0 });
    expect(await load(request, { budget: enough })).toEqual({
      complete: true,
      entries: [],
      problems: [],
    });
  });

  // pli_f8c11f90: on 2026-12-06 two shadows passed the gate with one reading from 16:33Z, and
  // together spent the token to its limit by 16:39Z.
  it("stops shadows that started together before they spend the release reserve", async () => {
    // One token; inspecting a run here costs its whole worst case, half of it per request.
    const runs = 80;
    const gate = runs * CI_TEST_HISTORY_REQUESTS_PER_RUN;
    let remaining = GITHUB_API_RELEASE_RESERVE + gate + 2;
    const request = (path) => {
      if (path.includes("/workflows/")) {
        remaining -= 1;
        return { workflow_runs: Array.from({ length: runs }, (_, index) => runOf(100 + index)) };
      }
      remaining -= CI_TEST_HISTORY_REQUESTS_PER_RUN / 2;
      return path.includes("/artifacts") ? { artifacts: [] } : { jobs: shardJobs() };
    };
    const budget = () => ({ remaining, limit: 1000, reset: 0 });
    const results = await Promise.all([load(request, { budget }), load(request, { budget })]);
    for (const result of results)
      expect(result).toEqual({
        complete: false,
        entries: [],
        problems: [{ run: null, code: "ci_test_history_api_budget" }],
      });
    // The gate alone let each spend 640. Each now stops while what is left still pays for three
    // batches at what the token lost per run it finished, which counts both shadows, so the reserve
    // stays whole and no more than that margin goes unused.
    const batch = 8 * CI_TEST_HISTORY_REQUESTS_PER_RUN;
    expect(remaining).toBeGreaterThanOrEqual(GITHUB_API_RELEASE_RESERVE);
    expect(remaining).toBeLessThan(GITHUB_API_RELEASE_RESERVE + 3 * 2 * batch);
  });

  it("loads shadows that count each other only when the token pays for every one of them", async () => {
    const runs = 80;
    const shadows = 4;
    const gate = runs * CI_TEST_HISTORY_REQUESTS_PER_RUN;
    // Loading also keeps back what the recheck needs: this shadow's next batch twice, and twice
    // what all four spend in one batch each.
    const batch = 8 * CI_TEST_HISTORY_REQUESTS_PER_RUN;
    const recheck = 2 * batch + 2 * shadows * batch;
    for (const [funded, complete] of [
      [(shadows - 1) * gate + recheck, false],
      [shadows * gate + recheck, true],
    ]) {
      let remaining = GITHUB_API_RELEASE_RESERVE + funded + shadows;
      const request = async (path) => {
        await null;
        if (path.includes("/workflows/")) {
          remaining -= 1;
          return { workflow_runs: Array.from({ length: runs }, (_, index) => runOf(100 + index)) };
        }
        remaining -= CI_TEST_HISTORY_REQUESTS_PER_RUN / 2;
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
        Array.from({ length: shadows }, () => load(request, { budget, running: () => shadows })),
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
    expect(await load(() => ({ workflow_runs: [] }), { running: async () => null })).toMatchObject({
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
      const lag = shadows * 8 * CI_TEST_HISTORY_REQUESTS_PER_RUN;
      let remaining = GITHUB_API_RELEASE_RESERVE + runs * CI_TEST_HISTORY_REQUESTS_PER_RUN + spare;
      const counts = [remaining];
      const request = async (path) => {
        await null;
        const listing = path.includes("/workflows/");
        remaining -= listing ? 1 : CI_TEST_HISTORY_REQUESTS_PER_RUN / 2;
        counts.push(remaining);
        if (listing)
          return { workflow_runs: Array.from({ length: runs }, (_, index) => runOf(100 + index)) };
        return path.includes("/artifacts") ? { artifacts: [] } : { jobs: shardJobs() };
      };
      const budget = () => ({
        remaining: counts.find((count) => count - remaining <= lag),
        limit: 5000,
        reset: 0,
      });
      const results = await Promise.all(
        Array.from({ length: shadows }, () => load(request, { budget })),
      );
      for (const result of results)
        expect(result.problems).toEqual([{ run: null, code: "ci_test_history_api_budget" }]);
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
      let remaining = GITHUB_API_RELEASE_RESERVE + runs * CI_TEST_HISTORY_REQUESTS_PER_RUN + spare;
      let first;
      const request = async (path) => {
        const run = /runs\/(\d+)\//u.exec(path)?.[1];
        first ??= run;
        for (let tick = run && run !== first ? 20 : 1; tick > 0; tick -= 1) await null;
        remaining -= (run ? CI_TEST_HISTORY_REQUESTS_PER_RUN / 2 : 1) + other;
        if (!run)
          return { workflow_runs: Array.from({ length: runs }, (_, index) => runOf(100 + index)) };
        return path.includes("/artifacts") ? { artifacts: [] } : { jobs: shardJobs() };
      };
      const budget = () => ({ remaining, limit: 5000, reset: 0 });
      const result = await load(request, { budget });
      if (!result.complete)
        expect(result.problems).toEqual([{ run: null, code: "ci_test_history_api_budget" }]);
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
      let remaining = GITHUB_API_RELEASE_RESERVE + runs * CI_TEST_HISTORY_REQUESTS_PER_RUN + spare;
      const request = async (path) => {
        await null;
        const run = /runs\/\d+\//u.test(path);
        remaining -= (run ? CI_TEST_HISTORY_REQUESTS_PER_RUN / 2 : 1) + other;
        if (!run)
          return { workflow_runs: Array.from({ length: runs }, (_, index) => runOf(100 + index)) };
        return path.includes("/artifacts") ? { artifacts: [] } : { jobs: shardJobs() };
      };
      const budget = () => ({ remaining, limit: 5000, reset: 0 });
      await Promise.all([load(request, { budget }), load(request, { budget })]);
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
    expect(await load(request, { budget, download })).toEqual({
      complete: false,
      entries: [],
      problems: [{ run: null, code: "ci_test_history_api_budget" }],
    });
    // The first batch of 8 leaves 119 above the reserve, less than 16 runs in flight could cost.
    expect(downloads).toBe(8);
  });

  // The reading decides, not a limit assumed for the token: the 249 Code quality runs of
  // 2026-12-04's window need 1,992 requests, which a reading of 1,000 cannot pay and a reading of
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
      if (!loads)
        expect(result.problems).toEqual([{ run: null, code: "ci_test_history_api_budget" }]);
    },
  );

  it("fails closed when the run list cannot be read or has more pages than allowed", async () => {
    expect(
      await load(() => {
        throw new Error("rate limited");
      }),
    ).toEqual({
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
    expect(await load(request)).toEqual({ complete: true, entries: [], problems: [] });
  });

  it("downloads nothing once any run of the window lacks a ledger", async () => {
    const downloaded = [];
    const request = (path) => {
      if (path.includes("/workflows/")) return { workflow_runs: [runOf(5), runOf(4)] };
      if (path.includes("/artifacts")) return { artifacts: [{ name: "lervo-ci-test-ledger-1" }] };
      // Run 5 ran the tests of shard 2 but published no ledger for it.
      return { jobs: shardJobs("success", path.includes("/runs/5/") ? [1, 2] : [1]) };
    };
    expect(await load(request, { download: ({ runId }) => downloaded.push(runId) })).toEqual({
      complete: false,
      entries: [],
      problems: [{ run: "5", code: "ci_test_history_ledger_missing" }],
    });
    expect(downloaded).toEqual([]);
  });
});

describe("history fetching", () => {
  it("keeps input order with at most the limit in flight", async () => {
    let running = 0;
    let peak = 0;
    const results = await mapBounded([5, 1, 4, 2, 3], 2, async (value) => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((done) => setTimeout(done, value));
      running -= 1;
      return value * 10;
    });
    expect(results).toEqual([50, 10, 40, 20, 30]);
    expect(peak).toBe(2);
  });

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

describe("shadow comparison", () => {
  let root;
  let revision;
  beforeEach(async () => {
    root = await mkdtemp(resolve(tmpdir(), "lervo-ci-shadow-run-"));
    for (const [path, content] of [
      ["a.test.ts", "a\n"],
      ["b.test.ts", "b\n"],
      ["src/a.ts", "a\n"],
      ["src/b.ts", "b\n"],
    ]) {
      await mkdir(resolve(root, "src"), { recursive: true });
      await writeFile(resolve(root, path), content);
    }
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    git("init", "-q");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "fixture");
    revision = git("rev-parse", "HEAD");
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const files = (result = {}) => [
    { file: "a.test.ts", inputs: ["src/a.ts"], result: result.a },
    { file: "b.test.ts", inputs: ["src/b.ts"], result: result.b },
  ];

  /** Runs the shadow comparison with run 8 as trusted history and `extra` runs beside it. */
  async function compare({ extra = [], failDownload = [] } = {}) {
    const current = `${root}-current`;
    const output = `${current}-output`;
    await writeShadowLedger(
      current,
      shadowLedger({
        runId: "9",
        revision,
        observedAt: "2026-11-15T11:10:00Z",
        files: files({ b: "failed" }),
      }),
    );
    const earlier = shadowLedger({
      runId: "8",
      revision: "e".repeat(40),
      observedAt: "2026-11-15T09:00:00Z",
      files: files(),
    });
    const index = createCiTestInputIndex({
      run: { id: "8", revision: "e".repeat(40) },
      files: readCiTestLedgerFiles(earlier),
      snapshot: createCiTestInputSnapshot(root),
    });
    const ledgerOnly = { artifacts: [{ name: "lervo-ci-test-ledger-1" }] };
    const responses = new Map([
      [`repos/${repository}/actions/runs/9`, { run_started_at: "2026-11-15T11:00:00Z" }],
      [
        `repos/${repository}/actions/runs?status=in_progress&per_page=100`,
        { workflow_runs: [runOf(9), runOf(5, { path: ".github/workflows/ade.yml" })] },
      ],
      [`repos/${repository}/actions/runs/9/jobs?filter=latest&per_page=100`, { jobs: shardJobs() }],
      [
        `repos/${repository}/actions/runs/8/artifacts?per_page=100`,
        { artifacts: [{ name: "lervo-ci-test-ledger-1" }, { name: "lervo-ci-test-input-index" }] },
      ],
      [
        `repos/${repository}/actions/runs/8/jobs?filter=latest&per_page=100`,
        { jobs: shardJobs("success", [1]) },
      ],
      [`repos/${repository}/actions/runs/7/artifacts?per_page=100`, ledgerOnly],
      [
        `repos/${repository}/actions/runs/7/jobs?filter=latest&per_page=100`,
        { jobs: shardJobs("success", [1]) },
      ],
      // Run 6 ran the tests of shard 2 but published no ledger for it.
      [`repos/${repository}/actions/runs/6/artifacts?per_page=100`, ledgerOnly],
      [
        `repos/${repository}/actions/runs/6/jobs?filter=latest&per_page=100`,
        { jobs: shardJobs("success", [1, 2]) },
      ],
    ]);
    const request = (path) => {
      if (path.startsWith(`repos/${repository}/actions/workflows/code-quality.yml/runs?`))
        return { workflow_runs: [runOf(9), runOf(8), ...extra.map((id) => runOf(id))] };
      if (!responses.has(path)) throw new Error(`unexpected ${path}`);
      return responses.get(path);
    };
    const download = async ({ runId, directory }) => {
      if (failDownload.includes(runId)) throw new Error("network");
      await writeShadowLedger(directory, {
        ...earlier,
        run: { ...earlier.run, id: String(runId) },
      });
      await mkdir(resolve(directory, "lervo-ci-test-input-index"), { recursive: true });
      await writeFile(
        resolve(directory, "lervo-ci-test-input-index/input-index.json"),
        JSON.stringify({ ...index, run: { ...index.run, id: String(runId) } }),
      );
    };
    const logged = [];
    try {
      const { report } = await runCiTestShadow({
        repositoryRoot: root,
        repository,
        ledgerDirectory: current,
        outputDirectory: output,
        request,
        download,
        budget: fullBudget,
        log: (line) => logged.push(line),
      });
      const written = JSON.parse(await readFile(resolve(output, "index/input-index.json"), "utf8"));
      return { report, logged, written };
    } finally {
      await rm(current, { recursive: true, force: true });
      await rm(output, { recursive: true, force: true });
    }
  }

  it("indexes this run, predicts from trusted history and lists a false reuse loudly", async () => {
    const { report, logged, written } = await compare();
    expect(report.summary).toEqual({
      files: 2,
      predictedReuse: 2,
      reuseRate: 1,
      falseReuses: 1,
      unverified: 0,
    });
    expect(report.falseReuses.map(({ file, fromRun }) => [file, fromRun])).toEqual([
      ["b.test.ts", "8"],
    ]);
    expect(logged).toEqual([
      expect.stringMatching(/^::error title=False test reuse::b\.test\.ts would reuse run 8/u),
    ]);
    expect(report.history).toEqual({
      complete: true,
      runs: [
        {
          id: "8",
          event: "pull_request",
          branch: "feature",
          trusted: true,
          availableAt: Date.parse("2026-11-15T10:00:00Z"),
          index: true,
        },
      ],
      problems: [],
    });
    expect(written).toMatchObject({ run: { id: "9", revision } });
    expect(report.toolchainDigests).toEqual([SHADOW_TOOLCHAIN]);
    // This run's jobs are `Tests (shard <n>/CI_TEST_SHARD_COUNT)`; each took 600 seconds.
    expect(report.shards.map(({ index, jobSeconds }) => [index, jobSeconds])).toEqual([[1, 600]]);
    expect(Object.keys(written.inputs)).toEqual([
      "a.test.ts",
      "b.test.ts",
      "package.json",
      "src/a.ts",
      "src/b.ts",
      "src/package.json",
    ]);
  });

  // r4 of the 2026-11-15 review: a run that failed to load may hold the failure that revokes reuse.
  it("r4: reruns every file when a run of the window fails to load or lacks a ledger", async () => {
    const failed = await compare({ extra: [7], failDownload: [7] });
    expect(failed.report.summary.predictedReuse).toBe(0);
    expect(failed.report.history).toMatchObject({
      complete: false,
      problems: [{ run: "7", code: "ci_test_history_unavailable" }],
    });
    expect(failed.report.rerunReasons.map(({ reason }) => reason)).toEqual(["history_incomplete"]);
    const missing = await compare({ extra: [6] });
    expect(missing.report.history.problems).toEqual([
      { run: "6", code: "ci_test_history_ledger_missing" },
    ]);
    expect(missing.report.summary.predictedReuse).toBe(0);
  });

  it("refuses ledgers recorded for another revision before writing anything", async () => {
    const current = `${root}-other`;
    await writeShadowLedger(
      current,
      shadowLedger({
        runId: "9",
        revision: "f".repeat(40),
        observedAt: "2026-11-15T11:10:00Z",
        files: files(),
      }),
    );
    await expect(
      runCiTestShadow({
        repositoryRoot: root,
        repository,
        ledgerDirectory: current,
        outputDirectory: `${current}-output`,
        request: () => ({}),
        download: () => {},
        budget: fullBudget,
      }),
    ).rejects.toThrow("ci_test_shadow_revision_mismatch");
    await rm(current, { recursive: true, force: true });
  });
});
