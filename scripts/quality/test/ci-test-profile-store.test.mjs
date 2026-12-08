import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterEach, expect, it } from "vitest";

import { readCiTestDurationProfile } from "../lib/ci-test-duration-profile.mjs";
import { CI_TEST_LEDGER_CONTRACT } from "../lib/ci-test-ledger.mjs";
import {
  CI_TEST_PROFILE_STORE_CONTRACT,
  CI_TEST_PROFILE_WINDOW,
  readCiTestProfileStore,
  readCiTestStoredProfile,
  recordCiTestProfileRun,
} from "../lib/ci-test-profile-store.mjs";
import CiTestSequencer from "../lib/ci-test-sequencer.mjs";
import { assignCiTestShards } from "../lib/ci-test-shards.mjs";

const script = resolve(import.meta.dirname, "../ci-test-profile.mjs");
const root = resolve(import.meta.dirname, "../../..");
const committed = readCiTestDurationProfile({
  schemaVersion: 2,
  defaultWeight: 700,
  weights: { "tests/old-slow.test.ts": 120_000 },
});
const paths = Array.from({ length: 60 }, (_, i) => `tests/${i}.test.ts`);
const measuredRun = (runId, extra = {}) => ({
  runId,
  revision: "a".repeat(40),
  complete: true,
  weights: new Map([
    ["tests/old-slow.test.ts", 120_000],
    ...paths.map((path) => [path, 700]),
    ...Object.entries(extra),
  ]),
});
const directories = [];
const temporary = async () => {
  const directory = await mkdtemp(resolve(tmpdir(), "lervo-ci-test-profile-"));
  directories.push(directory);
  return directory;
};

afterEach(async () => {
  delete process.env.LERVO_CI_TEST_PROFILE;
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

it("places a new slow file by its measured time one main run after it lands", () => {
  // 2026-12-08: a 294 s file the committed profile lacked weighed the default and landed in a
  // shard with four more unprofiled files, which took 721 s against 304 to 480 s for the others.
  const slow = "apps/cli/test/memory-six-month-simulation.test.ts";
  const { profile, unprofiled } = recordCiTestProfileRun({
    runs: [],
    run: measuredRun("100", { [slow]: 294_000, "tests/quick-new.test.ts": 2_000 }),
    committed,
    observedAt: "2026-12-08",
  });
  expect(profile.weights[slow]).toBe(294_000);
  expect(unprofiled).toEqual([{ path: slow, time: 294_000 }]);

  const files = [...paths, slow, "tests/old-slow.test.ts"].map((path) => ({ id: path, path }));
  const shards = assignCiTestShards(files, readCiTestDurationProfile(profile), 6);
  expect(shards.find((shard) => shard.includes(slow))).toEqual([slow]);
  // The committed profile weighs it 700 ms, so it shares a shard with other files.
  const stale = assignCiTestShards(files, committed, 6);
  expect(stale.find((shard) => shard.includes(slow)).length).toBeGreaterThan(1);
});

it("keeps the newest runs of the window, one entry per run, and reads its own store back", () => {
  let runs = [];
  for (const runId of ["5", "1", "7", "3", "2", "6", "4"]) {
    const recorded = recordCiTestProfileRun({
      runs,
      run: measuredRun(runId),
      committed,
      observedAt: "2026-12-08",
    });
    runs = readCiTestProfileStore(JSON.parse(JSON.stringify(recorded.store)));
  }
  expect(runs.map(({ runId }) => runId)).toEqual(["7", "6", "5", "4", "3"]);
  const again = recordCiTestProfileRun({
    runs,
    run: measuredRun("6", { "tests/new.test.ts": 40_000 }),
    committed,
    observedAt: "2026-12-08",
  });
  expect(again.store.runs.map(({ runId }) => runId)).toEqual(["7", "6", "5", "4", "3"]);
  expect(again.store.runs[1].weights["tests/new.test.ts"]).toBe(40_000);
  expect(again.profile.sources.map(({ runId }) => runId)).toEqual(["7", "6", "5", "4", "3"]);
});

it("rejects a store or a handed profile that is not what a main run wrote", () => {
  const run = { runId: "1", revision: "r", complete: true, weights: { "a.test.ts": 1 } };
  for (const value of [
    undefined,
    { contract: "other", runs: [] },
    { contract: CI_TEST_PROFILE_STORE_CONTRACT, runs: Array(CI_TEST_PROFILE_WINDOW + 1).fill(run) },
    { contract: CI_TEST_PROFILE_STORE_CONTRACT, runs: [{ ...run, runId: "1; rm" }] },
    { contract: CI_TEST_PROFILE_STORE_CONTRACT, runs: [{ ...run, weights: { "a.test.ts": -1 } }] },
    { contract: CI_TEST_PROFILE_STORE_CONTRACT, runs: [{ ...run, complete: "yes" }] },
  ])
    expect(() => readCiTestProfileStore(value)).toThrow("ci_test_profile_store_invalid");
  const { profile } = recordCiTestProfileRun({
    runs: [],
    run: measuredRun("9"),
    committed,
    observedAt: "2026-12-08",
  });
  expect(readCiTestStoredProfile(profile)).toBe(profile);
  for (const value of [
    // A committed version 1 profile the sequencer would read, but no main run wrote.
    { schemaVersion: 1, durations: {}, sources: [{ runId: "1", revision: "r" }] },
    { ...profile, sources: [] },
    { ...profile, sources: [{ runId: "1; rm", revision: "r" }] },
    { ...profile, weights: { "a.test.ts": Number.NaN } },
  ])
    expect(() => readCiTestStoredProfile(value)).toThrow("ci_duration_profile_invalid");
});

it("lets the sequencer place by the profile the plan handed it", async () => {
  const slow = "scripts/quality/test/handed-slow.test.mjs";
  const files = [...paths.slice(0, 20), slow].map((path) => ({
    project: { name: "" },
    moduleId: resolve(root, path),
  }));
  const sort = async () =>
    new CiTestSequencer({
      config: { root },
      cache: { getFileTestResults() {}, getFileStats() {} },
    }).sort(files);
  process.env.LERVO_CI_TEST_PROFILE = JSON.stringify({
    schemaVersion: 2,
    defaultWeight: 700,
    sources: [{ runId: "1", revision: "r" }],
    weights: { [slow]: 294_000 },
  });
  expect((await sort())[0].moduleId).toBe(resolve(root, slow));
  delete process.env.LERVO_CI_TEST_PROFILE;
  expect((await sort())[0].moduleId).not.toBe(resolve(root, slow));
});

async function writeLedgers(directory, runId, files) {
  for (const [index, shard] of files.entries()) {
    await mkdir(resolve(directory, `lervo-ci-test-ledger-${index + 1}`), { recursive: true });
    await writeFile(
      resolve(
        directory,
        `lervo-ci-test-ledger-${index + 1}`,
        `ledger-shard-${index + 1}-of-2.json`,
      ),
      JSON.stringify({
        contract: CI_TEST_LEDGER_CONTRACT,
        run: { id: runId, revision: "b".repeat(40), shard: { index: index + 1, count: 2 } },
        files: shard.map(([file, durationMs]) => ({
          file,
          result: "passed",
          durationMs,
          collectMs: 0,
        })),
      }),
    );
  }
}

function runScript(args, directory) {
  const output = resolve(directory, "output");
  const result = spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: resolve(directory, "summary"),
    },
  });
  return { result, output };
}

it("records a main run's times into the store and hands them to the next plan", async () => {
  const directory = await temporary();
  const ledgers = resolve(directory, "ledgers");
  const store = resolve(directory, "store");
  const slow = "scripts/quality/test/new-slow.test.mjs";
  await writeLedgers(ledgers, "4801", [
    [[slow, 61_000]],
    [["scripts/quality/test/quick.test.mjs", 900]],
  ]);

  const empty = runScript(["select", store], directory);
  expect(empty.result.status).toBe(0);
  expect(await readFile(empty.output, "utf8")).toBe("testProfile=\n");

  const recorded = runScript(["record", ledgers, store], directory);
  expect(recorded.result.status).toBe(0);
  expect(await readFile(recorded.output, "utf8")).toContain("recorded=true\n");
  expect(await readFile(resolve(directory, "summary"), "utf8")).toContain(`\`${slow}\`: 61 s`);

  await rm(resolve(directory, "output"));
  const selected = runScript(["select", store], directory);
  const line = (await readFile(selected.output, "utf8")).trim();
  const profile = readCiTestStoredProfile(JSON.parse(line.slice("testProfile=".length)));
  expect(profile.weights[slow]).toBe(61_000);
  expect(profile.sources).toEqual([{ runId: "4801", revision: "b".repeat(40) }]);
});

it("never fails a run: an unreadable store hands no profile and a failed record saves nothing", async () => {
  const directory = await temporary();
  const store = resolve(directory, "store");
  await mkdir(store);
  await writeFile(resolve(store, "profile.json"), "{");
  const selected = runScript(["select", store], directory);
  expect(selected.result.status).toBe(0);
  expect(await readFile(selected.output, "utf8")).toMatch(/testProfile=\n$/u);
  expect(selected.result.stdout).toContain("::warning::Test placement profile not read");

  // A profile that parses but fails validation would break every shard's sequencer if handed on.
  await rm(resolve(directory, "output"));
  await writeFile(
    resolve(store, "profile.json"),
    JSON.stringify({
      schemaVersion: 2,
      defaultWeight: 700,
      sources: [{ runId: "1", revision: "r" }],
      weights: { "a.test.ts": -5 },
    }),
  );
  const invalid = runScript(["select", store], directory);
  expect(invalid.result.status).toBe(0);
  expect(await readFile(invalid.output, "utf8")).toMatch(/^testProfile=\n$/u);
  expect(invalid.result.stdout).toContain("::warning::Test placement profile not read");

  await rm(resolve(directory, "output"));
  const failed = runScript(["record", resolve(directory, "no-ledgers"), store], directory);
  expect(failed.result.status).toBe(0);
  expect(failed.result.stdout).toContain("::warning::Test placement profile not recorded");
  await expect(readFile(failed.output, "utf8")).rejects.toThrow();
});

it("starts the store again when the stored times do not parse or validate", async () => {
  // A failed record saves nothing, so a store it cannot read would be restored by every later
  // main run and freeze the profile.
  for (const stored of ["{", JSON.stringify({ contract: "other", runs: [] })]) {
    const directory = await temporary();
    const ledgers = resolve(directory, "ledgers");
    const store = resolve(directory, "store");
    await writeLedgers(ledgers, "4802", [[["scripts/quality/test/a.test.mjs", 1_000]]]);
    await mkdir(store);
    await writeFile(resolve(store, "runs.json"), stored);
    const recorded = runScript(["record", ledgers, store], directory);
    expect(recorded.result.status).toBe(0);
    expect(recorded.result.stdout).toContain("The stored test times were not read and start again");
    expect(await readFile(recorded.output, "utf8")).toContain("recorded=true\n");
    const runs = readCiTestProfileStore(
      JSON.parse(await readFile(resolve(store, "runs.json"), "utf8")),
    );
    expect(runs.map(({ runId }) => runId)).toEqual(["4802"]);
  }
});
