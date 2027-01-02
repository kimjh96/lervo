import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { mergeExactly } from "../ci-current-merge.mjs";
import { gitIn } from "../lib/ci-proof-git.mjs";
import { falseMarks, joinTries } from "../lib/ci-proof-marks.mjs";
import { createProofRecord, packProofRecord, proofRecordName } from "../lib/ci-proof-record.mjs";
import { readShadowState, writeShadowState } from "../lib/ci-proof-shadow-state.mjs";
import { compareTrees } from "../lib/ci-proof-trees.mjs";
import { checkOutTree, readTries, refuseTry, runTries } from "../lib/ci-proof-tries.mjs";
import { TIMES } from "../lib/ci-proof-verdict.mjs";
import { createCiTestLedger } from "../lib/ci-test-ledger.mjs";
import { createProofRepository } from "./fixtures/ci-proof-repository.mjs";

const NO_BUILDERS = { files: new Set(), packages: [] };

const TEST = "packages/one/test/a.test.ts";
const SOURCE = "packages/one/src/a.ts";
const RECORDER = "scripts/quality/lib/ci-proof-recorder.mjs";
const source = (ran, never) =>
  `export function ran() {\n  return ${ran};\n}\nexport function never() {\n  return ${never};\n}\n`;

let repository;
let output;
let git;
beforeEach(async () => {
  repository = await createProofRepository();
  git = gitIn(repository.root);
  output = await mkdtemp(resolve(tmpdir(), "lervo-ci-proof-tries-"));
});
afterEach(() => Promise.all([repository.remove(), rm(output, { recursive: true, force: true })]));

const treeOf = (commit) => git(["rev-parse", `${commit}^{tree}`]);

const processRecord = (over) => ({
  ppid: 1,
  inputs: [],
  reads: [],
  modules: [],
  absent: [],
  listings: {},
  trees: [],
  writes: [],
  dependencies: [],
  host: [],
  children: [],
  external: [],
  counts: {},
  notes: [],
  truncated: false,
  invocation: [],
  ...over,
});

/** What one run of Vitest leaves below `directory`: a ledger and a function record. */
async function leaveRun(
  directory,
  { result = "passed", ran = ["", "ran"], recorded = true, setup = true },
) {
  const shard = { index: 1, count: 1 };
  const ledger = createCiTestLedger({
    results: [
      {
        file: TEST,
        result,
        tests: { passed: 1, failed: 0, skipped: 0, pending: 0 },
        failures: result === "failed" ? [{ test: "a", error: "b" }] : [],
        durationMs: 1_500,
        collectMs: 500,
      },
    ],
    records: [
      processRecord({ pid: 2, role: "worker", file: TEST, end: "file", modules: [TEST, SOURCE] }),
      ...(setup
        ? [processRecord({ pid: 1, role: "setup", file: "<global setup>", end: "setup" })]
        : []),
    ],
    tracked: new Set([TEST, SOURCE]),
    generated: { bundles: [], validators: new Map() },
    workspaces: new Map(),
    toolchain: { digest: "d", components: { runtime: "node", platform: "ubuntu" } },
    changes: null,
    run: { id: "1", attempt: "1", revision: "r", observedAt: "2027-01-01T00:00:00Z", shard },
  });
  await mkdir(resolve(directory, "ledger"), { recursive: true });
  await writeFile(resolve(directory, "ledger/ledger-shard-1-of-1.json"), JSON.stringify(ledger));
  const record = createProofRecord({
    run: ledger.run,
    files: [TEST],
    records: recorded ? [{ file: TEST, modules: [[SOURCE, ran]] }] : [],
  });
  await mkdir(resolve(directory, "functions"), { recursive: true });
  await writeFile(
    resolve(directory, "functions", proofRecordName(shard)),
    await packProofRecord(record),
  );
}

describe("one tree in its own job (ADR-1183, step 3)", () => {
  it("puts a commit in the checkout, and makes a merge of CI again from its parents", async () => {
    const start = await repository.commit({ "a.txt": "1" });
    const head = await repository.commit({ "b.txt": "1" });
    git(["checkout", "--quiet", "--detach", start]);
    const base = await repository.commit({ "c.txt": "1" });
    const merge = mergeExactly(head, base, git);
    const tree = treeOf(merge);
    git(["remote", "add", "origin", repository.root]);
    git(["checkout", "--quiet", "--detach", start]);
    expect(checkOutTree({ git, revision: base, tree: treeOf(base), parents: [start] })).toBe(true);
    expect(git(["rev-parse", "HEAD"])).toBe(base);
    const unknown = "f".repeat(40);
    expect(checkOutTree({ git, revision: unknown, tree, parents: [base, head] })).toBe(true);
    expect(git(["rev-parse", "HEAD"])).toBe(merge);
    expect(checkOutTree({ git, revision: unknown, tree: unknown, parents: [base, head] })).toBe(
      false,
    );
  });

  it("runs the files that the tree has three times, each recorded in its own folder", async () => {
    await repository.commit({ [RECORDER]: "", [TEST]: "" });
    const calls = [];
    const run = (command, args, { env }) =>
      calls.push([args.at(-1), env.LERVO_CI_TEST_LEDGER_DIRECTORY, env.LERVO_CI_TEST_FUNCTIONS]);
    await runTries({
      root: repository.root,
      directory: output,
      tree: "t",
      files: [TEST, "gone.test.ts"],
      run,
    });
    expect(calls).toEqual(
      Array.from({ length: TIMES }, (_, index) => [TEST, resolve(output, String(index + 1)), "on"]),
    );
    expect(JSON.parse(await readFile(resolve(output, "try.json"), "utf8"))).toEqual({ tree: "t" });
  });

  it("says that the tree has no recorder, or that the job was cut off", async () => {
    await repository.commit({ [TEST]: "" });
    const saved = async () => JSON.parse(await readFile(resolve(output, "try.json"), "utf8"));
    const options = { root: repository.root, directory: output, tree: "t", files: [TEST] };
    await runTries({ ...options, run: () => expect.unreachable() });
    expect(await saved()).toEqual({ tree: "t", code: "recorder_missing" });
    await repository.commit({ [RECORDER]: "" });
    const cut = () => {
      throw new Error("cut");
    };
    await expect(runTries({ ...options, run: cut })).rejects.toThrow("cut");
    expect(await saved()).toEqual({ tree: "t", code: "cut_off" });
  });
});

describe("marking a failure from what its trees left", () => {
  const runtime = "node; ubuntu";

  /** The mark of one failure after `after` and `beside` were written, with the pass recorded as `pass`. */
  async function passMark({
    after = source(1, 1),
    beside = {},
    pass = {},
    over = {},
    failedRuns = ["failed", "failed", "failed"],
  }) {
    const before = treeOf(await repository.commit({ [SOURCE]: source(1, 1), [TEST]: "" }));
    const tree = treeOf(await repository.commit({ [SOURCE]: after, ...beside }));
    for (let time = 1; time <= TIMES; time += 1) {
      await leaveRun(resolve(output, "before", String(time)), pass);
      await leaveRun(resolve(output, "failed", String(time)), { result: failedRuns[time - 1] });
    }
    for (const [name, each] of [
      ["before", before],
      ["failed", tree],
    ])
      await writeFile(resolve(output, name, "try.json"), JSON.stringify({ tree: each }));
    const entry = {
      file: TEST,
      tree,
      runtime,
      asked: 1,
      passes: [{ run: 1, tree: before, runtime, ...over }],
    };
    const joined = joinTries({
      entry,
      tries: await readTries(output),
      root: repository.root,
      entries: new Map(),
      builders: NO_BUILDERS,
    });
    return { joined, pass: joined.passes[0] };
  }

  it("ends the proof by a module that the test loaded", async () => {
    const { joined, pass } = await passMark({ after: source(2, 1) });
    expect(pass.endedBy).toEqual([{ reason: "input_changed", detail: SOURCE }]);
    expect(pass.outcomes).toHaveLength(TIMES);
    expect(joined.failed).toEqual(
      Array.from({ length: TIMES }, () => ({
        result: "failed",
        failures: [{ test: "a", error: "b" }],
      })),
    );
  });

  it("ends it by a function that did not run too, which another run may run (ADR-1228)", async () => {
    expect((await passMark({ after: source(1, 2) })).pass.endedBy).toEqual([
      { reason: "input_changed", detail: SOURCE },
    ]);
  });

  it("keeps the proof when only a file changed that the test never used", async () => {
    const beside = { "packages/one/src/b.ts": source(2, 1) };
    expect((await passMark({ beside })).pass.endedBy).toEqual([]);
  });

  it("compares the tools of the two runs themselves", async () => {
    const over = { runtime: "node before; ubuntu" };
    const beside = { "README.md": "Other." };
    expect((await passMark({ beside, over })).pass.endedBy).toEqual([
      { reason: "environment_changed", detail: "node before; ubuntu is node; ubuntu" },
    ]);
  });

  it("leaves a pass unknown that does not pass there", async () => {
    const pass = { result: "failed" };
    expect((await passMark({ after: source(2, 1), pass })).pass.unknown).toBe(
      "does_not_pass_there",
    );
  });

  it("leaves a pass unknown that left no functions", async () => {
    const pass = { recorded: false };
    expect((await passMark({ after: source(2, 1), pass })).pass.unknown).toBe(
      "functions_unrecorded",
    );
  });

  it("leaves a pass unknown whose run did not record the global setup", async () => {
    const pass = { setup: false };
    expect((await passMark({ after: source(2, 1), pass })).pass.unknown).toBe("setup_unrecorded");
  });

  it("counts a file that passed in two whole runs and would have run as a false mark", async () => {
    const before = treeOf(await repository.commit({ [SOURCE]: source(1, 1), [TEST]: "" }));
    const after = treeOf(await repository.commit({ [SOURCE]: source(2, 1) }));
    await leaveRun(resolve(output, "one", "1"), {});
    await writeFile(resolve(output, "one", "try.json"), JSON.stringify({ tree: before }));
    const [run] = (await readTries(output)).get(before).runs;
    const count = (result) =>
      falseMarks({
        before: [run],
        after: new Map([[TEST, { result }]]),
        trees: compareTrees(repository.root, before, after),
        entries: new Map(),
        builders: NO_BUILDERS,
        environmentChanged: null,
      });
    expect(count("passed")).toEqual({
      files: 1,
      seconds: 2,
      marked: 1,
      markedSeconds: 2,
      unrecorded: 0,
      reasons: { input_changed: 1 },
    });
    expect(count("failed")).toMatchObject({ files: 0, marked: 0 });
  });
});

describe("the state one sweep leaves for the next", () => {
  const own = { head_branch: "main", head_repository_id: 1, repository_id: 1 };
  const artifact = (id, run, over = {}) => ({
    id,
    expired: false,
    workflow_run: { ...own, id: run },
    ...over,
  });
  const read = (artifacts, state) =>
    readShadowState({
      repository: "o/r",
      directory: output,
      request: async () => ({ artifacts }),
      download: async ({ runId, directory }) => writeShadowState(directory, { ...state, runId }),
    });

  it("goes on from the newest one of main, and starts anew only when there is none", async () => {
    const state = { contract: "lervo-ci-proof-shadow-v1", failures: [], read: {}, wholeRuns: [] };
    const fork = artifact(9, 90, { workflow_run: { ...own, id: 90, head_repository_id: 2 } });
    const branch = artifact(8, 80, { workflow_run: { ...own, id: 80, head_branch: "noel/x" } });
    const listed = [artifact(5, 50), artifact(6, 60), branch, fork];
    expect(await read(listed, state)).toMatchObject({ from: 60, state: { runId: 60 } });
    expect(await read([branch, fork], state)).toEqual({ from: null, state });
    await expect(read(listed, { ...state, contract: "other" })).rejects.toThrow(
      "ci_proof_shadow_contract",
    );
  });
});

it("writes why a tree ran nothing into a folder that is not there yet", async () => {
  const directory = resolve(output, "a/b");
  await refuseTry(directory, "t", "tree_differs");
  expect((await readTries(dirname(directory))).get("t")).toEqual({ code: "tree_differs" });
});
