import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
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
]);
const setOf = (...ledgers) => createProofSet({ ledgers, functions, head: HEAD });

describe("the proof set a run leaves (ADR-1211)", () => {
  it("comes back as it was written, with everything a comparison reads", async () => {
    const set = setOf(ledger());
    const read = await unpackProofSet(await packProofSet(set));
    expect(read.failed).toEqual(new Map());
    expect(read.origins).toHaveLength(1);
    const [{ proofs, outputs, ...origin }] = read.origins;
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
    });
    expect([...origins[0].proofs.keys()]).toEqual([A]);
  });

  it.each([["partial"], ["reduced"]])("takes only the failures of a %s ledger", (kind) => {
    const { origins, failed } = setOf(ledger({ [kind]: true }, { [A]: "failed", [B]: "passed" }));
    expect(origins).toEqual([]);
    expect([...failed.keys()]).toEqual([A]);
  });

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
