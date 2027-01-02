// The time watch over a real repository: what grew is named with the pull request that came with it.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { gitIn } from "../lib/ci-git-commits.mjs";
import { causesOfJob, causesOfSuite, mergedBetween } from "../lib/ci-time-causes.mjs";
import { sweepTimes } from "../lib/ci-time-sweep.mjs";
import { timeReport } from "../lib/ci-time-text.mjs";

const HOUR_MS = 3_600_000;
const FILES = Array.from({ length: 60 }, (_, index) => `test/file-${index}.test.ts`);
const [SLOW] = FILES;

let root;
let git;
/** The whole runs of `main` and the times of their files. */
let history;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "lervo-ci-time-test-"));
  git = gitIn(root);
  git(["init", "--quiet", "--initial-branch=main"]);
  git(["config", "user.name", "Test"]);
  git(["config", "user.email", "test@lervo.invalid"]);
  git(["commit", "--quiet", "--allow-empty", "--message", "start"]);
  history = [];
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function commit(path, text = path) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
  git(["add", "."]);
  git(["commit", "--quiet", "--message", `change ${path}`]);
}

/** Merges a pull request that changes `paths`, as a landing and GitHub both write it. */
async function merge(number, branch, paths) {
  git(["switch", "--quiet", "--create", branch]);
  for (const path of paths) await commit(path);
  git(["switch", "--quiet", "main"]);
  const subject = `Merge pull request #${number} from owner/${branch}`;
  git(["merge", "--quiet", "--no-ff", "-m", subject, "-m", `fix: what ${branch} does`, branch]);
}

/** A whole run of the newest commit, in which every file takes ten seconds, save what `times` says. */
function runOnMain(times = {}) {
  const files = new Map([...FILES.map((file) => [file, 10_000]), ...Object.entries(times)]);
  history.push({ id: history.length + 1, revision: git(["rev-parse", "HEAD"]), weights: files });
}

/** One sweep over every run so far. */
const sweep = (last, { inputs = () => [], jobs = [], left = Infinity, gone = [] } = {}) => {
  let asked = 0;
  return sweepTimes({
    last,
    now: history.length * 6 * HOUR_MS,
    wholeRuns: history.map(({ id }) => ({ id })),
    readWholeRun: async (runId) => {
      const { revision, weights } = history.find(({ id }) => id === runId);
      if (weights === null) return null;
      return { revision, weights, at: new Date(runId * 6 * HOUR_MS).toISOString(), inputs };
    },
    endedRuns: jobs.map(({ id, revision }) => ({
      id,
      head_sha: revision,
      created_at: new Date(id * HOUR_MS).toISOString(),
    })),
    readJobs: async (runId) => {
      const {
        tookMs,
        waitedMs = 0,
        steps = { Work: tookMs },
      } = jobs.find(({ id }) => id === runId);
      const ended = { conclusion: "success", started_at: new Date(0).toISOString() };
      const lasting = (ms) => ({ ...ended, completed_at: new Date(ms).toISOString() });
      return [
        {
          name: "ESLint and Prettier",
          created_at: new Date(-waitedMs).toISOString(),
          ...lasting(tookMs),
          steps: Object.entries(steps).map(([name, ms]) => ({ name, ...lasting(ms) })),
        },
      ];
    },
    git: { ask: git, owner: "owner", fetched: (commit) => !gone.includes(commit) },
    mayAsk: async () => (asked += 1) <= left,
  });
};

describe("the time watch (ADR-1224)", () => {
  it("names the pull request that made one test slow, and no other", async () => {
    for (let run = 0; run < 3; run += 1) runOnMain();
    await merge(6, "ada/long-before", ["src/first.ts"]);
    for (let run = 3; run < 12; run += 1) runOnMain();
    await merge(7, "ada/quick", ["src/other.ts"]);
    await merge(8, "ada/waits-in-a-test", [SLOW]);
    for (let run = 0; run < 4; run += 1) runOnMain({ [SLOW]: 31_000 });
    await merge(9, "ada/later", ["src/later.ts"]);

    const state = await sweep(null);
    expect(state.findings).toMatchObject([
      {
        id: 1,
        kind: "slowed_file",
        subject: SLOW,
        beforeMs: 10_000,
        afterMs: 31_000,
        from: history[10].revision,
        to: history[13].revision,
        causes: [{ number: 8, branch: "ada/waits-in-a-test", why: "changed the test" }],
      },
    ]);
    expect(state.sweptAt).toBe(new Date(16 * 6 * HOUR_MS).toISOString());
    const report = timeReport(state, 0);
    expect(report).toContain(`Test file ${SLOW} takes 31.0 s, up from 10.0 s.`);
    expect(report).toContain(
      "- #8 ada/waits-in-a-test: changed the test. fix: what ada/waits-in-a-test does",
    );

    // The next sweep reads only what is new, and names nothing twice.
    runOnMain({ [SLOW]: 31_000 });
    const next = await sweep(state);
    expect(next.findings).toEqual(state.findings);
    expect(timeReport(next, state.lastFinding)).toContain("Nothing new grew.");
  });

  it("finds a source change through what the test reads, and says when it only knows the time", async () => {
    for (let run = 0; run < 12; run += 1) runOnMain();
    await merge(7, "ada/docs", ["docs/page.md"]);
    await merge(8, "ada/slow-source", ["src/slow.ts"]);
    for (let run = 0; run < 4; run += 1) runOnMain({ [SLOW]: 31_000 });
    await merge(9, "ada/after-it-was-slow", ["src/later.ts"]);
    const read = await sweep(null, {
      inputs: (file) => (file === SLOW ? [SLOW, "src/slow.ts"] : []),
    });
    expect(read.findings[0].causes).toMatchObject([{ number: 8, why: "changed a file it reads" }]);
    const unread = await sweep(null);
    expect(unread.findings[0].causes.map(({ number, why }) => [number, why])).toEqual([
      [8, "came in between"],
      [7, "came in between"],
    ]);
  });

  it("names whose files a slow growth of many small tests came from", async () => {
    const added = {};
    for (let run = 0; run < 24; run += 1) {
      if (run >= 9) {
        const file = `test/more-${run}.test.ts`;
        await merge(run, run % 3 === 0 ? `bo/part-${run}` : `ada/part-${run}`, [file]);
        added[file] = run % 3 === 0 ? 12_000 : 4_000;
      }
      runOnMain(added);
    }
    const { findings } = await sweep(null);
    expect(findings.map(({ kind }) => kind)).toEqual(["suite"]);
    const [{ causes, unnamedMs, beforeMs, afterMs, from, to }] = findings;
    expect(afterMs / beforeMs).toBeGreaterThanOrEqual(1.1);
    const order = [from, to].map((commit) =>
      history.findIndex(({ revision }) => revision === commit),
    );
    expect(order[0]).toBeGreaterThanOrEqual(0);
    expect(order[1]).toBeGreaterThan(order[0]);
    expect(causes[0]).toMatchObject({ grownMs: 12_000, why: "its test files take longer" });
    expect(causes[0].branch).toMatch(/^bo\//u);
    expect(unnamedMs).toBe(0);
  });

  it("adds up each pull request's files, largest first, and leaves out what got shorter", () => {
    const by = (number, ...paths) => ({ number, branch: `b${number}`, title: "", paths });
    const merged = [by(3, "a"), by(2, "b", "c", "a"), by(1, "d")];
    const before = { a: 1, b: 1, d: 9, e: 1 };
    const { causes, unnamedMs } = causesOfSuite(merged, before, { a: 3, b: 4, c: 5, d: 2, e: 7 });
    expect(causes.map(({ number, grownMs }) => [number, grownMs])).toEqual([
      [2, 8],
      [3, 2],
    ]);
    expect(unnamedMs).toBe(6);
  });

  it("does not blame a branch for what it took over from main", async () => {
    git(["switch", "--quiet", "--create", "ada/old"]);
    await commit("src/old.ts");
    git(["switch", "--quiet", "main"]);
    for (let run = 0; run < 12; run += 1) runOnMain();
    await merge(8, "ada/slow", [SLOW]);
    git(["switch", "--quiet", "ada/old"]);
    git(["merge", "--quiet", "--no-edit", "main"]);
    git(["switch", "--quiet", "main"]);
    // As in a landing, whose first parent has not what the branch took over.
    git(["switch", "--quiet", "--create", "side", history[0].revision]);
    const subject = "Merge pull request #9 from owner/ada/old";
    git(["merge", "--quiet", "--no-ff", "-m", subject, "ada/old"]);
    git(["switch", "--quiet", "main"]);
    git(["merge", "--quiet", "--ff-only", "side"]);
    for (let run = 0; run < 4; run += 1) runOnMain({ [SLOW]: 31_000 });
    const { findings } = await sweep(null);
    expect(findings[0].causes.map(({ number }) => number)).toEqual([8]);
  });

  it("names a slower job with what came in where its time changed", async () => {
    const jobs = [];
    const run = (tookMs) =>
      jobs.push({ id: jobs.length + 1, tookMs, revision: git(["rev-parse", "HEAD"]) });
    for (let count = 0; count < 20; count += 1) run(300_000);
    await merge(8, "ada/lint-rule", ["scripts/quality/rule.mjs"]);
    await merge(9, "ada/page", ["src/page.ts"]);
    for (let count = 0; count < 20; count += 1) run(420_000);
    runOnMain();
    const { findings } = await sweep(null, { jobs });
    expect(findings).toMatchObject([
      {
        kind: "slower_job",
        subject: "ESLint and Prettier",
        beforeMs: 300_000,
        afterMs: 420_000,
        from: jobs[18].revision,
        to: jobs[21].revision,
        causes: [{ number: 8 }],
      },
    ]);
  });

  it("says what it could not read, and reads it next time", async () => {
    for (let run = 0; run < 3; run += 1) runOnMain();
    history[1].weights = null;
    const part = await sweep(null, { left: 2 });
    expect(part.runs.map(({ id }) => id)).toEqual([1]);
    expect(part.notes).toEqual([
      "ci_time_watch_started: no earlier sweep left a state, so it starts here.",
      "ci_time_ledgers_missing: run 2 left no complete set of file times.",
      "github_budget_spent: the next sweep reads the other whole runs.",
    ]);
    expect(timeReport(part, 0)).toContain("All test files together: unknown yet");
    const revision = git(["rev-parse", "HEAD"]);
    const without = await sweep(part, {
      jobs: [{ id: 1, tookMs: 300_000, revision }],
      gone: [revision],
    });
    expect(without.samples).toEqual([]);
    expect(without.notes).toContain(
      "ci_time_commit_gone: GitHub no longer has the commit of run 1.",
    );
    expect((await sweep(part)).runs.map(({ id }) => id)).toEqual([1, 3]);
  });

  it("dates what it read, and notes a run that ended after a newer one once", async () => {
    for (let run = 0; run < 4; run += 1) runOnMain();
    const late = history.splice(2, 1);
    const revision = history[0].revision;
    const first = await sweep(null);
    // Without jobs to read there was nothing new to read of them.
    expect(first.readAt).toEqual({ files: first.sweptAt, jobs: first.sweptAt });
    history.push(...late);
    runOnMain();
    history.at(-1).weights = null;
    const jobs = [{ id: 1, tookMs: 300_000, revision }];
    const next = await sweep(first, { jobs, gone: [revision] });
    expect(next.sweptAt).not.toBe(first.sweptAt);
    expect(next.readAt).toEqual(first.readAt);
    expect(next.notes.filter((note) => note.startsWith("ci_time_run_left_out"))).toEqual([
      "ci_time_run_left_out: run 3 is in no comparison, because a newer one was read first.",
    ]);
    const spent = await sweep(first, { jobs, left: 0 });
    expect(spent.readAt).toEqual(first.readAt);
    const more = { id: 2, tookMs: 300_000, revision };
    const after = await sweep(next, { jobs: [...jobs, more] });
    expect(after.notes.join()).not.toContain("ci_time_run_left_out");
    expect(after.readAt).toEqual({ files: first.sweptAt, jobs: after.sweptAt });
  });

  it("names a slow new test and a slower pace of every test, each with what brought it", async () => {
    for (let run = 0; run < 3; run += 1) runOnMain();
    await merge(6, "ada/long-before", ["src/first.ts"]);
    for (let run = 3; run < 12; run += 1) runOnMain();
    await merge(7, "ada/new-test", ["test/new.test.ts"]);
    await merge(8, "ada/tools", ["pnpm-lock.yaml"]);
    await merge(9, "ada/page", ["src/page.ts"]);
    const slower = Object.fromEntries(FILES.map((file) => [file, 14_000]));
    for (let run = 0; run < 4; run += 1) runOnMain({ ...slower, "test/new.test.ts": 56_000 });
    const first = await sweep(null);
    const { findings } = first;
    expect(findings).toMatchObject([
      {
        kind: "slow_new_file",
        subject: "test/new.test.ts",
        afterMs: 40_000,
        from: history[11].revision,
        to: history[12].revision,
        causes: [{ number: 7 }],
      },
      { kind: "pace", from: history[11].revision, to: history[15].revision },
    ]);
    expect(findings[1].ratio).toBeCloseTo(1.4);
    expect(findings[1].causes).toMatchObject([
      { number: 8, why: "changed what every test runs with" },
    ]);
    expect(findings).toHaveLength(2);
    runOnMain({ ...slower, "test/new.test.ts": 56_000 });
    expect((await sweep(first)).findings).toHaveLength(2);
  });

  it("says in each report that a job's machines are slower, and names nobody", async () => {
    runOnMain();
    const revision = history[0].revision;
    const jobs = Array.from({ length: 120 }, (_, index) => {
      const pace = (1 + (index % 5) * 0.02) * (index < 30 ? 1 : 1.5);
      const steps = { Lint: 300_000 * pace, Layers: 10_000 * pace };
      return { id: index + 1, tookMs: steps.Lint + steps.Layers, steps, revision };
    });
    const told = expect.stringMatching(
      /^ci_time_slow_machine: ESLint and Prettier has taken longer in \d+ runs in a row, and its other steps take 1\.[45]\d times/u,
    );
    const first = await sweep(null, { jobs: jobs.slice(0, 50) });
    expect(first.findings).toEqual([]);
    expect(first.notes).toContainEqual(told);
    const again = await sweep(first, { jobs: jobs.slice(0, 50) });
    expect(again.notes).toEqual([told]);
    const stayed = await sweep(again, { jobs });
    expect(stayed).toMatchObject({
      notes: [],
      findings: [{ id: 1, kind: "slow_machine", subject: "ESLint and Prettier", causes: [] }],
    });
  });

  it("says once that runs wait for runners, also over two sweeps", async () => {
    runOnMain();
    const revision = history[0].revision;
    const jobs = (count) =>
      Array.from({ length: count }, (_, index) => ({
        id: index + 1,
        tookMs: 300_000,
        waitedMs: 360_000,
        revision,
      }));
    const first = await sweep(null, { jobs: jobs(60) });
    expect(first.findings).toMatchObject([{ kind: "runner_wait", afterMs: 360_000, causes: [] }]);
    const next = await sweep(first, { jobs: jobs(62) });
    expect(next.samples).toHaveLength(62);
    expect(next.findings).toHaveLength(1);
  });

  it("reads runs in their order, each once, and forgets what is old", async () => {
    for (let run = 0; run < 4; run += 1) runOnMain();
    const revision = history[0].revision;
    const jobs = [3, 1, 2].map((id) => ({ id, tookMs: id * 60_000, revision }));
    history.reverse();
    const state = await sweep(null, { jobs });
    expect(state.runs.map(({ id }) => id)).toEqual([1, 2, 3, 4]);
    expect(state.samples.map(({ families }) => families["ESLint and Prettier"].ms)).toEqual([
      60_000, 120_000, 180_000,
    ]);
    expect(Object.keys(state.jobsRead)).toEqual(["1", "2", "3"]);
    const finding = { id: 4, at: new Date(0).toISOString(), kind: "runner_wait", causes: [] };
    const late = await sweepTimes({
      last: { ...state, findings: [finding], lastFinding: 4 },
      now: 31 * 24 * HOUR_MS,
      wholeRuns: [],
      endedRuns: [],
      git: { ask: git, owner: "owner", fetched: () => true },
      mayAsk: async () => true,
    });
    expect(late).toMatchObject({ findings: [], lastFinding: 4, notes: [] });
    expect(late.jobsRead).toEqual({});
  });

  it("keeps a run's jobs for the next sweep when GitHub's hour is spent", async () => {
    runOnMain();
    const jobs = [1, 2].map((id) => ({ id, tookMs: 60_000, revision: history[0].revision }));
    const part = await sweep(null, { jobs, left: 2 });
    expect(part.samples).toHaveLength(1);
    expect(part.notes).toContain("github_budget_spent: the next sweep reads the other runs' jobs.");
    expect((await sweep(part, { jobs })).samples).toHaveLength(2);
  });

  it("reads a run whose jobs all took stored results once, and learns no time of it", async () => {
    runOnMain();
    const jobs = [{ id: 1, tookMs: 1_000, revision: history[0].revision }];
    const state = await sweep(null, { jobs });
    expect(state.samples).toEqual([]);
    expect(Object.keys(state.jobsRead)).toEqual(["1"]);
  });

  it("names a job of the app only with changes the app's jobs read", async () => {
    await merge(7, "ada/core", ["packages/core/src/a.ts"]);
    await merge(8, "ada/app", ["apps/ade/src/a.ts"]);
    const merged = mergedBetween({ ask: git, owner: "owner" }, "HEAD~2", "HEAD");
    const numbers = (causes) => causes.map(({ number }) => number);
    expect(numbers(causesOfJob(merged, "ADE checks"))).toEqual([8]);
    expect(causesOfJob(merged, "ADE checks")[0].why).toMatch(/^changed what the job runs/u);
    expect(causesOfJob(merged, "ESLint and Prettier")).toMatchObject([
      { number: 8, why: "came in where its time changed most" },
      { number: 7 },
    ]);
  });

  it("reads a branch of nothing but merges as a whole, its title past the trailers, and whose it is", async () => {
    git(["switch", "--quiet", "--create", "one"]);
    await commit("src/one.ts");
    git(["switch", "--quiet", "--create", "both", "main"]);
    git(["merge", "--quiet", "--no-ff", "-m", "join", "one"]);
    git(["switch", "--quiet", "main"]);
    const body = "Co-Authored-By: A <a@lervo.invalid>\n\nfix: both";
    git([
      "merge",
      "--quiet",
      "--no-ff",
      "-m",
      "Merge pull request #5 from noel/both",
      "-m",
      body,
      "both",
    ]);
    await merge(6, "landing/5-abc", ["src/two.ts"]);
    expect(mergedBetween({ ask: git, owner: "owner" }, "main~2", "main")).toEqual([
      { number: 5, branch: "noel/both", title: "fix: both", paths: ["src/one.ts"] },
    ]);
  });
});
