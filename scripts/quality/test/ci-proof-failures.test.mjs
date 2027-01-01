import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createFailureFinder } from "../lib/ci-proof-failures.mjs";
import { gitIn, proofGit } from "../lib/ci-proof-git.mjs";
import { createProofRepository } from "./fixtures/ci-proof-repository.mjs";

const FILE = "packages/one/test/a.test.ts";
const OTHER = "packages/one/test/b.test.ts";

/** A repository with `main`, two pull requests, and the landing that joins them. */
async function createHistory() {
  const repository = await createProofRepository();
  const { git, commit } = repository;
  const start = await commit({ "a.txt": "start" });
  const on = async (branch, from, files) => {
    git("checkout", "--quiet", "-B", branch, from);
    return commit(files);
  };
  const merge = (branch, from, heads) => {
    git("checkout", "--quiet", "-B", branch, from);
    for (const head of heads) git("merge", "--quiet", "--no-ff", "--no-edit", head);
    return git("rev-parse", "HEAD");
  };
  const first = await on("noel/first", start, { "first.txt": "1" });
  const firstAgain = await on("noel/first", first, { "first.txt": "2" });
  const second = await on("eren/second", start, { "second.txt": "1" });
  const landedEarlier = merge("landing/0", start, [await on("old", start, { "old.txt": "1" })]);
  const main = merge("main", start, [landedEarlier]);
  const landing = merge("landing/1", main, [firstAgain, second]);
  const repaired = await on("eren/second", second, { "second.txt": "2" });
  const landingAgain = merge("landing/2", main, [firstAgain, repaired]);
  const without = merge("landing/3", main, [firstAgain]);
  git("update-ref", "refs/remotes/origin/main", main);
  const commits = { start, first, firstAgain, second, landedEarlier, main, landing };
  return { repository, commits: { ...commits, repaired, landingAgain, without } };
}

describe("finding a failure and the passes before it (ADR-1183, step 3)", () => {
  let history;
  let port;
  beforeAll(async () => {
    history = await createHistory();
    port = gitIn(history.repository.root);
  });
  afterAll(() => history.repository.remove());

  const tree = (commit) => port(["rev-parse", `${commit}^{tree}`]);
  const own = (commit) => ({ revision: commit, tree: tree(commit), parents: [] });
  /** The merge that CI makes inside a job: its commit is nowhere else. */
  const merged = (base, head) => ({
    revision: "f".repeat(40),
    tree: port(["merge-tree", "--write-tree", base, head]),
    parents: [base, head],
  });

  /** Runs in the order they ended; each: branch, head, what it tested, and its files' results. */
  function finderOf(...listed) {
    const tested = new Map();
    const runs = listed.map(
      ({ branch, head, commit = own(head), results = {}, ...over }, index) => {
        const id = index + 1;
        const files = Object.entries(results).map(([file, result]) => [
          file,
          { result, failures: result === "failed" ? [{ test: "a", error: "b" }] : [] },
        ]);
        tested.set(
          id,
          over.ledger === null ? null : { ...commit, runtime: "node", files: new Map(files) },
        );
        return {
          id,
          run_attempt: 1,
          head_branch: branch,
          head_sha: head,
          conclusion: Object.values(results).includes("failed") ? "failure" : "success",
          created_at: new Date(Date.UTC(2027, 0, 1, id)).toISOString(),
          updated_at: new Date(Date.UTC(2027, 0, 1, id, 30)).toISOString(),
          ...over,
        };
      },
    );
    const finder = createFailureFinder({
      runs: runs.toReversed(),
      ledgers: { read: async ({ id }) => tested.get(id) },
      git: proofGit({ git: port }),
    });
    return { finder, runs };
  }
  const passed = { [FILE]: "passed" };
  const failed = { [FILE]: "failed", [OTHER]: "passed" };

  it("names the newest pass of the branch and the newest of main below the failed tree", async () => {
    const { start, main, landedEarlier, first, firstAgain, landing } = history.commits;
    const { finder } = finderOf(
      { branch: "main", head: start, results: passed },
      { branch: "landing/0", head: landedEarlier, results: passed },
      { branch: "noel/first", head: first, commit: merged(start, first), results: passed },
      // Neither says anything: this one did not run the file, and that one is not in the tree.
      {
        branch: "noel/first",
        head: first,
        commit: merged(main, first),
        results: { [OTHER]: "passed" },
      },
      { branch: "landing/1", head: landing, results: passed },
      { branch: "noel/first", head: firstAgain, commit: merged(main, firstAgain), results: failed },
    );
    const [run] = finder.failedRuns();
    const entries = await finder.failuresOf(run);
    expect(entries).toMatchObject([
      {
        id: "6.1:packages/one/test/a.test.ts",
        file: FILE,
        run: 6,
        failures: [{ test: "a", error: "b" }],
      },
    ]);
    expect(entries[0].unknown).toBeUndefined();
    expect(entries[0].passes.map(({ place, run: id }) => [place, id])).toEqual([
      ["main", 2],
      ["branch", 3],
    ]);
  });

  it("leaves out a pass that ended after the failed run began", async () => {
    const { start, main, firstAgain } = history.commits;
    const { finder, runs } = finderOf(
      { branch: "main", head: start, results: passed, updated_at: "2027-01-02T00:00:00Z" },
      { branch: "noel/first", head: firstAgain, commit: merged(main, firstAgain), results: failed },
    );
    const [entry] = await finder.failuresOf(runs[1]);
    expect(entry.passes).toEqual([]);
  });

  it("asks each head that a landing joined, and takes only a repair with all of them inside", async () => {
    const { start, main, firstAgain, second, landing, repaired, landingAgain, without } =
      history.commits;
    const { finder, runs } = finderOf(
      { branch: "main", head: start, results: passed },
      {
        branch: "noel/first",
        head: firstAgain,
        commit: merged(start, firstAgain),
        results: passed,
      },
      { branch: "eren/second", head: second, commit: merged(start, second), results: passed },
      { branch: "landing/1", head: landing, results: failed },
      { branch: "landing/3", head: without, results: passed },
      { branch: "main", head: main, results: passed },
      { branch: "landing/2", head: landingAgain, results: passed },
    );
    const [entry] = await finder.failuresOf(runs[3]);
    expect(entry.holds.toSorted()).toEqual([firstAgain, second].toSorted());
    expect(entry.passes.map(({ place, run }) => [place, run])).toEqual([
      ["main", 1],
      ["joined_head", 3],
      ["joined_head", 2],
    ]);
    // Runs 5 and 6 pass without the head that broke the test.
    expect(await finder.repairOf(entry)).toEqual({ run: 7, head: landingAgain });
    expect(port(["merge-base", "--is-ancestor", repaired, landingAgain])).toBe("");
  });

  it("takes a later pass of the same branch as the repair, but not one of the same tree", async () => {
    const { start, main, first, firstAgain } = history.commits;
    const { finder, runs } = finderOf(
      { branch: "noel/first", head: first, commit: merged(start, first), results: failed },
      { branch: "noel/first", head: first, commit: merged(start, first), results: passed },
      {
        branch: "noel/first",
        head: firstAgain,
        commit: merged(start, firstAgain),
        results: passed,
      },
      // The first pass repaired it; this later one says nothing more.
      {
        branch: "noel/first",
        head: firstAgain,
        commit: merged(main, firstAgain),
        results: passed,
      },
    );
    const [entry] = await finder.failuresOf(runs[0]);
    expect(await finder.repairOf(entry)).toEqual({ run: 3, head: firstAgain });
  });

  it("says that a tree cannot be had again, and leaves out a run from before the recorder", async () => {
    const { first, start } = history.commits;
    const lost = { ...merged(start, first), tree: "0".repeat(40) };
    const { finder, runs } = finderOf(
      { branch: "noel/first", head: first, commit: lost, results: failed },
      { branch: "noel/first", head: first, commit: { ...lost, tree: null }, results: failed },
      { branch: "noel/first", head: first, results: failed, ledger: null },
    );
    expect(await finder.failuresOf(runs[0])).toMatchObject([{ unknown: "tree_gone", passes: [] }]);
    expect(await finder.failuresOf(runs[1])).toEqual([]);
    expect(await finder.failuresOf(runs[2])).toEqual([]);
  });
});
