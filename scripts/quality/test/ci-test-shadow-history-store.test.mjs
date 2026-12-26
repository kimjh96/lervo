import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ciTestLedgerArtifact } from "../lib/ci-test-ledger-artifacts.mjs";
import { loadCiTestShadowHistory } from "../lib/ci-test-shadow-history.mjs";
import { CI_TEST_INPUT_INDEX_ARTIFACT } from "../lib/ci-test-shadow-index.mjs";
import { GITHUB_API_RELEASE_RESERVE } from "../lib/github-api-budget.mjs";
import { fullBudget, repository, runOf, shardJobs } from "./fixtures/ci-test-shadow-github.mjs";
import { shadowLedger, writeShadowLedger } from "./fixtures/ci-test-shadow-ledgers.mjs";

const storeName = "lervo-ci-test-history";
const branch = "feature";
const ledgerArtifacts = { artifacts: [{ name: ciTestLedgerArtifact(1), expired: false }] };

/** GitHub with a list of runs, the ledger each published, and the stores shadows published. */
function fakeGitHub(root) {
  const stores = [];
  const requested = [];
  const state = { runs: [], jobs: () => shardJobs("success", [1]), artifacts: ledgerArtifacts };
  const request = (path) => {
    requested.push(path);
    if (path.includes("/workflows/")) return { workflow_runs: state.runs };
    if (path.includes("/actions/artifacts?")) return { artifacts: stores };
    const id = /runs\/(\d+)\//u.exec(path)[1];
    return path.includes("/artifacts") ? state.artifacts : { jobs: state.jobs(id) };
  };
  const downloaded = [];
  const download = async ({ runId, names, directory }) => {
    downloaded.push(String(runId));
    await mkdir(directory, { recursive: true });
    if (names[0] === storeName)
      return cp(resolve(root, `store-${runId}`), directory, { recursive: true });
    const files = [{ file: `run-${runId}.test.ts` }];
    const observedAt = "2026-11-15T09:00:00Z";
    await writeShadowLedger(
      directory,
      shadowLedger({ runId: String(runId), revision: "a".repeat(40), observedAt, files }),
    );
  };
  return {
    state,
    stores,
    requested,
    downloaded,
    /** Loads as run `id` and publishes its store the way the workflow does. */
    async shadow(id, options = {}) {
      requested.length = 0;
      downloaded.length = 0;
      const directory = resolve(root, `store-${id}`);
      const result = await loadCiTestShadowHistory({
        repository,
        currentRunId: String(id),
        event: "pull_request",
        branch,
        since: Date.parse("2026-11-14T00:00:00Z"),
        directory,
        request,
        download,
        budget: fullBudget,
        running: () => 1,
        ...options,
      });
      stores.push({
        expired: false,
        created_at: `2026-11-15T0${id % 10}:30:00Z`,
        workflow_run: { id },
      });
      return result;
    },
  };
}

const runsOf = (result) => result.entries.map(({ run }) => run.id).sort();

describe("history store", () => {
  let root;
  let github;
  beforeEach(async () => {
    root = await mkdtemp(resolve(tmpdir(), "lervo-ci-history-store-"));
    github = fakeGitHub(root);
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("asks GitHub only for completed runs of the current run's event and head branch", async () => {
    await github.shadow(5);
    const query = new URL(`https://x/${github.requested[0]}`).searchParams;
    expect(Object.fromEntries(query)).toEqual({
      status: "completed",
      event: "pull_request",
      branch,
      created: ">=2026-11-14T00:00:00.000Z",
      per_page: "100",
      page: "1",
    });
    await expect(github.shadow(6, { branch: "" })).rejects.toThrow("ci_test_history_scope_invalid");
  });

  it("reads each run from GitHub once, however many earlier runs the store holds", async () => {
    const requests = [];
    for (const id of [1, 2, 3, 4, 5]) {
      const result = await github.shadow(id);
      expect(result.complete).toBe(true);
      expect(runsOf(result)).toEqual(github.state.runs.map((run) => String(run.id)));
      requests.push(result.reads.requests);
      github.state.runs.push(runOf(id));
    }
    // From the second store on, each shadow reads the one run that finished since, not the window.
    const [, , third, fourth, fifth] = requests;
    expect([fourth, fifth]).toEqual([third, third]);
    expect(github.downloaded).toEqual(["4", "4"]);
    expect(github.requested.filter((path) => path.includes("/jobs"))).toHaveLength(1);
  });

  it("keeps what a shadow could not finish, so the next one completes the history", async () => {
    github.state.runs = [1, 2, 3].map((id) => runOf(id));
    // Two shadows share a token that pays for five runs, so each may read two.
    const remaining = GITHUB_API_RELEASE_RESERVE + 50;
    const budget = () => ({ remaining, limit: 1000, reset: 0 });
    const first = await github.shadow(4, { budget, running: () => 2, concurrency: 1 });
    expect(first).toMatchObject({
      complete: false,
      problems: [{ run: null, code: "ci_test_history_api_budget" }],
      reads: { listed: 3, read: 2, deferred: 1 },
    });
    // The newest runs come first.
    expect(runsOf(first)).toEqual(["2", "3"]);
    github.state.runs.push(runOf(4));
    const second = await github.shadow(5, { budget, running: () => 2, concurrency: 1 });
    expect(second).toMatchObject({
      complete: true,
      reads: { listed: 4, store: { run: "4", problem: null }, stored: 2, read: 2, deferred: 0 },
    });
    expect(runsOf(second)).toEqual(["1", "2", "3", "4"]);
  });

  it("reads a rerun again and drops runs that left the window", async () => {
    github.state.runs = [runOf(1), runOf(2), runOf(3)];
    await github.shadow(4);
    github.state.runs = [runOf(2), runOf(3, { run_attempt: 2 }), runOf(4)];
    const result = await github.shadow(5);
    expect(result.reads).toMatchObject({ listed: 3, stored: 1, read: 2 });
    expect(github.downloaded.sort()).toEqual(["3", "4", "4"]);
    expect(runsOf(result)).toEqual(["2", "3", "4"]);
    expect((await readdir(resolve(root, "store-5/runs"))).sort()).toEqual(["2", "3", "4"]);
  });

  it("never opens a store another branch or an expired artifact published", async () => {
    github.state.runs = [runOf(1)];
    await github.shadow(2);
    // Run 2 is not in the window's list, and then its artifact has expired.
    expect((await github.shadow(3)).reads).toMatchObject({ store: { run: null }, stored: 0 });
    github.state.runs = [runOf(1), runOf(2)];
    for (const store of github.stores) store.expired = true;
    expect((await github.shadow(4)).reads).toMatchObject({
      store: { run: null },
      stored: 0,
      read: 2,
    });
  });

  it.each([
    ["is not JSON", "{", "ci_test_history_store_invalid"],
    ["has another contract", '{"contract":"other","runs":[]}', "ci_test_history_store_invalid"],
    [
      "names a run by a path",
      '{"contract":"lervo-ci-test-history-v1","runs":[{"id":"../1","attempt":1,"trusted":true,"shards":[1],"index":false}]}',
      "ci_test_history_store_invalid",
    ],
    [
      "does not say which ledgers a run published",
      '{"contract":"lervo-ci-test-history-v1","runs":[{"id":"1","attempt":1,"trusted":true,"index":false}]}',
      "ci_test_history_store_invalid",
    ],
  ])("reads every run again when the store %s, and says so", async (_name, list, problem) => {
    github.state.runs = [runOf(1), runOf(2)];
    await github.shadow(2);
    await writeFile(resolve(root, "store-2/history.json"), list);
    const result = await github.shadow(3);
    expect(result).toMatchObject({
      complete: true,
      reads: { store: { run: "2", problem }, stored: 0, read: 2 },
    });
    expect(runsOf(result)).toEqual(["1", "2"]);
  });

  it("drops a stored run whose ledger cannot be read, so the next shadow reads it again", async () => {
    github.state.runs = [runOf(1), runOf(2)];
    await github.shadow(2);
    await rm(resolve(root, "store-2/runs/1"), { recursive: true });
    const damaged = await github.shadow(3);
    expect(damaged.complete).toBe(false);
    expect(damaged.problems.map(({ run }) => run)).toEqual(["1"]);
    expect(runsOf(damaged)).toEqual(["2"]);
    github.state.runs.push(runOf(3));
    const repaired = await github.shadow(4);
    expect(repaired.complete).toBe(true);
    expect(runsOf(repaired)).toEqual(["1", "2", "3"]);
  });

  describe("with a run whose failure one of two ledgers holds", () => {
    const failing = "a.test.ts";
    const bothLedgers = [1, 2].map((shard) => ({ name: ciTestLedgerArtifact(shard) }));
    const observedAt = "2026-11-15T09:00:00Z";
    /** Downloads both shards' ledgers of a run, or leaves out the first one, as `gh` may. */
    const downloadShards =
      (omitted = []) =>
      async ({ runId, names, directory }) => {
        await mkdir(directory, { recursive: true });
        if (names[0] === storeName)
          return cp(resolve(root, `store-${runId}`), directory, { recursive: true });
        const run = { runId: String(runId), revision: "a".repeat(40), observedAt };
        const files = { 1: { file: failing, result: "failed" }, 2: { file: "b.test.ts" } };
        for (const shard of [1, 2].filter((candidate) => !omitted.includes(candidate)))
          await writeShadowLedger(
            directory,
            shadowLedger({ ...run, shard, files: [files[shard]] }),
          );
      };
    const missing = [{ run: "1", code: "ci_test_history_ledger_missing" }];
    beforeEach(() => {
      github.state.runs = [runOf(1)];
      github.state.jobs = () => shardJobs("failure", [1, 2]);
      github.state.artifacts = { artifacts: bothLedgers };
    });
    const stored = async (id) =>
      JSON.parse(await readFile(resolve(root, `store-${id}/history.json`), "utf8")).runs;

    // Without its first ledger the run would look as if it never ran the failing file.
    it("is incomplete when the store lost one of them, and reads the run again", async () => {
      const whole = await github.shadow(2, { download: downloadShards() });
      expect(whole.complete).toBe(true);
      expect(await stored(2)).toEqual([
        { id: "1", attempt: 1, trusted: false, shards: [1, 2], index: false },
      ]);
      await rm(resolve(root, "store-2/runs/1", ciTestLedgerArtifact(1)), { recursive: true });
      github.state.runs.push(runOf(2));
      const damaged = await github.shadow(3, { download: downloadShards() });
      expect(damaged).toMatchObject({ complete: false, problems: missing });
      expect(runsOf(damaged)).toEqual(["2"]);
      expect((await stored(3)).map(({ id }) => id)).toEqual(["2"]);
      github.state.runs.push(runOf(3));
      const repaired = await github.shadow(4, { download: downloadShards() });
      expect(repaired.complete).toBe(true);
      expect(repaired.entries.find(({ run }) => run.id === "1").files.get(failing).result).toBe(
        "failed",
      );
    });

    it("is incomplete when the download left one of them out, and does not store the run", async () => {
      const result = await github.shadow(2, { download: downloadShards([1]) });
      expect(result).toMatchObject({ complete: false, entries: [], problems: missing });
      expect(await stored(2)).toEqual([]);
    });
  });

  it("is incomplete when the input index a run published is missing", async () => {
    github.state.runs = [runOf(1)];
    const [ledger] = ledgerArtifacts.artifacts;
    github.state.artifacts = { artifacts: [ledger, { name: CI_TEST_INPUT_INDEX_ARTIFACT }] };
    expect(await github.shadow(2)).toMatchObject({
      complete: false,
      entries: [],
      problems: [{ run: "1", code: "ci_test_history_index_missing" }],
    });
  });

  it("never stores a run it could not read", async () => {
    github.state.runs = [runOf(1), runOf(2)];
    // Run 2 ran the tests of shard 2 but published no ledger for it.
    github.state.jobs = (id) => shardJobs("success", id === "2" ? [1, 2] : [1]);
    const result = await github.shadow(3);
    expect(result).toMatchObject({
      complete: false,
      problems: [{ run: "2", code: "ci_test_history_ledger_missing" }],
    });
    expect(runsOf(result)).toEqual(["1"]);
    const { runs } = JSON.parse(await readFile(resolve(root, "store-3/history.json"), "utf8"));
    expect(runs.map(({ id }) => id)).toEqual(["1"]);
  });

  it("spends one request on a run whose shards never started, and stores that it tested nothing", async () => {
    github.state.runs = [runOf(1)];
    // The gate cancelled this run before the matrix expanded.
    const unexpanded = "Tests (shard ${{ matrix.shard }}/6)";
    github.state.jobs = () => [{ name: unexpanded, conclusion: "skipped", steps: [] }];
    const result = await github.shadow(2);
    expect(result).toMatchObject({ complete: true, entries: [], reads: { read: 1 } });
    expect(github.requested.filter((path) => path.includes("/runs/1/"))).toHaveLength(1);
    github.state.runs.push(runOf(2));
    github.state.jobs = () => shardJobs("success", [1]);
    expect((await github.shadow(3)).reads).toMatchObject({ stored: 1, read: 1 });
  });

  it("leaves no store behind when the job stops halfway", async () => {
    github.state.runs = [runOf(1)];
    let stop;
    const stopped = new Promise((done) => (stop = done));
    const download = () => {
      stop();
      return new Promise(() => {});
    };
    void github.shadow(2, { download });
    await stopped;
    expect(await readdir(root)).toEqual(["store-2.loading"]);
  });
});
