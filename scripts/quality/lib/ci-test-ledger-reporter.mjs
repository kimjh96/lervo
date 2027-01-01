import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

import { compareCiTestTrees, readCiTestTree } from "./ci-test-ledger-changes.mjs";
import { MAXIMUM_FAILURES, ciTestFailure } from "./ci-test-failure.mjs";
import {
  CI_TEST_LEDGER_RESULTS,
  CI_TEST_LEDGER_START,
  ciTestRepositoryPath,
  readCiTestLedgerStart,
  writeCiTestLedger,
} from "./ci-test-ledger-output.mjs";
import { startSetupRecord } from "./ci-test-setup-record.mjs";

/**
 * Vitest reporter that writes the shard's test input ledger (ADR-0565). It only observes: it
 * never throws, never changes the exit code, and a failure leaves a one-line notice instead of a
 * ledger. When the run starts it computes the toolchain digest G once and records it with the
 * shard, and reads the repository tree it compares at the end (ADR-1031). As each file ends it
 * appends that file's result. A cancelled shard never reaches the end of its run, so the salvage
 * step builds a partial ledger from the start and those results.
 */
function resultOf(root, testModule) {
  const tests = { passed: 0, failed: 0, skipped: 0, pending: 0 };
  const failures = [];
  for (const test of testModule.children.allTests()) {
    const { state, errors } = test.result();
    tests[state in tests ? state : "pending"] += 1;
    if (state === "failed") failures.push(ciTestFailure(test.fullName, errors[0]));
  }
  // A file whose module or hook failed can have no failed test.
  const [moduleError] = testModule.errors();
  if (moduleError !== undefined) failures.push(ciTestFailure("", moduleError));
  const diagnostic = testModule.diagnostic();
  return {
    file: ciTestRepositoryPath(root, testModule.moduleId),
    result: testModule.state(),
    tests,
    failures: failures.slice(0, MAXIMUM_FAILURES),
    durationMs: Math.round(diagnostic.duration),
    collectMs: Math.round(diagnostic.collectDuration),
  };
}

const notice = (error) =>
  process.stdout.write(`CI test ledger not written: ${error?.message ?? error}\n`);

/**
 * Whether the run failed for something that no test file's result says: an error outside a test, which
 * fails a run whose tests all passed, or an end before the last file.
 */
const failedUnnamed = (testModules, errors, reason) =>
  errors.length > 0 ||
  (reason !== "passed" && !testModules.some((testModule) => testModule.state() === "failed"));

const SETUP_NOT_RECORDED = "ci_test_setup_not_recorded";
const TREES_NOT_COMPARED = "ci_test_trees_not_compared";
const comparisonNotice = (error) =>
  process.stdout.write(
    `${TREES_NOT_COMPARED}: this shard could not compare the repository before and after its tests` +
      ` (${error?.message ?? error}). Its ledger marks every file that ended after a writer nobody` +
      " recorded. The next run compares again.\n",
  );

export default class CiTestLedgerReporter {
  #directory;
  #vitest;
  #start = null;
  #tree = null;

  constructor({ directory }) {
    this.#directory = directory;
  }

  onInit(vitest) {
    this.#vitest = vitest;
  }

  async onTestRunStart() {
    try {
      const { config } = this.#vitest;
      this.#start = await readCiTestLedgerStart(config.root, config);
      const shard = config.shard ?? { index: 1, count: 1 };
      await mkdir(this.#directory, { recursive: true });
      await writeFile(
        resolve(this.#directory, CI_TEST_LEDGER_START),
        `${JSON.stringify({ toolchain: this.#start.toolchain, shard })}\n`,
      );
    } catch (error) {
      this.#start = null;
      notice(error);
    }
    // Last, so nothing of the reporter's own start counts as a change. No worker runs yet.
    try {
      // Vitest writes its results there before the run ends, and it may be in `node_modules`.
      await mkdir(this.#vitest.vite.config.cacheDir, { recursive: true });
      this.#tree = readCiTestTree(this.#vitest.config.root);
    } catch (error) {
      comparisonNotice(error);
    }
    try {
      startSetupRecord();
    } catch (error) {
      process.stdout.write(
        `${SETUP_NOT_RECORDED}: this shard does not know what its global setup reads` +
          ` (${error?.message ?? error}). Its passes prove nothing for another tree.\n`,
      );
    }
  }

  /** What changed since the start, or `null`, which leaves the stricter rule of unseen writers. */
  #changes(root) {
    if (this.#tree === null) return null;
    try {
      return compareCiTestTrees(root, this.#tree, readCiTestTree(root));
    } catch (error) {
      comparisonNotice(error);
      return null;
    }
  }

  async onTestModuleEnd(testModule) {
    if (this.#start === null) return;
    try {
      const line = JSON.stringify(resultOf(this.#vitest.config.root, testModule));
      await appendFile(resolve(this.#directory, CI_TEST_LEDGER_RESULTS), `${line}\n`);
    } catch (error) {
      notice(error);
    }
  }

  async onTestRunEnd(testModules, unhandledErrors, reason) {
    try {
      const { config } = this.#vitest;
      const changes = this.#changes(config.root);
      const start = this.#start ?? (await readCiTestLedgerStart(config.root, config));
      process.stdout.write(
        await writeCiTestLedger({
          root: config.root,
          directory: this.#directory,
          results: testModules.map((testModule) => resultOf(config.root, testModule)),
          tracked: start.tracked,
          toolchain: start.toolchain,
          shard: config.shard ?? { index: 1, count: 1 },
          changes,
          unnamedFailure: failedUnnamed(testModules, unhandledErrors, reason),
        }),
      );
    } catch (error) {
      notice(error);
    }
  }
}
