import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CARRIED_FILE } from "../lib/ci-proof-choice-report.mjs";
import {
  MAXIMUM_ORIGINS,
  PROOF_SET_ARTIFACT,
  PROOF_SET_FILE,
  createProofSet,
  packProofSet,
  unpackProofSet,
} from "../lib/ci-proof-set.mjs";
import { readProofSets } from "../lib/ci-proof-sources.mjs";
import { CI_TEST_LEDGER_CONTRACT } from "../lib/ci-test-ledger.mjs";

const A = "packages/one/test/a.test.ts";
const B = "packages/one/test/b.test.ts";
const C = "packages/two/test/c.test.ts";
const SOURCE = "packages/one/src/index.ts";
const BUILT = "packages/one/dist/index.js";
const HEAD = "a".repeat(40);
const TREE = "b".repeat(40);

/** One shard's ledger: `a` read its source, a built file, and a listing. */
const ledger = (over = {}, results = { [A]: "passed", [B]: "passed" }) => ({
  contract: CI_TEST_LEDGER_CONTRACT,
  run: { id: "7", revision: HEAD, tree: TREE, parents: [HEAD], shard: { index: 1, count: 6 } },
  toolchain: { components: { runtime: "node 22", platform: "linux" } },
  paths: [A, SOURCE, BUILT, "packages/one/fixtures", "pnpm:yaml@2.0.0", "missing.json"],
  buildOutputs: [{ output: 2, sources: [1] }],
  setup: {
    inputs: [1],
    read: [1],
    listings: [[3, "plain", "digest"]],
    trees: [],
    absent: [],
    dependencies: [4],
    unobserved: {},
    uncacheableReasons: [],
  },
  files: Object.entries(results).map(([file, result]) => ({
    file,
    result,
    durationMs: 5,
    collectMs: 1,
    inputs: [0, 1, 2],
    read: [1],
    listings: [[3, "plain", "digest"]],
    trees: [3],
    absent: [5],
    dependencies: [4],
    uncacheableReasons: ["network"],
  })),
  ...over,
});
const functions = new Map([
  [A, new Map([[SOURCE, ["", "run"]]])],
  [B, new Map([[SOURCE, [""]]])],
  [C, new Map([[SOURCE, [""]]])],
]);
/** What a choice over sets that name nothing carries. */
const NOTHING = { origins: [], failed: new Map(), countsFrom: 0 };
const ONE_SHARD = { ...ledger().run, shard: { index: 1, count: 1 } };
const setOf = (...ledgers) =>
  createProofSet({ ledgers, functions, head: HEAD, run: 7, carried: NOTHING });

describe("the proof set a run leaves (ADR-1211)", () => {
  it("comes back as it was written, with everything a comparison reads", async () => {
    const set = setOf(ledger());
    const read = await unpackProofSet(await packProofSet(set));
    expect(read.failed).toEqual(new Map());
    expect(read.origins).toHaveLength(1);
    const [{ proofs, outputs, setup, ...origin }] = read.origins;
    expect(setup).toEqual({
      inputs: [SOURCE],
      read: [SOURCE],
      listings: [["packages/one/fixtures", "plain"]],
      trees: [],
      absent: [],
      dependencies: ["pnpm:yaml@2.0.0"],
      uncacheableReasons: [],
    });
    expect(origin).toEqual({
      run: 7,
      head: HEAD,
      revision: HEAD,
      tree: TREE,
      parents: [HEAD],
      runtime: "node 22; linux",
    });
    expect(outputs).toEqual(new Map([[BUILT, [SOURCE]]]));
    expect([...proofs.keys()]).toEqual([A, B]);
    expect(proofs.get(A)).toEqual({
      file: A,
      inputs: [A, SOURCE, BUILT],
      read: [SOURCE],
      listings: [["packages/one/fixtures", "plain"]],
      trees: ["packages/one/fixtures"],
      absent: ["missing.json"],
      dependencies: ["pnpm:yaml@2.0.0"],
      uncacheableReasons: ["network"],
      modules: new Map([[SOURCE, ["", "run"]]]),
    });
  });

  it("says that the setup was not recorded, also in a set from before it was", async () => {
    const set = setOf(ledger({ setup: undefined }));
    expect(set.origins[0].setup).toBeNull();
    const [{ setup: _setup, ...older }] = set.origins;
    const read = await unpackProofSet(await packProofSet({ ...set, origins: [older] }));
    expect(read.origins[0].setup).toBeNull();
  });

  it("holds no proof for a file that failed, and names it with its run", () => {
    const { origins, failed } = setOf(ledger({}, { [A]: "failed", [B]: "passed" }));
    expect([...origins[0].proofs.keys()]).toEqual([B]);
    expect(failed).toEqual(new Map([[A, 7]]));
  });

  it("holds no proof for a pass whose functions nobody recorded", () => {
    const { origins } = createProofSet({
      ledgers: [ledger()],
      functions: new Map([[A, functions.get(A)]]),
      head: HEAD,
      run: 7,
      carried: NOTHING,
    });
    expect([...origins[0].proofs.keys()]).toEqual([A]);
  });

  it.each([["partial"], ["reduced"], ["unnamedFailure"]])(
    "takes only the failures of a %s ledger",
    (kind) => {
      const { origins, failed } = setOf(ledger({ [kind]: true }, { [A]: "failed", [B]: "passed" }));
      expect(origins).toEqual([]);
      expect([...failed.keys()]).toEqual([A]);
    },
  );

  it("refuses a set of another contract, and one that hands Git something else than an object", async () => {
    const { gzipSync } = await import("node:zlib");
    await expect(unpackProofSet(gzipSync(`{"contract":"other"}`))).rejects.toThrow(
      "ci_proof_set_contract",
    );
    const set = setOf(ledger());
    set.origins[0].tree = "--output=file";
    await expect(unpackProofSet(await packProofSet(set))).rejects.toThrow("ci_proof_set_invalid");
  });
});

describe("the older proofs that a set carries on (ADR-1211, decision 1)", () => {
  const older = (over = {}) => ({
    origins: [
      {
        ...setOf(ledger({}, { [A]: "passed", [C]: "passed" })).origins[0],
        run: 3,
        tree: "c".repeat(40),
      },
    ],
    failed: new Map([[C, 2]]),
    countsFrom: 1,
    ...over,
  });
  const carrying = (carried, ...ledgers) =>
    createProofSet({ ledgers, functions, head: HEAD, run: 7, carried });
  const held = ({ origins }) =>
    Object.fromEntries(origins.map(({ run, proofs }) => [run, [...proofs.keys()]]));
  const whole = (results) => ledger({ run: ONE_SHARD }, results);

  it("keeps them with the run and the tree that passed them, beside what ran here", () => {
    const set = carrying(older(), whole({ [A]: "passed", [B]: "passed" }));
    expect(held(set)).toEqual({ 7: [A, B], 3: [C] });
    expect(set.origins.find(({ run }) => run === 3).tree).toBe("c".repeat(40));
    expect(set.failed).toEqual(new Map([[C, 2]]));
    expect(set.countsFrom).toBe(1);
  });

  it("drops the one of a file that failed here, and keeps the newest failure of each file", () => {
    const set = carrying(older({ failed: new Map([[A, 2]]) }), whole({ [A]: "failed" }));
    expect(held(set)).toEqual({ 3: [C] });
    expect(set.failed).toEqual(new Map([[A, 7]]));
  });

  it.each([
    ["no choice was made", null, [whole()]],
    ["a shard left no ledger", older(), [ledger()]],
    ["a shard was cut off", older(), [whole(), ledger({ run: ONE_SHARD, partial: true })]],
    [
      "a shard failed for no file",
      older(),
      [whole(), ledger({ run: ONE_SHARD, unnamedFailure: true })],
    ],
    ["no shard left a ledger", older(), []],
  ])("lets no pass from before the run count when %s", async (_, carried, ledgers) => {
    const set = carrying(carried, ...ledgers);
    expect(set.countsFrom).toBe(7);
    expect((await unpackProofSet(await packProofSet(set))).countsFrom).toBe(7);
  });

  it("holds the origins with the most proofs when there are too many to compare", () => {
    const [origin] = older().origins;
    const small = { ...origin, run: 2, proofs: new Map([[C, { file: C }]]) };
    const many = Array.from({ length: MAXIMUM_ORIGINS }, () => origin);
    const set = carrying(older({ origins: [small, ...many] }), ledger({ run: ONE_SHARD }, {}));
    expect(set.origins).toHaveLength(MAXIMUM_ORIGINS);
    expect(set.origins.some(({ run }) => run === 2)).toBe(false);
  });
});

describe("the command that writes the set (ADR-1211)", () => {
  let directory;
  beforeAll(async () => {
    directory = await mkdtemp(resolve(tmpdir(), "lervo-ci-proof-set-"));
  });
  afterAll(() => rm(directory, { recursive: true, force: true }));
  const command = fileURLToPath(new URL("../ci-proof-set.mjs", import.meta.url));

  /** The set of run 7, whose shards left `ledgers` and no function record, after a choice of `carried`. */
  async function written(name, { ledgers = [], carried }) {
    const at = (part) => resolve(directory, name, part);
    for (const part of ["records", "choice"]) await mkdir(at(part), { recursive: true });
    for (const { run, ...rest } of ledgers)
      await writeFile(
        at(`records/ledger-shard-${run.shard.index}-of-${run.shard.count}.json`),
        JSON.stringify({ run, ...rest }),
      );
    if (carried) await writeFile(at(`choice/${CARRIED_FILE}`), await packProofSet(carried));
    execFileSync(process.execPath, [command, at("records"), at("choice"), at("set")], {
      env: { ...process.env, HEAD_SHA: HEAD, GITHUB_RUN_ID: "7" },
    });
    return unpackProofSet(await readFile(at(`set/${PROOF_SET_FILE}`)));
  }

  it("names a failure also when nothing in the run is a proof", async () => {
    const ledgers = [ledger({ run: ONE_SHARD }, { [A]: "failed" })];
    const { origins, failed, countsFrom } = await written("failed", { ledgers, carried: NOTHING });
    expect(origins).toEqual([]);
    expect(failed).toEqual(new Map([[A, 7]]));
    expect(countsFrom).toBe(0);
  });

  it("says that no older pass counts when no shard left a ledger or no choice was made", async () => {
    expect((await written("no-ledger", { carried: NOTHING })).countsFrom).toBe(7);
    const ledgers = [ledger({ run: ONE_SHARD })];
    expect((await written("no-choice", { ledgers })).countsFrom).toBe(7);
  });
});

describe("finding the proof sets of a run (ADR-1211, decision 2)", () => {
  let directory;
  beforeAll(async () => {
    directory = await mkdtemp(resolve(tmpdir(), "lervo-ci-proof-sets-"));
  });
  afterAll(() => rm(directory, { recursive: true, force: true }));

  const artifact = (id, branch, over = {}, run = {}) => ({
    expired: false,
    workflow_run: { id, head_branch: branch, repository_id: 1, head_repository_id: 1, ...run },
    ...over,
  });
  const on = (place, branch) => ({ place, holds: (run) => run.head_branch === branch });

  async function read(artifacts, places, bytes) {
    const asked = [];
    const sets = await readProofSets({
      repository: "owner/name",
      places,
      directory,
      request: async (path) => {
        expect(path).toContain(`name=${PROOF_SET_ARTIFACT}`);
        return { artifacts };
      },
      download: async ({ runId, names, directory: target }) => {
        asked.push(runId);
        expect(names).toEqual([PROOF_SET_ARTIFACT]);
        await mkdir(target, { recursive: true });
        await writeFile(resolve(target, PROOF_SET_FILE), bytes ?? (await packProofSet(setOf())));
      },
    });
    return { asked, sets };
  }

  it("takes the newest set of each place, each run once, and leaves nothing behind", async () => {
    const { asked, sets } = await read(
      [artifact(3, "main"), artifact(9, "main"), artifact(5, "haru/a"), artifact(4, "haru/a")],
      [on("main", "main"), on("branch", "haru/a"), on("joined_head", "main"), on("branch", "gone")],
    );
    expect(asked.toSorted()).toEqual([5, 9]);
    expect(sets.map(({ place, run }) => [place, run])).toEqual([
      ["main", 9],
      ["branch", 5],
    ]);
    expect(await readdir(directory)).toEqual([]);
  });

  it("takes none from a fork, which can name its branch main, and none that GitHub dropped", async () => {
    const { asked } = await read(
      [artifact(9, "main", {}, { head_repository_id: 2 }), artifact(8, "main", { expired: true })],
      [on("main", "main")],
    );
    expect(asked).toEqual([]);
  });

  it("fails on a set that does not read, because it may name a failure", async () => {
    await expect(read([artifact(9, "main")], [on("main", "main")], "cut off")).rejects.toThrow();
  });
});
