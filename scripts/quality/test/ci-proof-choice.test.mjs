import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { NO_PROOF, chooseByProofs } from "../lib/ci-proof-choice.mjs";
import {
  choiceMarkdown,
  choiceRecord,
  leavesOut,
  leftOutOn,
  missesRecord,
  readChoice,
  shardsOf,
} from "../lib/ci-proof-choice-report.mjs";
import { makeProofChoice } from "../lib/ci-proof-choice-run.mjs";
import { gitIn, proofGit } from "../lib/ci-proof-git.mjs";
import { failedBelow } from "../lib/main-red-marker.mjs";
import { createProofRepository } from "./fixtures/ci-proof-repository.mjs";

const NO_BUILDERS = { files: new Set(), packages: [] };

const A = "packages/one/test/a.test.ts";
const B = "packages/one/test/b.test.ts";

describe("choosing tests by their proofs (ADR-1211)", () => {
  /** An origin whose proofs end as `ends` says: file to reason, or `null` for one that holds. */
  const origin = (run, ends) => ({
    run,
    ends,
    proofs: new Map(Object.keys(ends).map((f) => [f, f])),
  });
  const compare = ({ ends }) => ({
    endedBy: (file) => (ends[file] === null ? [] : [{ reason: ends[file], detail: file }]),
  });
  const set = (origins, failed = {}, countsFrom = 0) => ({
    set: { origins, failed: new Map(Object.entries(failed)), countsFrom },
  });
  const provedBy = ({ proven }) => proven.get(A)?.run;
  const choose = (sets, over = {}) => chooseByProofs({ files: [A], sets, compare, ...over });
  const reasonOf = ({ unproven }) => unproven.get(A)?.reason;

  it("proves a file by any pass that still holds, and names its run", () => {
    const sets = [set([origin(5, { [A]: "function_changed" })]), set([origin(3, { [A]: null })])];
    expect(provedBy(choose(sets))).toBe(3);
    expect(choose(sets).unproven).toEqual(new Map());
  });

  it("runs a file whose every pass has ended, for what ended the newest", () => {
    const sets = [
      set([origin(3, { [A]: "input_changed" })]),
      set([origin(5, { [A]: "function_changed" })]),
    ];
    expect(reasonOf(choose(sets))).toBe("function_changed");
  });

  it("runs a file that no set names, also when there is no set at all", () => {
    expect(reasonOf(choose([set([origin(3, { [B]: null })])]))).toBe(NO_PROOF.noRecord);
    expect(reasonOf(choose([]))).toBe(NO_PROOF.noRecord);
  });

  it("runs in a landing what the head's own run left to it, however new that run is (ADR-1226)", () => {
    const head = set([origin(9, { [B]: null })]);
    const main = set([origin(5, { [A]: "function_changed" })]);
    expect(reasonOf(choose([head, main]))).toBe("function_changed");
  });

  it("ends the passes from before a failure of any place, and takes one from after it", () => {
    const old = set([origin(3, { [A]: null })]);
    expect(reasonOf(choose([old, set([], { [A]: 4 })]))).toBe(NO_PROOF.failedSince);
    expect(provedBy(choose([set([origin(5, { [A]: null })]), set([], { [A]: 4 })]))).toBe(5);
  });

  it("counts no pass from before a run that could not name its failures, at any place", () => {
    const unread = set([origin(6, { [B]: null })], {}, 6);
    expect(reasonOf(choose([set([origin(3, { [A]: null })]), unread]))).toBe(NO_PROOF.unreadSince);
    expect(provedBy(choose([set([origin(6, { [A]: null })]), unread]))).toBe(6);
  });

  it("runs what failed on a red main, whatever proves it", () => {
    const sets = [set([origin(3, { [A]: null })])];
    expect(reasonOf(choose(sets, { failedOnMain: [A] }))).toBe(NO_PROOF.failedOnMain);
  });

  it("runs a file whose pass cannot be compared, with what went wrong", () => {
    const broken = () => {
      throw new Error("the tree of run 3 is gone");
    };
    const { unproven } = choose([set([origin(3, { [A]: null })])], { compare: broken });
    expect(unproven.get(A)).toEqual({
      reason: NO_PROOF.notCompared,
      detail: "the tree of run 3 is gone",
    });
  });
});

/** A global setup that used nothing of the repository. */
const NOTHING_USED = {
  inputs: [],
  read: [],
  listings: [],
  trees: [],
  absent: [],
  dependencies: [],
  uncacheableReasons: [],
};

describe("the choice for a tree that is checked out (ADR-1211)", () => {
  const SOURCE = "packages/one/src/index.ts";
  const OTHER = "packages/two/src/index.ts";
  const LATER = "packages/one/test/later.test.ts";
  const files = {
    [A]: "a",
    [B]: "b",
    [SOURCE]: "export const run = () => 1;\nexport const idle = () => 1;\n",
    [OTHER]: "export const two = () => 2;\n",
  };
  let repository;
  let git;
  let passed;
  beforeAll(async () => {
    repository = await createProofRepository();
    git = proofGit({ git: gitIn(repository.root) });
    passed = await repository.commit(files);
    repository.git("update-ref", "refs/remotes/origin/main", passed);
  });
  afterAll(() => repository.remove());

  const proof = (file, source, ran) => ({
    file,
    modules: new Map([[source, ran]]),
    inputs: [file, source],
    read: [],
    listings: [],
    trees: [],
    absent: [],
    dependencies: [],
    uncacheableReasons: [],
  });
  const treeOf = (commit) => repository.git("rev-parse", `${commit}^{tree}`);

  /** The choice for a pull request on top of the passed commit that changes `changes`. */
  async function choiceFor(
    changes,
    { origin = {}, runtime = "node", readRed = () => [], readStop = () => null } = {},
  ) {
    repository.git("checkout", "--quiet", "--detach", passed);
    const head = await repository.commit(changes);
    const tested = { revision: head, tree: treeOf(head), parents: [passed] };
    const places = [];
    const made = await makeProofChoice({
      root: repository.root,
      git,
      branch: "haru/a",
      head,
      tested,
      runtime,
      entries: new Map(),
      builders: NO_BUILDERS,
      files: [A, B, LATER],
      readRed,
      readStop,
      readSets: async (asked) => {
        places.push(
          ...asked.filter(({ holds }) => holds({ head_branch: "main", head_sha: passed })),
        );
        return [
          {
            place: "main",
            run: 3,
            set: {
              failed: new Map([[B, 2]]),
              countsFrom: 1,
              origins: [
                {
                  run: 3,
                  head: passed,
                  revision: passed,
                  tree: treeOf(passed),
                  parents: [],
                  runtime: "node",
                  outputs: new Map(),
                  setup: NOTHING_USED,
                  proofs: new Map([
                    [A, proof(A, SOURCE, ["", "run"])],
                    [B, proof(B, OTHER, ["", "two"])],
                  ]),
                  ...origin,
                },
              ],
            },
          },
        ];
      },
    });
    const reasons = [...made.choice.unproven].map(([file, { reason }]) => [file, reason]);
    return {
      proven: [...made.choice.proven.keys()],
      reasons: Object.fromEntries(reasons),
      places,
      carried: made.carried,
    };
  }

  it("runs the file whose function changed and the new one, and no other", async () => {
    const { proven, reasons, places, carried } = await choiceFor({
      [SOURCE]: files[SOURCE].replace("run = () => 1", "run = () => 2"),
      [LATER]: "later",
    });
    expect(proven).toEqual([B]);
    expect(reasons).toEqual({ [A]: "function_changed", [LATER]: NO_PROOF.noRecord });
    expect(places.map(({ place }) => place)).toEqual(["main"]);
    // The next set takes on the proof that held, on its own tree, and what the sets knew of failures.
    expect(carried.origins.map(({ tree, proofs }) => [tree, [...proofs.keys()]])).toEqual([
      [treeOf(passed), [B]],
    ]);
    expect(carried).toMatchObject({ failed: new Map([[B, 2]]), countsFrom: 1 });
  });

  it("runs the file that loaded a changed module, also when its run did not use the change", async () => {
    const changed = files[SOURCE].replace("idle = () => 1", "idle = () => 2");
    const { proven, reasons } = await choiceFor({ [SOURCE]: changed });
    expect(proven).toEqual([B]);
    expect(reasons[A]).toBe("function_changed");
  });

  it("proves both files when only a comment of a module changed", async () => {
    const changed = `// Other.\n${files[SOURCE]}`;
    expect((await choiceFor({ [SOURCE]: changed })).proven).toEqual([A, B]);
  });

  it("proves nothing on other tools, from a tree that is gone, or on a red main without files", async () => {
    const nothing = { "README.md": "Read me." };
    const other = await choiceFor(nothing, { runtime: "another node" });
    expect(other.proven).toEqual([]);
    expect(other.reasons[A]).toBe("environment_changed");
    // Its name is right and its commit is here, but it is not the tree that commit has.
    const gone = await choiceFor(nothing, { origin: { tree: "c".repeat(40) } });
    expect(gone.proven).toEqual([]);
    expect(gone.reasons[A]).toBe(NO_PROOF.notCompared);
    const red = await choiceFor(nothing, { readRed: () => null });
    expect(red).toMatchObject({ proven: [], carried: null });
  });

  it("proves nothing while proofs are stopped, and reads and carries no older one (ADR-1215)", async () => {
    const stopped = await choiceFor({}, { readStop: () => "proof_missed 7" });
    expect(stopped).toMatchObject({ proven: [], places: [], carried: null });
    expect(new Set(Object.values(stopped.reasons))).toEqual(new Set([NO_PROOF.stopped]));
  });
});

describe("what a red main adds to the choice", () => {
  const marker = { schemaVersion: 1, redCommit: "d".repeat(40), failedFiles: [A], failedJobs: [] };
  /** Git with `marker` on its remote, and its red commit below the tree or not. */
  const gitWith = (over, below) => (args) => ({
    status: args[0] === "merge-base" ? (below ? 0 : 1) : 0,
    stdout: args[0] === "show" ? JSON.stringify({ ...marker, ...over }) : "e".repeat(40),
    stderr: "",
  });
  it("is the files that failed there, and only for a tree that stands on it", () => {
    expect(failedBelow(gitWith({}, true), "x")).toEqual([A]);
    expect(failedBelow(gitWith({}, false), "x")).toEqual([]);
  });
  it("is unknown when no file stands for the failure", () => {
    expect(failedBelow(gitWith({ selectFull: true }, true), "x")).toBe(null);
  });
  it("is unknown when the marker does not read", () => {
    const git = (args) => ({ status: args[0] === "fetch" ? 128 : 0, stdout: "", stderr: "broken" });
    expect(failedBelow(git, "x")).toBe(null);
  });
  it("is nothing without a marker", () => {
    const git = (args) => ({
      status: args[0] === "fetch" ? 128 : 0,
      stdout: "",
      stderr: "fatal: couldn't find remote ref",
    });
    expect(failedBelow(git, marker.redCommit)).toEqual([]);
  });
});

describe("the report of a choice (ADR-1211)", () => {
  const C = "scripts/quality/test/c.test.mjs";
  const made = {
    tested: { run: 7, tree: "t" },
    sets: [{ place: "main", run: 3 }],
    files: [A, B, C],
    choice: {
      proven: new Map([[A, { run: 3 }]]),
      unproven: new Map([
        [B, { reason: "function_changed", detail: "x" }],
        [C, { reason: "no_record", detail: "y" }],
      ]),
    },
    units: ["packages/one", "packages/two/test/d.test.ts"],
    profile: { weights: { [A]: 9_000 }, defaultWeight: 1_500 },
    landingFollows: false,
  };
  const record = choiceRecord(made);
  const before = (over = {}) => choiceRecord({ ...made, landingFollows: true, ...over });

  it("counts what the run selects beside what has no proof, with the same times", () => {
    expect(record).toMatchObject({
      all: { files: 3, seconds: 12 },
      selected: { files: 2, seconds: 11 },
      unproven: { files: 2, seconds: 3 },
      reasons: { function_changed: 1, no_record: 1 },
    });
    expect(choiceMarkdown(record, false)).toContain("Without a proof: 2 files, 3 s");
    expect(choiceMarkdown(record, false)).toContain("changes nothing");
    expect(choiceMarkdown(record, true)).toContain("only the files without a proof");
    expect(readChoice(JSON.stringify(record))).toEqual(record);
    expect(() => readChoice("{}")).toThrow("ci_proof_choice_contract");
  });

  it("starts as many shards as the files without a proof need, at least one and at most all", () => {
    const shards = (seconds) => shardsOf({ remaining: { seconds } }, 6);
    expect(shards(0)).toEqual([1]);
    expect(shards(600)).toEqual([1]);
    expect(shards(601)).toEqual([1, 2]);
    expect(shards(90_000)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("names its proven files for its own tree only", () => {
    expect(leftOutOn(record, "t")).toEqual(new Set([A]));
    expect(() => leftOutOn(record, "another")).toThrow("ci_proof_choice_tree");
  });

  it("leaves the landing that follows what its change does not hold, and calls it unproven (ADR-1226)", () => {
    expect(before()).toMatchObject({
      unproven: { files: 2 },
      remaining: { files: 1, seconds: 2 },
      proven: [[A, 3]],
      left: [C],
    });
    expect(leftOutOn(before(), "t")).toEqual(new Set([A, C]));
    expect(choiceMarkdown(before(), true)).toContain("outside the change's units: 1 files");
    // Without a landing nothing runs it later, and a change that selects every test has no outside.
    for (const whole of [record, before({ units: null })]) {
      expect(whole).toMatchObject({ remaining: { files: 2, seconds: 3 }, left: [] });
      expect(leftOutOn(whole, "t")).toEqual(new Set([A]));
    }
  });

  it("is no run of every test when it leaves out a file, proven or not", () => {
    const nothing = { ...made.choice, proven: new Map() };
    expect(leavesOut(record)).toBe(true);
    expect(leavesOut(before({ choice: nothing }))).toBe(true);
    expect(leavesOut(choiceRecord({ ...made, choice: nothing }))).toBe(false);
  });

  it("names as a miss only a failed file that it called proven", () => {
    const judged = (files, everyResult = true) =>
      missesRecord(record, { attempt: 2, failedFiles: new Set(files), everyResult });
    expect(judged([A, B])).toMatchObject({
      attempt: 2,
      complete: true,
      failed: 2,
      missed: [{ file: A, run: 3 }],
    });
    expect(judged([B])).toMatchObject({ complete: true, failed: 1, missed: [] });
    // Tests failed, so a run that names no failed file, or not all of them, is unknown.
    expect(judged([])).toMatchObject({ complete: false, missed: [] });
    expect(judged([B], false)).toMatchObject({ complete: false, missed: [] });
  });
});
