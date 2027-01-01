import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { withProofRecorder } from "../lib/ci-proof-configuration.mjs";
import { PROOF_RECORD_DIRECTORY, readProofRecords } from "../lib/ci-proof-record.mjs";
import { sourcePartName, sourceParts } from "../lib/ci-proof-source-parts.mjs";

const root = resolve(import.meta.dirname, "../../..");
const fixtures = "scripts/quality/test/fixtures";
const FIRST = `${fixtures}/ci-proof-first.fixture.mjs`;
const SECOND = `${fixtures}/ci-proof-second.fixture.mjs`;
const FORMS = `${fixtures}/ci-proof-forms.ts`;
/** A nested Vitest starts processes of its own, which takes longer than one test's deadline. */
const NESTED_VITEST_TIMEOUT_MS = 120_000;

/** Runs both fixtures in a nested Vitest as a recording shard does. */
async function runFixtures(scratch, { isolate }) {
  const library = (name) => JSON.stringify(new URL(`../lib/${name}`, import.meta.url).href);
  const configuration = resolve(scratch, "vitest.config.mjs");
  await writeFile(
    configuration,
    `import { ciTestLedgerConfiguration } from ${library("ci-test-ledger-configuration.mjs")};
import { withProofRecorder } from ${library("ci-proof-configuration.mjs")};
export default {
  root: ${JSON.stringify(root)},
  cacheDir: ${JSON.stringify(resolve(scratch, "cache"))},
  test: withProofRecorder({
    include: ${JSON.stringify([FIRST, SECOND])},
    fileParallelism: false,
    isolate: ${isolate},
    ...ciTestLedgerConfiguration(),
  }),
};
`,
  );
  const {
    NODE_OPTIONS: _options,
    LERVO_CI_TEST_FILE: _file,
    LERVO_CI_TEST_LEDGER: _switch,
    GITHUB_ACTIONS: _actions,
    ...rest
  } = process.env;
  return spawnSync(
    process.execPath,
    [resolve(root, "node_modules/vitest/vitest.mjs"), "run", "--config", configuration],
    {
      cwd: scratch,
      env: {
        ...rest,
        LERVO_CI_TEST_LEDGER_DIRECTORY: resolve(scratch, "ledger"),
        LERVO_CI_TEST_FUNCTIONS: "on",
      },
      encoding: "utf8",
    },
  );
}

describe("the function recorder (ADR-1183, step 3)", () => {
  let scratch;
  let run;
  let records;
  beforeAll(async () => {
    scratch = await mkdtemp(resolve(tmpdir(), "lervo-ci-proof-recorder-"));
    run = await runFixtures(scratch, { isolate: true });
    records = await readProofRecords(resolve(scratch, "ledger", PROOF_RECORD_DIRECTORY));
  }, NESTED_VITEST_TIMEOUT_MS);
  afterAll(() => rm(scratch, { recursive: true, force: true }));

  it("keeps what each test file ran, and changes no verdict", () => {
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    expect(run.stdout).toMatch(/CI function record: 2 files, 0 without one, \d+ bytes/u);
    expect([...records.keys()].toSorted()).toEqual([FIRST, SECOND]);
    // V8 names a function once for each process, so the second file needs a process of its own.
    expect(records.get(SECOND).get(FORMS)).toEqual(records.get(FIRST).get(FORMS));
  });

  it("holds what made a prepared folder, for each test file that starts from it (ADR-1227)", () => {
    for (const file of [FIRST, SECOND])
      expect(records.get(file).get(`${fixtures}/ci-proof-prepared.mjs`)).toContain("makesPrepared");
  });

  it("holds what the last hook of the test file ran", () => {
    expect(records.get(FIRST).get(`${fixtures}/ci-proof-last.mjs`)).toContain("ranLast");
  });

  it("names every function that ran as the source shows it", async () => {
    const parts = sourceParts(FORMS, await readFile(resolve(root, FORMS), "utf8"));
    const ran = new Set(records.get(FIRST).get(FORMS).map(sourcePartName));
    ran.delete(null);
    // Vite's own getter for each export.
    ran.delete("get");
    // V8 names a function by what holds it when its own name is made while it runs. The source shows
    // no function of that name, so a change to this module would end the proof as unknown.
    expect(ran.delete("table")).toBe(true);
    const shown = new Set(parts.functions.keys());
    shown.delete("never");
    expect([...ran].toSorted()).toEqual([...shown].toSorted());
    // The one form whose name is made while it runs stays a part of what holds it.
    expect(shown).not.toContain("computed");
    expect(parts.load).toContain(`["computed"]: () => 1`);
  });

  it("names the inputs a process read itself apart from those Vitest handed it", async () => {
    const ledger = JSON.parse(
      await readFile(resolve(scratch, "ledger/ledger/ledger-shard-1-of-1.json"), "utf8"),
    );
    const { inputs, read } = ledger.files.find(({ file }) => file === FIRST);
    const named = (ids) => ids.map((id) => ledger.paths[id]);
    expect(named(inputs)).toContain(FORMS);
    expect(named(read)).not.toContain(FORMS);
    expect(named(read)).toContain(SECOND);
    expect(ledger.run).toMatchObject({
      revision: expect.stringMatching(/^[a-f0-9]{40}$/u),
      tree: expect.stringMatching(/^[a-f0-9]{40}$/u),
    });
  });
});

it(
  "gives no record to a test file whose process ran another one first",
  { timeout: NESTED_VITEST_TIMEOUT_MS },
  async () => {
    const scratch = await mkdtemp(resolve(tmpdir(), "lervo-ci-proof-shared-"));
    try {
      const run = await runFixtures(scratch, { isolate: false });
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
      expect(run.stdout).toContain(
        "ci_proof_process_shared: this test file has no function record",
      );
      expect(run.stdout).toMatch(/CI function record: 1 files, 1 without one/u);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  },
);

it("leaves a run that does not record as it is", () => {
  const test = { setupFiles: ["a.mjs"], reporters: ["default"] };
  const on = { LERVO_CI_TEST_LEDGER_DIRECTORY: "/ledger", LERVO_CI_TEST_FUNCTIONS: "on" };
  for (const environment of [
    {},
    { ...on, LERVO_CI_TEST_FUNCTIONS: "off" },
    { ...on, LERVO_CI_TEST_FUNCTIONS: "" },
    { ...on, LERVO_CI_TEST_LEDGER: "off" },
    { LERVO_CI_TEST_FUNCTIONS: "on" },
  ])
    expect(withProofRecorder(test, environment)).toBe(test);
  const { setupFiles, reporters, ...rest } = withProofRecorder(test, on);
  expect(rest).toEqual({});
  // First, so that its last hook runs after every other one.
  expect(setupFiles[0]).toMatch(/\/ci-proof-recorder\.mjs$/u);
  expect(existsSync(setupFiles[0])).toBe(true);
  expect(setupFiles[1]).toBe("a.mjs");
  // Last, so that it stands inside the directory that the others choose.
  expect(setupFiles.slice(2)).toEqual([expect.stringMatching(/\/ci-proof-own-directory\.mjs$/u)]);
  expect(existsSync(setupFiles[2])).toBe(true);
  expect(reporters).toEqual(["default", expect.any(Object)]);
});
