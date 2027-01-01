// The time watch over a real repository: what grew is named with the pull request that came with it.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { gitIn } from "../lib/ci-proof-git.mjs";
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
    readJobs: async (runId) => [
      {
        name: "ESLint and Prettier",
        conclusion: "success",
        created_at: new Date(0).toISOString(),
        started_at: new Date(0).toISOString(),
        completed_at: new Date(jobs.find(({ id }) => id === runId).tookMs).toISOString(),
      },
    ],
    git: { ask: git, fetched: (commit) => !gone.includes(commit) },
    mayAsk: async () => (asked += 1) <= left,
  });
};

describe("the time watch (ADR-1224)", () => {
  it("names the pull request that made one test slow, and no other", async () => {
    for (let run = 0; run < 12; run += 1) runOnMain();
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
        causes: [{ number: 8, branch: "ada/waits-in-a-test", why: "changed the test" }],
      },
    ]);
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
    const read = await sweep(null, { inputs: () => [SLOW, "src/slow.ts"] });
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
    const [{ causes, unnamedMs }] = findings;
    expect(causes[0]).toMatchObject({ grownMs: 12_000, why: "its test files take longer" });
    expect(causes[0].branch).toMatch(/^bo\//u);
    expect(unnamedMs).toBe(0);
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
});
