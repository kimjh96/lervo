import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { expect, it, vi } from "vitest";

import base from "../../../vitest.config.ts";
import { PROOF_RECORDING_SWITCH } from "../lib/ci-proof-record.mjs";
import { CI_TEST_LEDGER_DIRECTORY } from "../lib/ci-test-ledger-artifacts.mjs";
import { ciTestLedgerConfiguration } from "../lib/ci-test-ledger-configuration.mjs";
import CiTestLedgerReporter from "../lib/ci-test-ledger-reporter.mjs";

const root = resolve(import.meta.dirname, "../../..");
/** A nested Vitest starts a process of its own, which takes longer than one test's deadline. */
const NESTED_VITEST_TIMEOUT_MS = 60_000;
const fixture = "scripts/quality/test/fixtures/ci-test-ledger-sample.fixture.mjs";
const setupFixture = "scripts/quality/test/fixtures/ci-test-setup-reads.fixture.mjs";

/** The environment of a CI shard, without any recorder of an enclosing run. */
function shardEnvironment(directory) {
  const {
    NODE_OPTIONS: _options,
    LERVO_CI_TEST_FILE: _file,
    LERVO_CI_TEST_LEDGER: _switch,
    GITHUB_ACTIONS: _actions,
    ...rest
  } = process.env;
  return { ...rest, LERVO_CI_TEST_LEDGER_DIRECTORY: directory };
}

it(
  "writes one bounded ledger for a real Vitest run with the recorder on",
  { timeout: NESTED_VITEST_TIMEOUT_MS },
  async () => {
    const scratch = await mkdtemp(resolve(tmpdir(), "lervo-ci-ledger-run-"));
    try {
      const configuration = resolve(scratch, "vitest.config.mjs");
      const library = new URL("../lib/ci-test-ledger-configuration.mjs", import.meta.url).href;
      await writeFile(
        configuration,
        `import { ciTestLedgerConfiguration } from ${JSON.stringify(library)};
const ledger = ciTestLedgerConfiguration();
export default { root: ${JSON.stringify(root)}, cacheDir: ${JSON.stringify(resolve(scratch, "cache"))}, test: { include: [${JSON.stringify(fixture)}], ...ledger, globalSetup: [${JSON.stringify(resolve(root, setupFixture))}, ...ledger.globalSetup] } };
`,
      );
      const run = spawnSync(
        process.execPath,
        [resolve(root, "node_modules/vitest/vitest.mjs"), "run", "--config", configuration],
        // The nested run has no recorder of the enclosing one, so it starts and caches in its scratch
        // directory; its root is explicit, and nothing it writes lands in the repository.
        { cwd: scratch, env: shardEnvironment(resolve(scratch, "ledger")), encoding: "utf8" },
      );
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
      expect(run.stdout).toMatch(
        /CI test ledger: 1 files, [01] with a complete closure, \d+ process records/u,
      );
      const ledger = JSON.parse(
        await readFile(resolve(scratch, "ledger/ledger/ledger-shard-1-of-1.json"), "utf8"),
      );
      expect(ledger.toolchain.digest).toMatch(/^sha256:[a-f0-9]{64}$/u);
      // The reporter compared the trees of the start and the end.
      expect(ledger.summary.changedPaths).toEqual(expect.any(Number));
      const [file] = ledger.files;
      const inputs = file.inputs.map((index) => ledger.paths[index]);
      expect(file).toMatchObject({
        file: fixture,
        result: "passed",
        tests: { passed: 1, failed: 0, skipped: 0, pending: 0 },
        clock: { now: 1, construct: 1 },
        toolchainDigest: ledger.toolchain.digest,
      });
      expect(file.collectMs).toBeGreaterThan(0);
      for (const input of [fixture, "package.json", "pnpm-workspace.yaml"])
        expect(inputs).toContain(input);
      // The worker fetches repository modules from Vitest over RPC; the ledger still lists them.
      expect(inputs).toContain("scripts/quality/lib/generated-text.mjs");
      expect(file.children).toMatchObject({ spawned: 1, observed: 1, unobserved: {} });
      expect(file.processes.complete).toBeGreaterThanOrEqual(2);
      expect(file.uncacheableReasons).not.toContain("module_graph_unavailable");
      expect(file.uncacheableReasons).not.toContain("unobserved_child");
      // The global setup ran in Vitest's own process: its files, what they import, and what they read
      // stand apart, and nothing that Vitest read for the tests afterwards is among them.
      const setup = ledger.setup.read.map((index) => ledger.paths[index]);
      expect(setup).toEqual(
        expect.arrayContaining([
          setupFixture,
          "scripts/quality/lib/generated-text.mjs",
          "scripts/quality/ci-proof-settlements.json",
        ]),
      );
      expect(setup).not.toContain(fixture);
      expect(inputs).not.toContain("scripts/quality/ci-proof-settlements.json");
      // While the run went on, the reporter kept what a cancelled shard's salvage needs: the start
      // with the same G, and one result line per finished file.
      const start = JSON.parse(await readFile(resolve(scratch, "ledger/start.json"), "utf8"));
      expect(start).toEqual({ toolchain: ledger.toolchain, shard: { index: 1, count: 1 } });
      const lines = (await readFile(resolve(scratch, "ledger/results.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(lines).toEqual([
        expect.objectContaining({ file: fixture, result: "passed", tests: file.tests }),
      ]);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);

it(
  "marks the ledger of a run that failed although every test passed",
  { timeout: NESTED_VITEST_TIMEOUT_MS },
  async () => {
    const scratch = await mkdtemp(resolve(tmpdir(), "lervo-ci-ledger-unnamed-"));
    try {
      const test = resolve(scratch, "rejected.test.mjs");
      await writeFile(
        test,
        `import { expect, it } from "vitest";
it("passes and leaves a rejected promise", () => {
  void Promise.reject(new Error("late"));
  expect(1).toBe(1);
});
`,
      );
      const configuration = resolve(scratch, "vitest.config.mjs");
      const library = new URL("../lib/ci-test-ledger-configuration.mjs", import.meta.url).href;
      await writeFile(
        configuration,
        `import { ciTestLedgerConfiguration } from ${JSON.stringify(library)};
export default { root: ${JSON.stringify(root)}, cacheDir: ${JSON.stringify(resolve(scratch, "cache"))}, server: { fs: { strict: false } }, resolve: { alias: { vitest: ${JSON.stringify(resolve(root, "node_modules/vitest"))} } }, test: { dir: ${JSON.stringify(scratch)}, include: ["**/rejected.test.mjs"], ...ciTestLedgerConfiguration() } };
`,
      );
      const run = spawnSync(
        process.execPath,
        [resolve(root, "node_modules/vitest/vitest.mjs"), "run", "--config", configuration],
        { cwd: scratch, env: shardEnvironment(resolve(scratch, "ledger")), encoding: "utf8" },
      );
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(1);
      const ledger = JSON.parse(
        await readFile(resolve(scratch, "ledger/ledger/ledger-shard-1-of-1.json"), "utf8"),
      );
      expect(ledger.files.map(({ result }) => result)).toEqual(["passed"]);
      expect(ledger.unnamedFailure).toBe(true);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);

it("never fails the run when the ledger cannot be written", async () => {
  const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  try {
    const reporter = new CiTestLedgerReporter({ directory: "/dev/null/lervo-ci-test-ledger" });
    reporter.onInit({ config: { root, setupFiles: [], globalSetup: [] } });
    await expect(reporter.onTestRunEnd([], [], "passed")).resolves.toBeUndefined();
    expect(write).toHaveBeenCalledWith(expect.stringMatching(/^CI test ledger not written: /u));
  } finally {
    write.mockRestore();
  }
  expect(existsSync("/dev/null/lervo-ci-test-ledger")).toBe(false);
});

it("says by its codes that the trees were not compared and the setup not recorded, and goes on", async () => {
  const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  try {
    const reporter = new CiTestLedgerReporter({ directory: "/dev/null/lervo-ci-test-ledger" });
    reporter.onInit({
      config: { root, setupFiles: [], globalSetup: [] },
      vite: { config: { cacheDir: "/dev/null/lervo-ci-test-cache" } },
    });
    await expect(reporter.onTestRunStart()).resolves.toBeUndefined();
    expect(write).toHaveBeenCalledWith(expect.stringMatching(/^ci_test_trees_not_compared: /u));
    // This process is a test's worker, or has no recorder: neither runs a global setup.
    expect(write).toHaveBeenCalledWith(expect.stringMatching(/^ci_test_setup_not_recorded: /u));
  } finally {
    write.mockRestore();
  }
});

it("turns the ledger on only for an absolute directory and keeps Vitest's own reporters", () => {
  for (const environment of [
    {},
    { LERVO_CI_TEST_LEDGER_DIRECTORY: "relative/ledger" },
    { LERVO_CI_TEST_LEDGER: "off", LERVO_CI_TEST_LEDGER_DIRECTORY: "/tmp/ledger" },
  ])
    expect(ciTestLedgerConfiguration(environment)).toEqual({});
  const on = ciTestLedgerConfiguration({
    LERVO_CI_TEST_LEDGER: "on",
    LERVO_CI_TEST_LEDGER_DIRECTORY: "/tmp/ledger",
    NODE_OPTIONS: "--max-old-space-size=4096",
  });
  expect(on.env.NODE_OPTIONS).toMatch(
    /^--max-old-space-size=4096 --require="\/.+\/scripts\/quality\/lib\/ci-test-input-recorder\.cjs"$/u,
  );
  expect(on.setupFiles).toEqual([resolve(root, "scripts/quality/lib/ci-test-input-binding.mjs")]);
  expect(on.reporters.slice(0, -1)).toEqual(["default"]);
  expect(on.reporters.at(-1)).toBeInstanceOf(CiTestLedgerReporter);
  const actions = ciTestLedgerConfiguration({
    LERVO_CI_TEST_LEDGER_DIRECTORY: "/tmp/ledger",
    GITHUB_ACTIONS: "true",
  });
  expect(actions.reporters.slice(0, -1)).toEqual(["default", "github-actions"]);
  expect(actions.env.NODE_OPTIONS.startsWith("--require=")).toBe(true);
});

it(
  "loads the CI configuration the way Vitest does, as one bundle",
  { timeout: NESTED_VITEST_TIMEOUT_MS },
  () => {
    const { LERVO_CI_TEST_LEDGER_DIRECTORY: _directory, ...env } = shardEnvironment("unused");
    const listed = spawnSync(
      process.execPath,
      [
        resolve(root, "node_modules/vitest/vitest.mjs"),
        ...["list", "--filesOnly", "--config", "scripts/quality/ci-vitest.config.mjs"],
        "ci-test-ledger-reporter",
      ],
      { cwd: root, env, encoding: "utf8" },
    );
    expect(listed.status, `${listed.stdout}\n${listed.stderr}`).toBe(0);
    expect(listed.stdout).toContain("ci-test-ledger-reporter.test.mjs");
  },
);

/** What each run adds to the setup files, by whether it records functions: first, and last. */
const added = {
  off: { first: [], last: ["ci-test-input-binding.mjs"] },
  on: {
    first: ["ci-proof-recorder.mjs"],
    last: ["ci-test-input-binding.mjs", "ci-proof-own-directory.mjs"],
  },
};

// The configuration reads its switches when it loads, so each run's is loaded anew. Only whole runs
// of `main` record functions; a pull request checks that configuration here too.
it.each(Object.entries(added))(
  "leaves test selection, setup and placement as they are with the function record %s",
  async (recording, { first, last }) => {
    vi.resetModules();
    vi.stubEnv(CI_TEST_LEDGER_DIRECTORY, "/ledger");
    vi.stubEnv("LERVO_CI_TEST_LEDGER", "");
    vi.stubEnv("LERVO_CI_TEST_UNITS", undefined);
    vi.stubEnv(PROOF_RECORDING_SWITCH, recording);
    try {
      const { default: configuration } = await import("../ci-vitest.config.mjs");
      const { default: sequencer } = await import("../lib/ci-test-sequencer.mjs");
      const library = (name) => resolve(root, "scripts/quality/lib", name);
      expect(configuration.test.include).toEqual(base.test.include);
      expect(configuration.test.globalSetup).toEqual([
        ...base.test.globalSetup,
        library("ci-test-setup-record.mjs"),
      ]);
      expect(configuration.test.setupFiles).toEqual([
        ...first.map(library),
        ...base.test.setupFiles,
        ...last.map(library),
      ]);
      expect(configuration.test.sequence.sequencer).toBe(sequencer);
      expect(configuration.test.shard).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  },
);
