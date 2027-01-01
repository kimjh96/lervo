// What the time watch reads from GitHub, and the state that one sweep hands to the next.
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { WHOLE_MAIN_ARTIFACT } from "../lib/ci-main-whole-run.mjs";
import { writeStateFile } from "../lib/ci-sweep-state.mjs";
import { CI_TEST_LEDGER_CONTRACT } from "../lib/ci-test-ledger.mjs";
import { timeWatchPorts } from "../lib/ci-time-github.mjs";
import { TIME_WATCH_ARTIFACT, emptyTimeState, readTimeState } from "../lib/ci-time-state.mjs";

const NOW = Date.parse("2027-01-03T00:00:00Z");
const main = { head_branch: "main", head_repository_id: 1, repository_id: 1 };

let work;
beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), "lervo-ci-time-github-"));
});
afterEach(() => rm(work, { recursive: true, force: true }));

describe("the runs the time watch reads (ADR-1224)", () => {
  const ledger = (index, file) => ({
    contract: CI_TEST_LEDGER_CONTRACT,
    run: {
      id: "9",
      revision: "c9",
      observedAt: "2027-01-02T00:00:00Z",
      shard: { index, count: 2 },
    },
    paths: [file, "src/read.ts"],
    files: [{ file, result: "passed", durationMs: 900, collectMs: 100, inputs: [0, 1] }],
  });
  const ended = (id, head_branch, conclusion = "success") => ({
    id,
    head_branch,
    conclusion,
    head_repository: { full_name: "o/r" },
  });
  const ports = ({ shards = [1, 2], expired = false, budget = null } = {}) =>
    timeWatchPorts({
      root: process.cwd(),
      repository: "o/r",
      work,
      now: NOW,
      readBudget: async () => budget,
      request: async (path) => {
        expect(path).toContain("repos/o/r/");
        if (path.includes(`name=${WHOLE_MAIN_ARTIFACT}`))
          return { artifacts: [{ name: WHOLE_MAIN_ARTIFACT, workflow_run: { id: 9, ...main } }] };
        if (path.includes("/runs/9/artifacts"))
          return {
            artifacts: [
              ...shards.map((shard) => ({ name: `lervo-ci-test-ledger-${shard}`, expired })),
              { name: "workspace-build", expired: false },
            ],
          };
        if (path.includes("/runs/9/jobs")) return { jobs: ["a job"] };
        if (path.includes("status=completed"))
          return {
            workflow_runs: [
              ended(1, "main"),
              ended(2, "landing/1-a"),
              ended(3, "ada/page"),
              ended(4, "main", "failure"),
            ],
          };
        throw new Error(`unexpected: ${path}`);
      },
      download: async ({ repository, runId, names, directory }) => {
        expect([repository, runId]).toEqual(["o/r", 9]);
        for (const name of names) {
          const shard = Number(name.at(-1));
          await mkdir(join(directory, name), { recursive: true });
          await writeFile(
            join(directory, name, `ledger-shard-${shard}-of-2.json`),
            JSON.stringify(ledger(shard, `test/${shard}.test.ts`)),
          );
        }
      },
    });

  it("are the whole runs of main with their times, and the passed landings' jobs", async () => {
    const { wholeRuns, endedRuns, readWholeRun, readJobs } = await ports();
    expect(wholeRuns.map(({ id }) => id)).toEqual([9]);
    expect(endedRuns.map(({ id }) => id).sort()).toEqual([1, 2]);
    expect(await readJobs(9)).toEqual(["a job"]);
    const run = await readWholeRun(9);
    expect(run).toMatchObject({ revision: "c9", at: "2027-01-02T00:00:00Z" });
    expect([...run.weights]).toEqual([
      ["test/1.test.ts", 1_000],
      ["test/2.test.ts", 1_000],
    ]);
    expect(run.inputs("test/2.test.ts")).toEqual(["test/2.test.ts", "src/read.ts"]);
    expect(run.inputs("test/3.test.ts")).toEqual([]);
    expect(await readdir(work)).toEqual([]);
  });

  it("are asked for only while the checks and the releases keep their requests", async () => {
    const asks = async (budget) => (await ports({ budget })).mayAsk();
    expect(await asks({ remaining: 401 })).toBe(true);
    expect(await asks({ remaining: 400 })).toBe(false);
    // A budget that could not be read is unknown, so nothing is asked.
    expect(await asks(null)).toBe(false);
  });

  it("have their commits asked of the repository's Git", async () => {
    const { git } = await ports();
    const head = git.ask(["rev-parse", "HEAD"]);
    expect(head).toMatch(/^[a-f0-9]{40}$/u);
    expect(git.fetched(head)).toBe(true);
  });

  it("are left out when a shard's times are gone", async () => {
    expect(await (await ports({ shards: [1] })).readWholeRun(9)).toBeNull();
    expect(await (await ports({ expired: true })).readWholeRun(9)).toBeNull();
  });
});

describe("the state between two sweeps", () => {
  const artifact = (id, run, expired = false) => ({
    id,
    expired,
    workflow_run: { id: id * 10, ...main, ...run },
  });
  const read = (artifacts, left = {}) => {
    const asked = [];
    return readTimeState({
      repository: "o/r",
      directory: join(work, "last"),
      request: async (path) => {
        expect(path).toContain("repos/o/r/");
        expect(path).toContain(`name=${TIME_WATCH_ARTIFACT}&`);
        return { artifacts };
      },
      download: async ({ repository, runId, names, directory }) => {
        expect(repository).toBe("o/r");
        asked.push(runId, ...names);
        await writeStateFile(directory, { ...emptyTimeState(), lastFinding: runId, ...left });
      },
    }).then((answer) => ({ answer, asked }));
  };

  it("is the newest that a sweep on main left", async () => {
    const { answer, asked } = await read([
      artifact(1),
      artifact(3),
      artifact(2),
      artifact(4, {}, true),
      artifact(5, { head_branch: "ada/page" }),
      artifact(6, { head_repository_id: 2 }),
    ]);
    expect(asked).toEqual([30, TIME_WATCH_ARTIFACT]);
    expect(answer).toEqual({ from: 30, state: { ...emptyTimeState(), lastFinding: 30 } });
  });

  it("is none before the first, and no state of another contract", async () => {
    expect((await read([])).answer).toBeNull();
    await expect(read([artifact(1)], { contract: "other" })).rejects.toThrow(
      "ci_time_watch_contract: run 10 left other",
    );
  });
});
